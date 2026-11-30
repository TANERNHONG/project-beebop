import array
import json
import math
import os
import subprocess
import sys
import wave
from functools import lru_cache
from pathlib import Path

from minio import Minio
from minio.sse import SseS3

FORMATS = {
    ".wav": {"wav"}, ".flac": {"flac"}, ".mp3": {"mp3"},
    ".m4a": {"mov", "mp4", "m4a"}, ".ogg": {"ogg"},
}


class InvalidAudio(ValueError):
    pass


@lru_cache
def store():
    return Minio(os.environ["S3_ENDPOINT"], access_key=os.environ["S3_ACCESS_KEY"],
                 secret_key=os.environ["S3_SECRET_KEY"], secure=os.getenv("S3_SECURE", "false") == "true")


def bucket():
    return os.environ["S3_BUCKET"]


def put(key, path, content_type):
    encryption = os.getenv("S3_SSE", "AES256")
    if encryption != "AES256":
        raise ValueError("The recording store requires SSE-S3 (AES256)")
    store().fput_object(bucket(), key, str(path), content_type=content_type, sse=SseS3())


def inspect(path):
    output = subprocess.run([
        os.getenv("FFPROBE", "ffprobe"), "-v", "error", "-protocol_whitelist", "file,pipe",
        "-select_streams", "a:0", "-show_entries", "stream=codec_name:format=format_name,duration",
        "-of", "json", str(path),
    ], capture_output=True, check=False, timeout=60)
    if output.returncode:
        raise InvalidAudio("The uploaded audio could not be read")
    data = json.loads(output.stdout)
    streams = data.get("streams", [])
    container = set(data.get("format", {}).get("format_name", "").split(","))
    if not streams or not (container & FORMATS[path.suffix.lower()]):
        raise InvalidAudio("The audio contents do not match the supported file extension")
    try:
        duration = float(data["format"]["duration"])
    except (KeyError, TypeError, ValueError) as error:
        raise InvalidAudio("The audio duration could not be read") from error
    if not math.isfinite(duration) or duration <= 0:
        raise InvalidAudio("The audio is empty")
    return streams[0]["codec_name"]


def transcode(source, target, *options):
    output = subprocess.run([
        os.getenv("FFMPEG", "ffmpeg"), "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file,pipe",
        "-i", str(source), "-map", "0:a:0", "-map_metadata", "-1", *options, str(target),
    ], capture_output=True, check=False, timeout=7200)
    if output.returncode:
        raise InvalidAudio("The audio could not be decoded")


def prepare(source: Path, directory: Path):
    codec = inspect(source)
    archive = source
    lossless_pcm = {"pcm_u8", "pcm_s16le", "pcm_s24le"}
    if source.suffix == ".wav" and codec in lossless_pcm:
        archive = directory / "original.flac"
        transcode(source, archive, "-c:a", "flac")
    working = directory / "working.wav"
    transcode(source, working, "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le")
    return archive, working


def waveform(path, count=960):
    with wave.open(str(path), "rb") as audio:
        frames = audio.getnframes()
        bins = min(count, frames)
        peaks = []
        for index in range(bins):
            size = (index + 1) * frames // bins - index * frames // bins
            samples = array.array("h", audio.readframes(size))
            if sys.byteorder != "little":
                samples.byteswap()
            peaks.append(round(max(abs(sample) for sample in samples) / 32768, 4))
        return frames / audio.getframerate(), peaks
