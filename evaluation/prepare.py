import gzip
import json
import math
import subprocess
import tempfile
import wave
from functools import lru_cache
from pathlib import Path

from .common import local_path, manifest_path, read_records, sha256, write_rows

SAMPLE_RATE = 16_000
SILENCE_LABELS = {"", "<S>", "<Z>"}


def number(value, name, minimum=0):
    value = float(value)
    if not math.isfinite(value) or value < minimum:
        raise ValueError(f"{name} must be a finite number ≥ {minimum}")
    return value


def textgrid_segments(track, manifest, duration):
    if track.get("lhotse_supervisions"):
        manifests = lhotse_supervisions(local_path(track["lhotse_supervisions"], manifest))
        return manifests[track["lhotse_recording_id"]]
    if not track.get("textgrid"):
        segments = track.get("segments")
        if not isinstance(segments, list):
            raise ValueError("Provide a TextGrid or a list of reference segments for each speaker")
        return segments

    from charset_normalizer import from_bytes
    from textgrids import TextGrid

    source = local_path(track["textgrid"], manifest)
    content = source.read_bytes()
    grid = TextGrid()
    if content.startswith(b"ooBinaryFile"):
        grid.parse(content)
    else:
        encoding = track.get("encoding")
        if encoding is None:
            result = from_bytes(content[:10 * 1024]).best()
            encoding = result.encoding if result else "utf-8-sig"
            if encoding in {"ascii", "utf_8"}:
                encoding = "utf-8-sig"
        grid.parse(content.decode(encoding).removeprefix("\ufeff").encode("utf-8"))
    tier_name = track.get("tier")
    if tier_name is None:
        if len(grid) != 1:
            raise ValueError(f"Select an interval tier from {source}: {', '.join(grid)}")
        tier_name = next(iter(grid))
    tier = grid[tier_name]
    if tier.is_point_tier:
        raise ValueError(f"{tier_name!r} in {source} is a point tier. Select an interval tier.")
    return [
        {"start": interval.xmin, "end": min(interval.xmax, duration), "text": interval.text}
        for interval in tier
        if interval.text.strip() not in SILENCE_LABELS and interval.xmin < duration
    ]


@lru_cache(maxsize=4)
def lhotse_supervisions(path):
    opener = gzip.open if path.suffix == ".gz" else open
    recordings = {}
    with opener(path, "rt", encoding="utf-8") as source:
        for line in source:
            row = json.loads(line)
            start = row["start"]
            recordings.setdefault(row["recording_id"], []).append(
                {"start": start, "end": start + row["duration"], "text": row["text"]}
            )
    return recordings


def render_audio(session, tracks, manifest, target, ffmpeg):
    command = [ffmpeg, "-nostdin", "-v", "error", "-y"]
    if session.get("audio"):
        path = local_path(session["audio"], manifest)
        command.extend(["-protocol_whitelist", "file,pipe", "-i", str(path), "-map", "0:a:0"])
    else:
        graph = []
        inputs = []
        for index, track in enumerate(tracks):
            path = local_path(track["audio"], manifest)
            command.extend(["-protocol_whitelist", "file,pipe", "-i", str(path)])
            delay = round(number(track.get("offset", 0), "offset") * SAMPLE_RATE)
            gain = number(track.get("gain", 1 / len(tracks)), "gain")
            output = f"[track{index}]"
            inputs.append(output)
            graph.append(
                f"[{index}:a:0]aformat=sample_rates={SAMPLE_RATE}:channel_layouts=mono,"
                f"adelay={delay}S:all=1,volume={gain}{output}"
            )
        graph.append("".join(inputs) + f"amix=inputs={len(inputs)}:normalize=0[mix]")
        command.extend(["-filter_complex", ";".join(graph), "-map", "[mix]"])
    command.extend(["-ar", str(SAMPLE_RATE), "-ac", "1", "-c:a", "pcm_s16le", str(target)])
    subprocess.run(command, check=True)
    with wave.open(str(target), "rb") as audio:
        duration = audio.getnframes() / audio.getframerate()
    if duration <= 0:
        raise ValueError(f"{session['id']} has no audio")
    return duration


def prepare_record(session, source, target_manifest, audio_dir, ffmpeg):
    tracks = session.get("tracks", [{"speaker": "speaker-1", **session}])
    if not isinstance(tracks, list) or not tracks or not all(isinstance(track, dict) for track in tracks):
        raise ValueError("tracks must be a nonempty list of objects")
    speakers = [track["speaker"] for track in tracks]
    if not all(isinstance(speaker, str) and speaker.strip() for speaker in speakers):
        raise ValueError("Provide a nonempty speaker label for each track")
    if len(set(speakers)) != len(speakers):
        raise ValueError("Speaker labels must be unique within a recording")

    with tempfile.NamedTemporaryFile(suffix=".wav", dir=audio_dir, delete=False) as audio:
        temporary = Path(audio.name)
    try:
        duration = render_audio(session, tracks, source, temporary, ffmpeg)
        segments = []
        for track in tracks:
            offset = round(number(track.get("offset", 0), "offset") * SAMPLE_RATE) / SAMPLE_RATE
            for segment in textgrid_segments(track, source, duration - offset):
                start = offset + number(segment["start"], "start")
                end = min(offset + number(segment["end"], "end"), duration)
                label = segment["text"].strip()
                if end <= start:
                    raise ValueError(f"Empty reference interval for {session['id']} at {start}")
                if label not in SILENCE_LABELS:
                    segments.append({"start": start, "end": end, "speaker": track["speaker"], "text": label})
        audio_path = audio_dir / f"{session['id']}.{sha256(temporary)[:16]}.wav"
        temporary.replace(audio_path)
    finally:
        temporary.unlink(missing_ok=True)
    result = {
        "id": session["id"],
        "slice": session["slice"],
        "audio": manifest_path(audio_path, target_manifest),
        "duration": duration,
        "segments": sorted(segments, key=lambda segment: (segment["start"], segment["speaker"])),
        "speaker_eval": session.get("speaker_eval", True),
    }
    if "diarization" in session:
        result["diarization"] = session["diarization"]
    return result


def prepare(source, target, audio_dir, ffmpeg):
    records = read_records(source)
    audio_dir.mkdir(parents=True, exist_ok=True)
    write_rows(target, (
        prepare_record(record, source, target, audio_dir.resolve(), ffmpeg)
        for record in records.values()
    ))
