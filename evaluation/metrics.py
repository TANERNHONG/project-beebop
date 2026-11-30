import json
import re
import unicodedata
from collections import defaultdict

from .common import GUIDELINE_VERSION, SCENARIOS, read_records, read_rows, sha256

ANNOTATION = re.compile(r"<[^<>\n]+>|\[[^\[\]\n]+\]|\{[^{}\n]+\}")
PARTICLES = {
    "laa": "lah", "laah": "lah", "lahh": "lah",
    "lehh": "leh", "lorr": "lor", "mehh": "meh", "horr": "hor",
    "siah": "sia", "siiia": "sia", "ahh": "ah",
}


def tokens(text, *, scoring=True):
    text = unicodedata.normalize("NFKC", text).casefold()
    if scoring:
        text = ANNOTATION.sub(" ", text)
    characters = []
    for char in text:
        if char in ("'", "’", "ʼ"):
            continue
        if unicodedata.name(char, "").startswith("CJK UNIFIED IDEOGRAPH"):
            characters.extend((" ", char, " "))
        elif unicodedata.category(char)[0] in "LMN":
            characters.append(char)
        else:
            characters.append(" ")
    words = "".join(characters).split()
    return [PARTICLES.get(token, token) for token in words] if scoring else words


def ordered(segments):
    return sorted(segments, key=lambda row: (row["start"], row["end"], row["speaker"]))


def speaker_text(segments):
    speakers = defaultdict(list)
    for row in segments:
        words = tokens(row["text"])
        if words:
            speakers[row["speaker"]].extend(words)
    return {speaker: " ".join(words) for speaker, words in speakers.items()}


def measure_words_and_chars(reference, hypothesis, speaker_eval):
    from jiwer import process_characters, process_words

    reference_words = [token for row in reference for token in tokens(row["text"])]
    hypothesis_words = [token for row in hypothesis for token in tokens(row["text"])]
    word_error = process_words(" ".join(reference_words), " ".join(hypothesis_words))
    character_error = process_characters("".join(reference_words), "".join(hypothesis_words))
    values = {}
    for key, error in (("wer", word_error), ("cer", character_error)):
        counts = {key: getattr(error, key) for key in ("substitutions", "deletions", "insertions")}
        values[key] = {**counts, "errors": sum(counts.values()), "reference": error.hits + error.substitutions + error.deletions}

    if speaker_eval:
        if reference_words and hypothesis_words:
            from meeteval.wer.wer.cp import cp_word_error_rate

            cp = cp_word_error_rate(speaker_text(reference), speaker_text(hypothesis))
            values["cpwer"] = {
                "errors": cp.errors, "reference": cp.length, "insertions": cp.insertions,
                "deletions": cp.deletions, "substitutions": cp.substitutions,
            }
        else:
            values["cpwer"] = values["wer"].copy()
    return values


def measure_diarization(reference, hypothesis, duration, recording_id):
    from pyannote.core import Annotation, Segment, Timeline
    from pyannote.metrics.diarization import DiarizationErrorRate

    def annotation(intervals):
        result = Annotation(uri=recording_id)
        for index, interval in enumerate(intervals):
            result[Segment(interval["start"], interval["end"]), index] = interval["speaker"]
        return result

    metric = DiarizationErrorRate(collar=0.25, skip_overlap=False)
    detail = metric.compute_components(
        annotation(reference), annotation(hypothesis), uem=Timeline([Segment(0, duration)])
    )
    components = {key: float(detail[key]) for key in ("confusion", "false alarm", "missed detection")}
    return {**components, "errors": sum(components.values()), "reference": float(detail["total"])}


def unsupported_words(result):
    chunks = result.get("asr_outputs")
    if chunks is None:
        return None
    vocabulary = {
        word
        for chunk in chunks
        for candidate in chunk["candidates"]
        for word in tokens(candidate["text"], scoring=False)
    }
    return [
        word
        for segment in result["segments"]
        for word in tokens(segment["text"], scoring=False)
        if word not in vocabulary
    ]


def transcript(result):
    return "\n".join(segment["text"] for segment in result["segments"])


