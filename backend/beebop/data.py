import os
from datetime import datetime, timezone
from functools import lru_cache
from uuid import uuid4

from sqlalchemy import JSON, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint, create_engine, select
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, relationship, selectinload

GUIDELINE = "1.2"


def now():
    return datetime.now(timezone.utc)


def iso(value):
    return value.replace(tzinfo=value.tzinfo or timezone.utc).isoformat()


def identifier():
    return uuid4().hex


class Base(DeclarativeBase):
    pass


class Recording(Base):
    __tablename__ = "recordings"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=identifier)
    name: Mapped[str] = mapped_column(String(255))
    filename: Mapped[str] = mapped_column(String(255))
    sha256: Mapped[str] = mapped_column(String(64))
    uploaded_by: Mapped[str] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    source_key: Mapped[str] = mapped_column(String(512))
    original_key: Mapped[str | None] = mapped_column(String(512))
    working_key: Mapped[str | None] = mapped_column(String(512))
    duration: Mapped[float] = mapped_column(Float, default=0)
    status: Mapped[str] = mapped_column(String(32), default="queued", index=True)
    progress: Mapped[int] = mapped_column(Integer, default=0)
    stage: Mapped[str] = mapped_column(String(255), default="Waiting for the GPU worker")
    options: Mapped[dict] = mapped_column(JSON)
    peaks: Mapped[list] = mapped_column(JSON, default=list)
    diarization: Mapped[dict] = mapped_column(JSON, default=dict)
    asr_outputs: Mapped[list] = mapped_column(JSON, default=list)
    model_revisions: Mapped[dict] = mapped_column(JSON, default=dict)
    speakers: Mapped[dict] = mapped_column(JSON, default=dict)
    revision: Mapped[int] = mapped_column(Integer, default=0)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    segments: Mapped[list["Segment"]] = relationship(order_by="Segment.start, Segment.id", cascade="all, delete-orphan")


class Segment(Base):
    __tablename__ = "segments"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=identifier)
    recording_id: Mapped[str] = mapped_column(ForeignKey("recordings.id"), index=True)
    start: Mapped[float] = mapped_column(Float)
    end: Mapped[float] = mapped_column(Float)
    speaker: Mapped[str] = mapped_column(String(128))
    initial_text: Mapped[str] = mapped_column(Text)
    text: Mapped[str] = mapped_column(Text)
    words: Mapped[list] = mapped_column(JSON)
    candidates: Mapped[list] = mapped_column(JSON)
    flags: Mapped[list] = mapped_column(JSON)
    resolved: Mapped[bool] = mapped_column(default=False)
    version: Mapped[int] = mapped_column(Integer, default=0)


class Edit(Base):
    __tablename__ = "edits"
    __table_args__ = (UniqueConstraint("segment_id", "version"),)

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=identifier)
    recording_id: Mapped[str] = mapped_column(ForeignKey("recordings.id"), index=True)
    segment_id: Mapped[str] = mapped_column(ForeignKey("segments.id"), index=True)
    version: Mapped[int] = mapped_column(Integer)
    action: Mapped[str] = mapped_column(String(32))
    editor: Mapped[str] = mapped_column(String(255))
    guideline_version: Mapped[str] = mapped_column(String(32), default=GUIDELINE)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    before: Mapped[dict] = mapped_column(JSON)
    after: Mapped[dict] = mapped_column(JSON)


class Audit(Base):
    __tablename__ = "audit_log"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=identifier)
    actor: Mapped[str] = mapped_column(String(255))
    action: Mapped[str] = mapped_column(String(32))
    object_id: Mapped[str] = mapped_column(String(255))
    detail: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, index=True)


class Login(Base):
    __tablename__ = "logins"

    id: Mapped[str] = mapped_column(String(255), primary_key=True)


@lru_cache
def engine():
    return create_engine(os.environ["DATABASE_URL"], pool_pre_ping=True)


def session():
    return Session(engine(), expire_on_commit=False)


def get_recording(db, record_id, *, lock=False):
    query = select(Recording).where(Recording.id == record_id).options(selectinload(Recording.segments))
    return db.scalar(query.with_for_update() if lock else query)


def audit(db, actor, action, object_id, **detail):
    db.add(Audit(actor=actor, action=action, object_id=object_id, detail=detail))


def segment_json(item, speakers):
    return {
        "id": item.id, "start": item.start, "end": item.end, "speaker": item.speaker,
        "speaker_name": speakers.get(item.speaker, item.speaker), "text": item.text,
        "initial_text": item.initial_text, "words": item.words, "candidates": item.candidates,
        "flags": item.flags, "resolved": item.resolved, "version": item.version,
    }


def summary(row):
    return {
        "id": row.id, "name": row.name, "filename": row.filename, "sha256": row.sha256,
        "status": row.status, "duration": row.duration, "progress": row.progress,
        "stage": row.stage, "created_at": iso(row.created_at), "revision": row.revision,
        "speaker_count": len(row.speakers), "flag_count": sum(bool(s.flags) and not s.resolved for s in row.segments),
        "archive_format": row.original_key.rsplit(".", 1)[-1].upper() if row.original_key else None,
        "audio_ready": bool(row.working_key),
    }


def recording_json(row):
    return {
        **summary(row), "speakers": row.speakers, "guideline_version": GUIDELINE, "peaks": row.peaks,
        "diarization": row.diarization, "segments": [segment_json(s, row.speakers) for s in row.segments],
        "options": row.options, "model_revisions": row.model_revisions,
    }


def edit_json(edit, recording_name):
    return {
        "id": edit.id, "recording_id": edit.recording_id, "recording_name": recording_name,
        "segment_id": edit.segment_id, "version": edit.version, "action": edit.action,
        "editor": edit.editor, "guideline_version": edit.guideline_version,
        "created_at": iso(edit.created_at), "before": edit.before, "after": edit.after,
    }
