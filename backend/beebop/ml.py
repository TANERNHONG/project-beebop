"""Local model adapters. Heavy imports are deferred to the GPU worker."""

from contextlib import contextmanager
from dataclasses import dataclass
import gc
import json
import logging
import math
import os
from pathlib import Path
import random
import re
import subprocess
import sys

from .consensus import is_han, surfaces


MODEL_DIRS = {
    "diarizer": "pyannote-community-1",
    "meralion": "meralion-3-3b-asr",
    "polyglot": "polyglot-lion-1.7b",
    "whisper": "whisper-large-v3",
    "aligner": "qwen3-forced-aligner-0.6b",
    "mms": "mms-forced-aligner",
    "reconciler": "sealion-v5-9b",
}
SAMPLE_RATE = 16000
SEED = 3187
LOGGER = logging.getLogger(__name__)


@dataclass(frozen=True)
class Model:
    path: Path
    repo: str
    revision: str

    def provenance(self):
        return {"model_id": self.repo, "model_commit": self.revision}


def local_models(required: list[str]) -> dict[str, Model]:
    root = Path(os.environ.get("BEEBOP_MODEL_DIR", "models")).resolve()
    try:
        manifest = json.loads((root / "MANIFEST.txt").read_text(encoding="utf-8"))
        if manifest.get("version") != 1 or not isinstance(manifest.get("models"), dict):
            raise ValueError("Unsupported model manifest")
    except (OSError, ValueError, AttributeError) as exc:
        raise RuntimeError(f"Load a pinned local model mirror at {root} before inference.") from exc

    optional = ["mms"] if MODEL_DIRS["mms"] in manifest["models"] else []
    models = {}
    for key in [*required, *optional]:
        name = MODEL_DIRS[key]
        path = (root / name).resolve()
        entry = manifest["models"].get(name, {})
        repo, revision = entry.get("repo", ""), entry.get("revision", "")
        if not path.is_relative_to(root) or not path.is_dir() or not repo or not re.fullmatch(
            r"[0-9a-f]{40}", revision
        ):
            raise RuntimeError(f"Missing pinned local model {name} in {root}")
        models[key] = Model(path, repo, revision)
    return models


def configure_runtime() -> None:
    os.environ.update({
        "HF_HUB_OFFLINE": "1",
        "TRANSFORMERS_OFFLINE": "1",
        "HF_HUB_DISABLE_TELEMETRY": "1",
        "HF_HUB_DISABLE_IMPLICIT_TOKEN": "1",
        "PYANNOTE_METRICS_ENABLED": "0",
        "VLLM_NO_USAGE_STATS": "1",
        "DO_NOT_TRACK": "1",
        "TOKENIZERS_PARALLELISM": "false",
        "CUBLAS_WORKSPACE_CONFIG": ":4096:8",
        "PYTHONHASHSEED": str(SEED),
    })
    import numpy as np
    import torch

    random.seed(SEED)
    np.random.seed(SEED)
    torch.manual_seed(SEED)
    torch.use_deterministic_algorithms(True)
    torch.backends.cudnn.benchmark = False
    torch.backends.cudnn.deterministic = True


def device() -> str:
    return os.environ.get("BEEBOP_DEVICE", "cuda:0")


def _dtype():
    import torch

    return torch.bfloat16 if device().startswith("cuda") else torch.float32


@contextmanager
def stage():
    """Release each stage's allocator cache before starting the next model."""
    import torch

    try:
        with torch.inference_mode():
            yield
    finally:
        gc.collect()
        if torch.cuda.is_initialized():
            torch.cuda.empty_cache()


def diarize(model: Model, samples, duration: float, num_speakers, min_speakers):
    import torch
    from pyannote.audio import Pipeline

    pipeline = Pipeline.from_pretrained(str(model.path))
    pipeline.to(torch.device(device()))
    hints = {}
    if num_speakers is not None:
        hints["num_speakers"] = num_speakers
    if min_speakers is not None:
        hints["min_speakers"] = min_speakers
    output = pipeline(
        {"waveform": torch.from_numpy(samples).unsqueeze(0), "sample_rate": SAMPLE_RATE},
        **hints,
    )
    annotations = {}
    for key, annotation in (
        ("regular", output.speaker_diarization),
        ("exclusive", output.exclusive_speaker_diarization),
    ):
        turns = [
            {"start": max(0.0, float(turn.start)), "end": min(duration, float(turn.end)),
             "speaker": str(speaker)}
            for turn, _, speaker in annotation.itertracks(yield_label=True)
        ]
        annotations[key] = sorted(
            (turn for turn in turns if turn["start"] < turn["end"]),
            key=lambda turn: (turn["start"], turn["end"], turn["speaker"]),
        )
    return annotations


def voice_spans(pcm) -> list[tuple[int, int]]:
    import webrtcvad

    vad = webrtcvad.Vad(1)
    frame_size = SAMPLE_RATE * 30 // 1000
    spans = []
    for start in range(0, len(pcm), frame_size):
        frame = pcm[start:start + frame_size].tobytes().ljust(frame_size * 2, bytes(1))
        if vad.is_speech(frame, SAMPLE_RATE):
            spans.append((start, min(start + frame_size, len(pcm))))
    return spans


