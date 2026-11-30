"""Offline speaker-attributed transcription for a normalized working WAV."""

from bisect import bisect_right
from collections import Counter, defaultdict
from collections.abc import Callable
from dataclasses import dataclass, replace
from difflib import SequenceMatcher
import logging
import math
from pathlib import Path
import wave

from . import ml
from .consensus import Word, joins, parse_choice, render, surfaces, vote, word_key


ASR_MODELS = ("meralion", "polyglot", "whisper")
RATE = ml.SAMPLE_RATE
LOGGER = logging.getLogger(__name__)


@dataclass(frozen=True)
class Chunk:
    start: int
    end: int
    owner_start: int
    owner_end: int

    def voice(self, samples):
        return samples[self.start:self.end]


@dataclass
class Candidate:
    model: ml.Model
    text: str
    language: str
    words: list[Word]
    aligner: ml.Model | None = None


def read_wav(path: str | Path):
    import numpy as np

    with wave.open(str(path), "rb") as wav:
        if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, RATE):
            raise ValueError("Expected a mono, 16-bit PCM WAV at 16 kHz.")
        pcm = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2")
    if not len(pcm):
        raise ValueError("Recording contains no audio samples.")
    return pcm, pcm.astype(np.float32) / 32768.0


def make_chunks(spans: list[tuple[int, int]], length: int) -> list[Chunk]:
    """Greedily combine nearby speech and split at the last available pause."""
    padding = RATE // 2
    max_core = 29 * RATE
    islands: list[tuple[int, int]] = []
    for start, end in sorted(spans):
        if islands and start - islands[-1][1] <= RATE // 4:
            islands[-1] = (islands[-1][0], max(end, islands[-1][1]))
        elif end > start:
            islands.append((start, end))

    cores: list[tuple[int, int]] = []
    for start, end in islands:
        if cores and start - cores[-1][1] <= RATE and end - cores[-1][0] <= max_core:
            cores[-1] = (cores[-1][0], end)
            continue
        while end - start > max_core:
            cores.append((start, start + max_core))
            start += max_core
        cores.append((start, end))

    chunks = []
    for index, (start, end) in enumerate(cores):
        left = max(0, start - padding)
        right = min(length, end + padding)
        owner_start = max(left, (cores[index - 1][1] + start) // 2) if index else left
        owner_end = (
            min(right, (end + cores[index + 1][0]) // 2) if index + 1 < len(cores) else right
        )
        chunks.append(Chunk(left, right, owner_start, owner_end))
    return chunks


def align_words(text: str, alignment: list[tuple[str, float, float]], chunk: Chunk) -> list[Word]:
    """Project model timestamps onto original ASR tokens, preserving their surface text."""
    tokens = surfaces(text)
    target = [word_key(token) for token, _ in tokens]
    source = []
    # CTC can return a whitespace-delimited CJK word where Qwen returns characters.
    for item, start, end in alignment:
        parts = surfaces(item)
        if not parts or not math.isfinite(start) or not math.isfinite(end):
            continue
        width = max(0.0, end - start) / len(parts)
        for index, (part, _) in enumerate(parts):
            source.append((word_key(part), start + index * width, start + (index + 1) * width))
    matcher = SequenceMatcher(None, target, [item[0] for item in source], autojunk=False)
    duration = (chunk.end - chunk.start) / RATE
    anchors = {}
    for target_index, source_index, count in matcher.get_matching_blocks():
        for offset in range(count):
            _, start, end = source[source_index + offset]
            if 0 <= start < end <= duration + 0.1:
                anchors[target_index + offset] = min(start, duration), min(end, duration)

    aligned = []
    left = 0.0
    cursor = 0
    for index, (start, end) in sorted({**anchors, len(tokens): (duration, duration)}.items()):
        if index > cursor:
            width = max(0.0, start - left) / (index - cursor)
            aligned.extend((left + step * width, left + (step + 1) * width, True)
                           for step in range(index - cursor))
        if index < len(tokens):
            aligned.append((start, end, False))
        cursor = index + 1
        left = end

    result = []
    offset = chunk.start / RATE
    for (token, join_left), (start, end, estimated) in zip(tokens, aligned, strict=True):
        end = min(duration, max(end, start + 0.015))
        start = max(0.0, min(start, end - 0.015))
        result.append(Word(token, start + offset, end + offset, join_left, estimated))
    return result


def _poor_alignment(words: list[Word]) -> bool:
    return bool(words) and sum(word.estimated for word in words) / len(words) > 0.25


def _run_alignment(samples, chunks, candidates, models, report):
    pending = []
    with ml.stage():
        align = ml.load_aligner(models["aligner"])
        try:
            for index, (chunk, hypotheses) in enumerate(zip(chunks, candidates, strict=True)):
                hint = next((item.language for item in hypotheses if item.language), "")
                clip = chunk.voice(samples)
                for item in hypotheses:
                    if not surfaces(item.text):
                        continue
                    language, fallback = ml.alignment_language(item.text, item.language or hint)
                    try:
                        timestamps = align(clip, item.text, language)
                    except (ValueError, AssertionError, IndexError):
                        timestamps = []
                    item.words = align_words(item.text, timestamps, chunk)
                    item.aligner = models["aligner"]
                    if fallback or _poor_alignment(item.words):
                        pending.append((chunk, item, fallback or "eng"))
                    if fallback:
                        item.words = [replace(word, estimated=True) for word in item.words]
                report(64 + 16 * (index + 1) // len(chunks), "Aligning candidate words")
        finally:
            del align

    if pending and "mms" in models:
        with ml.stage():
            try:
                align_mms = ml.load_mms(models["mms"])
            except ImportError:
                LOGGER.warning("MMS mirror supplied without the optional CTC runtime")
            else:
                try:
                    for chunk, item, language in pending:
                        try:
                            timestamps = align_mms(chunk.voice(samples), item.text, language)
                            alternative = align_words(item.text, timestamps, chunk)
                        except (ValueError, AssertionError, IndexError):
                            continue
                        if sum(word.estimated for word in alternative) <= sum(
                            word.estimated for word in item.words
                        ):
                            item.words = alternative
                            item.aligner = models["mms"]
                finally:
                    del align_mms


class Diarization:
    def __init__(self, annotations):
        self.exclusive = annotations["exclusive"]
        self.ends = [turn["end"] for turn in self.exclusive]
        events = defaultdict(Counter)
        for turn in annotations["regular"]:
            events[turn["start"]][turn["speaker"]] += 1
            events[turn["end"]][turn["speaker"]] -= 1

        active = Counter()
        previous = 0.0
        self.overlaps = []
        for timestamp, changes in sorted(events.items()):
            if timestamp > previous and len(active) > 1:
                self.overlaps.append((previous, timestamp))
            active.update(changes)
            active = +active
            previous = timestamp
        self.overlap_ends = [end for _, end in self.overlaps]

    def speaker(self, start: float, end: float) -> str:
        scores = Counter()
        index = bisect_right(self.ends, start)
        for position in range(index, len(self.exclusive)):
            turn = self.exclusive[position]
            if turn["start"] >= end:
                break
            scores[turn["speaker"]] += min(end, turn["end"]) - max(start, turn["start"])
        return min(scores, key=lambda name: (-scores[name], name), default="UNKNOWN")

    def overlaps_speech(self, start: float, end: float) -> bool:
        index = bisect_right(self.overlap_ends, start)
        return index < len(self.overlaps) and self.overlaps[index][0] < end


def _word_dict(word: Word, agreement=None, flags=()):
    result = {
        "text": word.text, "start": round(word.start, 4), "end": round(word.end, 4),
        "join_left": word.join_left, "estimated": word.estimated,
    }
    if agreement is not None:
        result.update(agreement=agreement, flagged=bool(flags), overlap="overlap" in flags)
    return result


def _speaker_context(diarization, span):
    words = [word for word in span.voted if word is not None]
    if not words:
        words = [word for column in span.columns for word in column.values()]
    return diarization.speaker(min(word.start for word in words), max(word.end for word in words))


def _reconciliation_requests(profiles, diarization):
    requests = []
    for spans in profiles:
        for index, span in enumerate(spans):
            if span.agreed or len(span.alternatives) < 2:
                continue
            span.request_id = len(requests)
            requests.append({
                "candidates": [render(option) for option in span.alternatives],
                "vote": render(span.voted),
                "before": render(word for context in spans[max(0, index - 8):index]
                                 for word in context.voted)[-240:],
                "after": render(word for context in spans[index + 1:index + 9]
                                for word in context.voted)[:240],
                "speaker": _speaker_context(diarization, span),
            })
    return requests


def _segments(hypotheses, spans, diarization, replies):
    groups = []
    for span in spans:
        selected = span.voted
        span_flags = set()
        if not span.agreed:
            span_flags.add("disagreement")
        if span.request_id is not None:
            result = parse_choice(replies[span.request_id], len(span.alternatives))
            if result is None:
                span_flags.add("unsure")
            else:
                selected = span.alternatives[result]
        for word, column in zip(selected, span.columns, strict=True):
            flags = set(span_flags)
            if word is None:
                # Preserve a rejected insertion as a reviewable, empty transcript span.
                start = min(item.start for item in column.values())
                end = max(item.end for item in column.values())
            else:
                start, end = word.start, word.end
                if word.estimated:
                    flags.add("alignment")
            speaker = diarization.speaker(start, end)
            if speaker == "UNKNOWN":
                flags.add("speaker")
            if diarization.overlaps_speech(start, end):
                flags.add("overlap")

            if groups and groups[-1]["speaker"] == speaker and start - groups[-1]["end"] < 0.8:
                group = groups[-1]
                group["start"] = min(group["start"], start)
                group["end"] = max(group["end"], end)
            else:
                group = {"speaker": speaker, "start": start, "end": end, "flags": set(),
                         "words": [], "chosen": [], "columns": []}
                groups.append(group)
            group["flags"].update(flags)
            group["columns"].append(column)
            if word is not None:
                previous = group["chosen"][-1] if group["chosen"] else None
                word = replace(word, join_left=previous is not None and joins(previous, word))
                agreement = sum(
                    word_key(item.text) == word_key(word.text) for item in column.values()
                ) / len(hypotheses)
                group["words"].append(_word_dict(word, agreement, flags))
                group["chosen"].append(word)

    return [
        {
            "start": round(group["start"], 4), "end": round(group["end"], 4),
            "text": render(group["chosen"]), "speaker": group["speaker"],
            "flags": sorted(group["flags"]), "words": group["words"],
            "candidates": [
                {**item.model.provenance(),
                 "text": render(column.get(model) for column in group["columns"])}
                for model, item in enumerate(hypotheses)
            ],
        }
        for group in groups
    ]


def process_audio(
    path: str | Path,
    progress: Callable[[int, str], None] | None = None,
    *,
    asr_models: tuple[str, ...] | list[str] | None = None,
    reconcile: bool = True,
    num_speakers: int | None = None,
    min_speakers: int | None = None,
) -> dict:
    """Run deterministic model passes over the same pause-based chunks."""
    requested = set(ASR_MODELS if asr_models is None else asr_models)
    if not requested or requested.difference(ASR_MODELS):
        raise ValueError("Select one or more of meralion, polyglot, and whisper.")
    hints = [item for item in (num_speakers, min_speakers) if item is not None]
    if len(hints) > 1 or any(type(item) is not int or item < 1 for item in hints):
        raise ValueError("Supply one positive speaker count or minimum.")

    selected = [key for key in ASR_MODELS if key in requested]
    use_reconciler = reconcile and len(selected) > 1
    required = ["diarizer", "aligner", *selected]
    if use_reconciler:
        required.append("reconciler")
    models = ml.local_models(required)
    ml.configure_runtime()
    report = progress if progress is not None else lambda *_: None
    report(5, "Detecting speakers")
    pcm, samples = read_wav(path)
    duration = len(samples) / RATE
    with ml.stage():
        annotations = ml.diarize(models["diarizer"], samples, duration, num_speakers, min_speakers)

    report(20, "Finding pauses")
    voice = ml.voice_spans(pcm)
    voice.extend((round(turn["start"] * RATE), round(turn["end"] * RATE))
                 for turn in annotations["regular"])
    chunks = make_chunks(voice, len(samples))
    candidates = [[] for _ in chunks]
    if chunks:
        for model_index, key in enumerate(selected):
            with ml.stage():
                transcribe = ml.load_asr(key, models[key])
                try:
                    for index, chunk in enumerate(chunks):
                        text, language = transcribe(chunk.voice(samples))
                        candidates[index].append(Candidate(models[key], text, language, []))
                        completed = model_index * len(chunks) + index + 1
                        report(20 + 44 * completed // (len(selected) * len(chunks)),
                               f"Transcribing with {models[key].repo.split('/')[-1]}")
                finally:
                    del transcribe
        _run_alignment(samples, chunks, candidates, models, report)

    report(82, "Voting on words and assigning speakers")
    diarization = Diarization(annotations)
    profiles = []
    for chunk, hypotheses in zip(chunks, candidates, strict=True):
        owned = [
            [word for word in item.words if chunk.owner_start <= word.midpoint * RATE < chunk.owner_end]
            for item in hypotheses
        ]
        profiles.append(vote(owned))

    replies = []
    if use_reconciler:
        requests = _reconciliation_requests(profiles, diarization)
        if requests:
            report(90, "Reconciling disputed words")
            replies = ml.choose(models["reconciler"], requests)
    segments = [segment for items, spans in zip(candidates, profiles, strict=True)
                for segment in _segments(items, spans, diarization, replies)]
    asr_outputs = [
        {
            "start": round(chunk.start / RATE, 4), "end": round(chunk.end / RATE, 4),
            "candidates": [
                {**item.model.provenance(), "text": item.text, "language": item.language,
                 "alignment_model": item.aligner.provenance() if item.aligner else None,
                 "words": [_word_dict(word) for word in item.words]}
                for item in hypotheses
            ],
        }
        for chunk, hypotheses in zip(chunks, candidates, strict=True)
    ]
    report(98, "Preparing the transcript")
    return {
        "duration": duration, "diarization": annotations, "segments": segments,
        "asr_outputs": asr_outputs,
        "model_revisions": {key: item.provenance() for key, item in models.items()},
    }
