import hashlib
import json
import logging
import os
import re
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, FastAPI, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import String, cast, or_, select
from sqlalchemy.orm import selectinload

from . import audio, exports, review
from .auth import AUDIO_COOKIE, AUDIO_PATH, User, admin, audio_user, bearer, current_user, editor, log_login
from .data import GUIDELINE, Audit, Base, Edit, Recording, Segment, audit, edit_json, engine, get_recording
from .data import identifier, iso, now, recording_json, segment_json, session, summary
from .jobs import enqueue

log = logging.getLogger(__name__)
MODELS = {"meralion", "polyglot", "whisper"}
MIME = {".wav": "audio/wav", ".flac": "audio/flac", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".ogg": "audio/ogg"}
CHUNK = 1024 * 1024
SignedIn = Annotated[User, Depends(current_user)]
Editor = Annotated[User, Depends(editor)]
Admin = Annotated[User, Depends(admin)]
AudioUser = Annotated[User, Depends(audio_user)]
SpeakerName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


@asynccontextmanager
async def lifespan(app):
    Base.metadata.create_all(engine())
    yield


app = FastAPI(title="Beebop", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
api = APIRouter(prefix="/api")


@app.middleware("http")
async def prevent_caching(request, call_next):
    response = await call_next(request)
    response.headers.setdefault("Cache-Control", "no-store")
    return response


@api.get("/health")
def health():
    return {"status": "ok"}


@api.post("/session")
def start_session(request: Request, response: Response, user: SignedIn):
    incoming = bearer(request)
    response.set_cookie(AUDIO_COOKIE, incoming, secure=True, httponly=True, samesite="strict", path=AUDIO_PATH)
    with session() as db:
        log_login(db, user)
        db.commit()
    return {"name": user.name, "roles": sorted(user.roles), "guideline_version": GUIDELINE}


@api.delete("/session", status_code=204)
def end_session(response: Response):
    response.delete_cookie(AUDIO_COOKIE, path=AUDIO_PATH, secure=True, httponly=True, samesite="strict")


def recording(db, record_id, *, lock=False):
    row = get_recording(db, record_id, lock=lock)
    if row is None:
        raise HTTPException(404, "Recording was not found")
    return row


@api.get("/recordings")
def list_recordings(user: SignedIn, q: str = ""):
    query = select(Recording).options(selectinload(Recording.segments).load_only(Segment.id, Segment.flags, Segment.resolved))
    query = query.order_by(Recording.created_at.desc(), Recording.id)
    if q.strip():
        term = q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{term}%"
        query = query.where(or_(
            Recording.name.ilike(pattern, escape="\\"),
            cast(Recording.speakers, String).ilike(pattern, escape="\\"),
            Recording.segments.any(Segment.text.ilike(pattern, escape="\\")),
        ))
    with session() as db:
        return [summary(row) for row in db.scalars(query)]


@api.post("/recordings", status_code=202)
def upload(
    user: Editor, file: Annotated[UploadFile, File()],
    models: Annotated[str, Form()] = "meralion,polyglot,whisper",
    speakers: Annotated[Literal["auto", "2", "3", "4+"], Form()] = "auto",
):
    name = Path((file.filename or "audio").replace("\\", "/")).name
    extension = Path(name).suffix.lower()
    if extension not in audio.FORMATS:
        raise HTTPException(415, "Upload a WAV, FLAC, MP3, M4A or OGG file")
    selected = models.split(",")
    if not set(selected) <= MODELS or len(set(selected)) != len(selected):
        raise HTTPException(422, "Select one or more supported ASR models")
    hint = {"num_speakers": int(speakers)} if speakers in {"2", "3"} else {"min_speakers": 4} if speakers == "4+" else {}
    record_id = identifier()
    key = f"{record_id}/source{extension}"
    size = 0
    checksum = hashlib.sha256()
    limit = int(os.getenv("BEEBOP_MAX_UPLOAD_BYTES", str(2 * 1024 ** 3)))
    with tempfile.TemporaryDirectory(dir=os.getenv("BEEBOP_TMPDIR")) as temporary:
        source = Path(temporary) / f"upload{extension}"
        with source.open("wb") as output:
            while block := file.file.read(CHUNK):
                size += len(block)
                if size > limit:
                    raise HTTPException(413, f"File exceeds the {limit // CHUNK} MiB upload limit")
                checksum.update(block)
                output.write(block)
        if not size:
            raise HTTPException(422, "The uploaded file is empty")
        try:
            audio.inspect(source)
        except audio.InvalidAudio as error:
            raise HTTPException(415, str(error)) from error
        audio.put(key, source, MIME[extension])

    try:
        with session() as db:
            row = Recording(id=record_id, name=Path(name).stem[:255], filename=name[:255], source_key=key,
                            sha256=checksum.hexdigest(), uploaded_by=user.subject, options={"models": selected, **hint})
            db.add(row)
            audit(db, user.subject, "upload", record_id, name=row.name, bytes=size, sha256=row.sha256)
            db.commit()
            result = summary(row)
    except Exception:
        try:
            audio.store().remove_object(audio.bucket(), key)
        except Exception:
            log.exception("Could not clean up the unattached recording %s", record_id)
        raise
    try:
        enqueue(record_id)
    except Exception:
        log.exception("Deferred dispatch of recording %s", record_id)
    return result


@api.get("/recordings/{record_id}")
def get_detail(record_id: str, user: SignedIn):
    with session() as db:
        row = recording(db, record_id)
        result = recording_json(row)
        audit(db, user.subject, "view", row.id, name=row.name)
        db.commit()
        return result


def byte_range(raw, size):
    match = re.fullmatch(r"bytes=(\d*)-(\d*)", raw)
    if not match or not any(match.groups()):
        raise HTTPException(416, "Unsupported audio byte range", headers={"Content-Range": f"bytes */{size}"})
    from_, to = match.groups()
    start = int(from_) if from_ else max(0, size - int(to))
    end = min(int(to), size - 1) if from_ and to else size - 1
    if start > end:
        raise HTTPException(416, "Audio byte range is outside the file", headers={"Content-Range": f"bytes */{size}"})
    return start, end


@api.get("/audio/{record_id}")
def stream_audio(record_id: str, request: Request, user: AudioUser):
    with session() as db:
        key = db.scalar(select(Recording.working_key).where(Recording.id == record_id))
    if not key:
        raise HTTPException(404, "Audio is still being prepared or unavailable")
    client, bucket = audio.store(), audio.bucket()
    size = client.stat_object(bucket, key).size
    raw = request.headers.get("Range")
    start, end = byte_range(raw, size) if raw else (0, size - 1)
    length = end - start + 1
    headers = {"Accept-Ranges": "bytes", "Content-Length": str(length)}
    if raw:
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"

    def chunks():
        source = client.get_object(bucket, key, offset=start, length=length) if raw else client.get_object(bucket, key)
        try:
            yield from source.stream(64 * 1024)
        finally:
            source.close()
            source.release_conn()

    return StreamingResponse(chunks(), headers=headers, status_code=206 if raw else 200, media_type="audio/wav")


class Correction(BaseModel):
    version: int = Field(ge=0)
    text: str = Field(max_length=16000)
    start: float = Field(ge=0, allow_inf_nan=False)
    end: float = Field(gt=0, allow_inf_nan=False)
    resolve: bool = True


class SpeakerChange(BaseModel):
    revision: int = Field(ge=0)
    operation: Literal["rename", "merge", "split"]
    source: str
    target: str | None = None
    name: SpeakerName | None = None
    segment_id: str | None = None
    word_index: int | None = None


class Completion(BaseModel):
    revision: int = Field(ge=0)


def check_revision(row, revision=None):
    if row.status not in {"needs_review", "reviewed"}:
        raise HTTPException(409, "The transcript is not ready for review")
    if revision is not None and row.revision != revision:
        raise HTTPException(409, "The transcript changed. Reopen it to load the latest version.")


def mark_changed(row):
    row.revision += 1
    row.status = "needs_review"
    row.reviewed_at = None
    row.stage = "Ready for review"


@api.patch("/recordings/{record_id}/segments/{segment_id}")
def update_segment(record_id: str, segment_id: str, body: Correction, user: Editor):
    with session() as db:
        row = recording(db, record_id, lock=True)
        check_revision(row)
        item = next((s for s in row.segments if s.id == segment_id), None)
        if not item:
            raise HTTPException(404, "Segment was not found")
        if body.version != item.version:
            raise HTTPException(409, "The segment changed. Reopen it to load the latest version.")
        if body.start >= body.end or body.end > row.duration + .001:
            raise HTTPException(422, "Segment boundaries must be ordered and within the recording")
        before = segment_json(item, row.speakers)
        text = " ".join(body.text.split())
        if (text, body.start, body.end) != (item.text, item.start, item.end):
            item.words = review.timed_words(item, text, body.start, body.end)
        item.start, item.end, item.text = body.start, body.end, text
        item.resolved = body.resolve or item.resolved
        review.version(db, row, item, user.name, "correction", before)
        mark_changed(row)
        audit(db, user.subject, "edit", row.id, segment=segment_id, version=item.version)
        db.commit()
        row.segments.sort(key=lambda s: (s.start, s.id))
        return recording_json(row)


@api.patch("/recordings/{record_id}/speakers")
def update_speakers(record_id: str, body: SpeakerChange, user: Editor):
    with session() as db:
        row = recording(db, record_id, lock=True)
        check_revision(row, body.revision)
        review.speaker_change(db, row, body, user)
        mark_changed(row)
        audit(db, user.subject, "edit", row.id, operation=body.operation, source=body.source, target=body.target)
        db.commit()
        row.segments.sort(key=lambda s: (s.start, s.id))
        return recording_json(row)


@api.post("/recordings/{record_id}/reviewed")
def complete(record_id: str, body: Completion, user: Editor):
    with session() as db:
        row = recording(db, record_id, lock=True)
        check_revision(row, body.revision)
        if any(item.flags and not item.resolved for item in row.segments):
            raise HTTPException(409, "Resolve the open flags before marking this recording reviewed")
        row.status = "reviewed"
        row.stage = "Reviewed"
        row.reviewed_at = now()
        row.revision += 1
        audit(db, user.subject, "review", row.id, revision=row.revision)
        db.commit()
        return recording_json(row)


@api.get("/recordings/{record_id}/history")
def history(record_id: str, user: SignedIn):
    with session() as db:
        row = recording(db, record_id)
        changes = db.scalars(select(Edit).where(Edit.recording_id == record_id).order_by(Edit.created_at.desc()))
        audit(db, user.subject, "view_history", row.id)
        result = [edit_json(change, row.name) for change in changes]
        db.commit()
        return result


@api.get("/recordings/{record_id}/export/{format}")
def export_transcript(record_id: str, format: Literal["txt", "docx", "srt", "json"], user: SignedIn):
    with session() as db:
        row = recording(db, record_id)
        check_revision(row)
        result = exports.transcript(row, format)
        audit(db, user.subject, "export", row.id, format=format, revision=row.revision)
        db.commit()
        return result


@api.get("/training")
def corrections(user: SignedIn):
    with session() as db:
        changes = db.execute(select(Edit, Recording.name).join(Recording).order_by(Edit.created_at.desc()).limit(500))
        result = [edit_json(change, name) for change, name in changes]
        audit(db, user.subject, "view", "training")
        db.commit()
        return result


@api.get("/training/manifest")
def training_manifest(user: Editor, guideline: bool = True, exclude_overlap: bool = True, candidates: bool = False):
    with session() as db:
        query = select(Edit, Recording, Segment).join(Recording, Recording.id == Edit.recording_id)
        query = query.join(Segment, (Segment.id == Edit.segment_id) & (Segment.version == Edit.version))
        query = query.order_by(Recording.id, Segment.start, Segment.id)
        lines = []
        for change, row, item in db.execute(query):
            if not row.working_key or not item.text or (item.flags and not item.resolved):
                continue
            has_overlap = any("overlap" in flag.lower() for flag in item.flags) or any(w.get("overlap") for w in item.words)
            if (guideline and change.guideline_version != GUIDELINE) or (exclude_overlap and has_overlap):
                continue
            line = {"audio_path": f"s3://{audio.bucket()}/{row.working_key}", "start": item.start, "end": item.end,
                    "text": item.text, "speaker": row.speakers[item.speaker], "guideline_version": change.guideline_version}
            if candidates:
                line["candidates"] = item.candidates
            lines.append(json.dumps(line, ensure_ascii=False))
        audit(db, user.subject, "export", "training", format="jsonl", segments=len(lines),
              guideline=guideline, exclude_overlap=exclude_overlap, candidates=candidates)
        db.commit()
        return exports.attachment("".join(line + "\n" for line in lines), "beebop-training.jsonl", "application/x-ndjson")


@api.get("/audit")
def audit_log(user: Admin):
    with session() as db:
        values = db.scalars(select(Audit).order_by(Audit.created_at.desc()).limit(500))
        return [{"id": a.id, "actor": a.actor, "action": a.action, "object_id": a.object_id,
                 "detail": a.detail, "timestamp": iso(a.created_at)} for a in values]


@api.get("/evaluation")
def evaluate(user: SignedIn):
    report = os.getenv("EVALUATION_REPORT")
    if not report or not Path(report).is_file():
        return None
    try:
        with Path(report).open(encoding="utf-8") as payload:
            return json.load(payload)
    except (OSError, ValueError) as error:
        raise HTTPException(503, "Evaluation report is unavailable") from error


app.include_router(api)
