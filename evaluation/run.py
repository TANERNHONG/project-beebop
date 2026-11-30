import hashlib
import json
import os
import platform
import sys
import time
import wave
from pathlib import Path

from .common import SCENARIOS, local_path, read_records, read_rows, sha256, write_rows


def run(manifest, output, scenarios, repeats, selected, model_manifest):
    from beebop import pipeline
    import torch

    records = read_records(manifest)
    unknown = set(selected) - records.keys()
    if unknown:
        raise ValueError(f"Unknown recording IDs: {', '.join(sorted(unknown))}")
    if selected:
        records = {key: row for key, row in records.items() if key in selected}

    if model_manifest is not None:
        if model_manifest.name != "MANIFEST.txt":
            raise ValueError("--model-manifest must select the deployed MANIFEST.txt")
        os.environ["BEEBOP_MODEL_DIR"] = str(model_manifest.resolve().parent)
    else:
        model_manifest = Path(os.environ.get("BEEBOP_MODEL_DIR", "models")) / "MANIFEST.txt"
    device = torch.device(os.environ.get("BEEBOP_DEVICE", "cuda:0"))
    cuda = device.type == "cuda" and torch.cuda.is_available()
    gpu = torch.cuda.get_device_name(device) if cuda else None
    package = Path(pipeline.__file__).parent
    runtime = {
        "manifest": sha256(model_manifest), "gpu": gpu,
        "cuda": torch.version.cuda, "torch": str(torch.__version__),
        "python": platform.python_version(),
        "pipeline": {
            name: sha256(package / name)
            for name in ("pipeline.py", "ml.py", "consensus.py", "reconcile.py")
            if (package / name).is_file()
        },
        "environment": {
            name: os.environ[name]
            for name in (
                "BEEBOP_DEVICE", "BEEBOP_VLLM_MEMORY_FRACTION",
                "BEEBOP_RECONCILER_TIMEOUT", "CUDA_VISIBLE_DEVICES",
            )
            if name in os.environ
        },
    }
    runtime_hash = hashlib.sha256(json.dumps(runtime, sort_keys=True).encode()).hexdigest()
    for recording_id, record in records.items():
        audio = local_path(record["audio"], manifest)
        with wave.open(str(audio), "rb") as source:
            if (source.getnchannels(), source.getframerate(), source.getsampwidth()) != (1, 16_000, 2):
                raise ValueError(f"Expected 16-bit 16 kHz mono WAV at {audio}")
        audio_hash = sha256(audio)
        for scenario in scenarios:
            models, reconcile = SCENARIOS[scenario]
            for repeat in range(1, repeats + 1):
                target = output / scenario / f"{recording_id}.{repeat}.jsonl"
                key = {
                    "id": recording_id, "scenario": scenario, "repeat": repeat,
                    "audio_sha256": audio_hash, "runtime_sha256": runtime_hash,
                }
                if target.exists():
                    rows = list(read_rows(target))
                    if len(rows) == 1 and all(rows[0].get(name) == value for name, value in key.items()):
                        continue
                    raise ValueError(f"Existing run differs from current inputs: {target}")
                print(f"{scenario} / {recording_id} / run {repeat}", file=sys.stderr, flush=True)
                if cuda:
                    torch.cuda.synchronize(device)
                    torch.cuda.reset_peak_memory_stats(device)
                started = time.perf_counter()
                result = pipeline.process_audio(audio, asr_models=models, reconcile=reconcile)
                if cuda:
                    torch.cuda.synchronize(device)
                seconds = time.perf_counter() - started
                write_rows(target, [{
                    **key, "seconds": seconds, "gpu": gpu, "runtime": runtime,
                    "peak_worker_gpu_bytes": torch.cuda.max_memory_allocated(device) if cuda else None,
                    "result": result,
                }])