def score_case(record, run):
    reference = ordered(record["segments"])
    result = run["result"]
    hypothesis = ordered(result["segments"])
    duration = record["duration"]
    if abs(duration - result["duration"]) > 0.05:
        raise ValueError(f"Duration mismatch for {record['id']}")
    values = measure_words_and_chars(reference, hypothesis, record.get("speaker_eval", True))
    if record.get("speaker_eval", True):
        values["der"] = measure_diarization(
            record.get("diarization", reference), result["diarization"]["regular"],
            duration, record["id"],
        )
    return values


def aggregate(measurements):
    totals = defaultdict(lambda: defaultdict(float))
    for measurement in measurements:
        for metric, counts in measurement.items():
            for key, count in counts.items():
                totals[metric][key] += count
    return {
        metric: {**counts, "rate": counts["errors"] / counts["reference"] if counts["reference"] else None}
        for metric, counts in totals.items()
    }


def score(reference_path, paths):
    records = read_records(reference_path)
    runs = defaultdict(lambda: defaultdict(dict))
    files = [
        reference for path in paths
        for reference in (sorted(path.rglob("*.jsonl")) if path.is_dir() else (path,))
    ]
    for path in files:
        for row in read_rows(path):
            scenario = row["scenario"]
            if scenario not in SCENARIOS:
                raise ValueError(f"Unknown scenario {scenario!r}")
            if row["id"] not in records:
                raise ValueError(f"Run has no matching reference for {row['id']!r}")
            repeats = runs[scenario][row["id"]]
            if row["repeat"] in repeats:
                raise ValueError(f"Duplicate run {scenario}/{row['id']}/{row['repeat']}")
            repeats[row["repeat"]] = row
    if not runs:
        raise ValueError("No runs to score")

    report = {"guideline_version": GUIDELINE_VERSION, "reference_sha256": sha256(reference_path), "scenarios": {}}
    for scenario, cases in runs.items():
        slices = defaultdict(list)
        measurements = {}
        coverage = {}
        case_hashes = {}
        revisions = set()
        for recording_id, repeats in cases.items():
            if 1 not in repeats:
                raise ValueError(f"Missing first run for {scenario}/{recording_id}")
            rows = list(repeats.values())
            provenance = {(row.get("audio_sha256"), row.get("runtime_sha256")) for row in rows}
            if len(provenance) != 1:
                raise ValueError(f"Run provenance changed for {scenario}/{recording_id}")
            audio_hash, runtime_hash = next(iter(provenance))
            case_hashes[recording_id] = audio_hash
            revisions.update(json.dumps(row["result"].get("model_revisions", {}), sort_keys=True) for row in rows)
            record = records[recording_id]
            measurements[recording_id] = value = score_case(record, repeats[1])
            slices[record["slice"]].append(value)
            missing = [unsupported_words(row["result"]) for row in rows]
            coverage[recording_id] = {
                "audio_sha256": audio_hash,
                "runtime_sha256": runtime_hash,
                "model_manifest_sha256": repeats[1].get("runtime", {}).get("manifest"),
                "repeat_count": len(repeats),
                "duration": record["duration"],
                "first_run_seconds": repeats[1]["seconds"],
                "gpu": repeats[1].get("gpu"),
                "peak_worker_gpu_bytes": repeats[1].get("peak_worker_gpu_bytes"),
                "consistent": len({transcript(row["result"]) for row in rows}) == 1
                if len(rows) >= 3 and audio_hash and runtime_hash else None,
                "unsupported_words": {
                    str(row["repeat"]): words for row, words in zip(rows, missing) if words
                },
                "provenance_complete": None not in missing,
            }
        if len(revisions) > 1:
            raise ValueError(f"Model revisions changed within scenario {scenario}")
        report["scenarios"][scenario] = {
            "overall": aggregate(measurements.values()),
            "slices": {name: aggregate(values) for name, values in sorted(slices.items())},
            "coverage": coverage,
            "model_revisions": json.loads(next(iter(revisions))),
            "missing_recordings": sorted(records.keys() - cases.keys()),
            "speaker_recordings": {
                recording_id: case_hashes.get(recording_id)
                for recording_id, record in records.items()
                if record.get("speaker_eval", True)
            },
            "speaker_recordings_complete": all(
                recording_id in cases for recording_id, record in records.items()
                if record.get("speaker_eval", True)
            ),
        }
    return report
