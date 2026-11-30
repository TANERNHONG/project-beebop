import logging
import os
import tempfile
from pathlib import Path
from threading import Event, Thread

from rq import SpawnWorker
from rq.job import Job
from rq.exceptions import NoSuchJobError
from sqlalchemy import select

from . import audio
from .data import Recording, Segment, session
from .jobs import connection, enqueue, mark_failed

log = logging.getLogger(__name__)


def progress(record_id, amount, label, **changes):
    with session() as db:
        row = db.get(Recording, record_id, with_for_update=True)
        row.status = "processing"
        row.progress = min(99, amount)
        row.stage = label
        for field, value in changes.items():
            setattr(row, field, value)
        db.commit()


def transcribe(record_id):
    with session() as db:
        row = db.get(Recording, record_id, with_for_update=True)
        if row is None or row.status not in {"queued", "processing"}:
            return
        row.status = "processing"
        row.progress = 4
        row.stage = "Ingest and archive"
        source_key, options = row.source_key, row.options
        db.commit()

    from .pipeline import process_audio

    with tempfile.TemporaryDirectory(dir=os.getenv("BEEBOP_TMPDIR")) as temporary:
        directory = Path(temporary)
        source = directory / f"upload{Path(source_key).suffix}"
        audio.store().fget_object(audio.bucket(), source_key, str(source))
        try:
            archive, working = audio.prepare(source, directory)
        except audio.InvalidAudio as error:
            mark_failed(record_id, str(error))
            return
        original_key = source_key
        if archive != source:
            original_key = f"{record_id}/original.flac"
            audio.put(original_key, archive, "audio/flac")
        working_key = f"{record_id}/working.wav"
        audio.put(working_key, working, "audio/wav")
        duration, peaks = audio.waveform(working)
        progress(record_id, 12, "Find speakers", original_key=original_key,
                 working_key=working_key, duration=duration, peaks=peaks)
        result = process_audio(
            working, progress=lambda amount, label: progress(record_id, 12 + round(amount * .87), label),
            asr_models=options["models"], num_speakers=options.get("num_speakers"),
            min_speakers=options.get("min_speakers"),
        )

    with session() as db:
        row = db.get(Recording, record_id, with_for_update=True)
        row.diarization = result["diarization"]
        row.asr_outputs = result.get("asr_outputs", [])
        row.model_revisions = result.get("model_revisions", {})
        row.speakers = {}
        for index, label in enumerate(dict.fromkeys(s["speaker"] for s in result["segments"])):
            row.speakers[label] = f"Speaker {chr(65 + index) if index < 26 else index + 1}"
        row.segments = [Segment(
            start=s["start"], end=s["end"], speaker=s["speaker"], initial_text=s["text"],
            text=s["text"], words=s["words"], candidates=s["candidates"], flags=s["flags"],
        ) for s in result["segments"]]
        row.status = "needs_review" if row.segments else "no_speech"
        row.progress = 100
        row.stage = "Ready for review" if row.segments else "No speech found"
        db.commit()


def dispatch_pending(stop):
    while not stop.is_set():
        try:
            with session() as db:
                pending = db.execute(select(Recording.id, Recording.status)
                                     .where(Recording.status.in_(["queued", "processing"]))).all()
            for record_id, status in pending:
                if status == "queued":
                    enqueue(record_id)
                else:
                    try:
                        job_status = Job.fetch(record_id, connection=connection()).get_status()
                    except NoSuchJobError:
                        job_status = "missing"
                    if job_status in {"failed", "canceled", "stopped", "missing"}:
                        mark_failed(record_id, "The worker stopped before processing completed.")
        except Exception:
            log.exception("Could not dispatch queued recordings")
        stop.wait(5)


def main():
    logging.basicConfig(level=logging.INFO)
    stop = Event()
    dispatcher = Thread(target=dispatch_pending, args=(stop,), daemon=True)
    dispatcher.start()
    try:
        SpawnWorker(["beebop"], connection=connection(), maintenance_interval=30).work()
    finally:
        stop.set()
        dispatcher.join(timeout=5)


if __name__ == "__main__":
    main()