def load_asr(key: str, model: Model):
    path = str(model.path)
    if key == "meralion":
        from meralion_3_asr import Meralion3ASR

        asr = Meralion3ASR.from_pretrained(
            path, backend="transformers", device=device(), dtype=_dtype(), batch_size=1
        )
        return lambda clip: (asr.transcribe((clip, SAMPLE_RATE)).strip(), "")
    if key == "polyglot":
        from qwen_asr import Qwen3ASRModel

        asr = Qwen3ASRModel.from_pretrained(
            path, dtype=_dtype(), device_map=device(), max_inference_batch_size=1,
            max_new_tokens=384, local_files_only=True,
        )
        asr.model.generation_config.do_sample = False
        asr.model.generation_config.num_beams = 1

        def transcribe(clip):
            result = asr.transcribe(audio=(clip, SAMPLE_RATE), language=None)[0]
            return result.text.strip(), result.language or ""

        return transcribe

    from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor

    processor = AutoProcessor.from_pretrained(path, local_files_only=True)
    asr = AutoModelForSpeechSeq2Seq.from_pretrained(
        path, dtype=_dtype(), local_files_only=True
    ).to(device()).eval()

    def transcribe(clip):
        inputs = processor(clip, sampling_rate=SAMPLE_RATE, return_tensors="pt")
        features = inputs.input_features.to(device=device(), dtype=_dtype())
        tokens = asr.generate(
            features, task="transcribe", do_sample=False, num_beams=1, max_new_tokens=384
        )
        return processor.batch_decode(tokens, skip_special_tokens=True)[0].strip(), ""

    return transcribe


def alignment_language(text: str, hint: str) -> tuple[str, str | None]:
    languages = {language.strip().lower() for language in hint.split(",")}
    if any("\u0b80" <= char <= "\u0bff" for char in text) or "tamil" in languages:
        return "English", "tam"
    if "malay" in languages or "indonesian" in languages:
        return "English", "msa" if "malay" in languages else "ind"
    if any(is_han(char) for char in text):
        return ("Cantonese" if "cantonese" in languages else "Chinese"), None
    supported = {
        "french", "german", "italian", "japanese", "korean", "portuguese", "russian", "spanish"
    }
    return next((name.title() for name in sorted(languages & supported)), "English"), None


def load_aligner(model: Model):
    from qwen_asr import Qwen3ForcedAligner

    aligner = Qwen3ForcedAligner.from_pretrained(
        str(model.path), dtype=_dtype(), device_map=device(), local_files_only=True
    )

    def align(clip, text, language):
        result = aligner.align(audio=(clip, SAMPLE_RATE), text=text, language=language)[0]
        return [(word.text, word.start_time, word.end_time) for word in result]

    return align


def load_mms(model: Model):
    """Optional local MMS CTC fallback for a language unsupported by Qwen."""
    import torch
    from torchaudio.functional import forced_align, merge_tokens
    from transformers import AutoModelForCTC, AutoTokenizer
    from uroman import Uroman

    path = str(model.path)
    aligner = AutoModelForCTC.from_pretrained(
        path, dtype=_dtype(), local_files_only=True
    ).to(device()).eval()
    tokenizer = AutoTokenizer.from_pretrained(
        path, word_delimiter_token=None, local_files_only=True
    )
    vocabulary = {key.lower(): value for key, value in tokenizer.get_vocab().items()}
    blank = aligner.config.pad_token_id
    romanizer = Uroman()

    def align(clip, text, language):
        tokens = []
        words = []
        for word, _ in surfaces(text):
            romanized = romanizer.romanize_string(word, lcode=language).lower()
            ids = [vocabulary[char] for char in romanized if char in vocabulary and char.isalpha()]
            if ids:
                words.append((word, len(tokens), len(tokens) + len(ids)))
                tokens.extend(ids)
        if not tokens or len(clip) < 400:
            return []
        waveform = torch.from_numpy(clip).to(device=device(), dtype=_dtype()).unsqueeze(0)
        log_probs = aligner(waveform).logits.float().log_softmax(-1).cpu()
        required = len(tokens) + sum(left == right for left, right in zip(tokens, tokens[1:]))
        if required > log_probs.shape[1]:
            return []
        path, scores = forced_align(log_probs, torch.tensor([tokens]), blank=blank)
        spans = merge_tokens(path[0], scores[0].exp(), blank=blank)
        if [span.token for span in spans] != tokens:
            return []
        step = aligner.config.inputs_to_logits_ratio / SAMPLE_RATE
        return [(word, spans[start].start * step, spans[end - 1].end * step)
                for word, start, end in words]

    return align


def choose(model: Model, requests: list[dict]) -> list[str]:
    if not requests:
        return []
    executable = os.environ.get("BEEBOP_RECONCILER_PYTHON", sys.executable)
    memory_fraction = float(os.environ.get("BEEBOP_VLLM_MEMORY_FRACTION", "0.85"))
    if not math.isfinite(memory_fraction) or not 0 < memory_fraction <= 1:
        raise ValueError("BEEBOP_VLLM_MEMORY_FRACTION must be above zero and at most one.")
    timeout = int(os.environ.get("BEEBOP_RECONCILER_TIMEOUT", "3600"))
    try:
        proc = subprocess.run(
            [
                executable, str(Path(__file__).with_name("reconcile.py")),
                str(model.path), str(SEED), str(memory_fraction),
            ],
            input=json.dumps(requests, ensure_ascii=True),
            encoding="utf-8",
            capture_output=True,
            timeout=timeout,
            check=True,
        )
        # vLLM startup can print logs on stdout. The worker appends one tagged result.
        reply = next(
            line.removeprefix("BEEBOP_REPLIES=")
            for line in reversed(proc.stdout.splitlines())
            if line.startswith("BEEBOP_REPLIES=")
        )
        replies = json.loads(reply)
        if not isinstance(replies, list) or len(replies) != len(requests):
            raise ValueError("Unexpected reconciler response count")
        return replies
    except (OSError, subprocess.SubprocessError, StopIteration, ValueError) as exc:
        LOGGER.warning("Local reconciler failed (%s). Keeping the vote.", type(exc).__name__)
        return [""] * len(requests)
