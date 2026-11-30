import logging
import os
from functools import lru_cache

from redis import Redis
from rq import Queue
from rq.exceptions import NoSuchJobError
from rq.job import Job

from .data import Recording, session


@lru_cache
def connection():
    return Redis.from_url(os.environ["REDIS_URL"])


def enqueue(record_id):
    redis = connection()
    with redis.lock(f"submit:{record_id}", timeout=30, blocking_timeout=3) as lock:
        if not lock.owned():
            return
        try:
            Job.fetch(record_id, connection=redis)
        except NoSuchJobError:
            Queue("beebop", connection=redis).enqueue(
                "beebop.worker.transcribe", record_id, job_id=record_id, job_timeout=14400,
                on_failure="beebop.jobs.fail_job", result_ttl=86400,
            )


def fail_job(job, connection_, exc_type, exc_value, traceback_):
    logging.error("Recording job %s failed (%s)", job.id, exc_type.__name__ if exc_type else "unknown")
    mark_failed(job.id, "Processing failed. Ask the operator to check the worker log.")


def mark_failed(record_id, message):
    with session() as db:
        row = db.get(Recording, record_id, with_for_update=True)
        if row and row.status in {"queued", "processing"}:
            row.status = "failed"
            row.stage = message
            db.commit()
