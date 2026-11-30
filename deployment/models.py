"""Resolve, materialize, and verify the model snapshots used by the GPU worker."""

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

MODEL_REPOS = {
    "pyannote-community-1": "pyannote/speaker-diarization-community-1",
    "meralion-3-3b-asr": "MERaLiON/MERaLiON-3-3B-ASR",
    "polyglot-lion-1.7b": "knoveleng/polyglot-lion-1.7b",
    "qwen3-forced-aligner-0.6b": "Qwen/Qwen3-ForcedAligner-0.6B",
    "whisper-large-v3": "openai/whisper-large-v3",
    "sealion-v5-9b": "aisingapore/Qwen-SEA-LION-v5-9B",
}
MMS_REPO = {"mms-forced-aligner": "MahmoudAshraf/mms-300m-1130-forced-aligner"}
REVISION = re.compile(r"[0-9a-f]{40}")


def write_json(path: Path, value: dict) -> None:
    with path.open("x", encoding="utf-8") as file:
        json.dump(value, file, ensure_ascii=False, indent=2, sort_keys=True)
        file.write("\n")


def read_models(path: Path) -> dict:
    with path.open(encoding="utf-8") as file:
        document = json.load(file)
    if document["version"] != 1:
        raise ValueError(f"Unsupported manifest version in {path}.")
    models = document["models"]
    allowed = MODEL_REPOS | MMS_REPO
    if not MODEL_REPOS.keys() <= models.keys() <= allowed.keys():
        raise ValueError(f"{path} must list all six Beebop models, with MMS optional.")
    for name, entry in models.items():
        if entry["repo"] != allowed[name] or not REVISION.fullmatch(entry["revision"]):
            raise ValueError(f"Invalid repository or unresolved commit for {name}.")
    return models


def resolve(lock_file: Path, include_mms: bool) -> None:
    from huggingface_hub import HfApi

    if lock_file.exists():
        raise ValueError(f"{lock_file} already exists. Use a new file for a new lock.")
    api = HfApi()
    repos = MODEL_REPOS | MMS_REPO if include_mms else MODEL_REPOS
    models = {}
    for name, repo in repos.items():
        revision = api.model_info(repo).sha
        if not revision or not REVISION.fullmatch(revision):
            raise ValueError(f"Could not resolve a full commit SHA for {repo}.")
        models[name] = {"repo": repo, "revision": revision}
        print(f"{name}  https://huggingface.co/{repo}/tree/{revision}")
    write_json(lock_file, {"version": 1, "models": models})


def hashes(directory: Path) -> dict[str, str]:
    if not directory.is_dir() or directory.is_symlink():
        raise ValueError(f"Missing model directory or unexpected symlink at {directory}.")
    files = {}
    for path in sorted(directory.rglob("*")):
        if path.is_symlink():
            raise ValueError(f"Model mirror contains a symbolic link at {path}.")
        if path.is_dir():
            continue
        if not path.is_file():
            raise ValueError(f"Model mirror contains a special file at {path}.")
        with path.open("rb") as file:
            files[path.relative_to(directory).as_posix()] = hashlib.file_digest(file, "sha256").hexdigest()
    if not files:
        raise ValueError(f"No files found in {directory}.")
    return files


def verify(output: Path) -> dict:
    if output.is_symlink() or (output / "MANIFEST.txt").is_symlink():
        raise ValueError(f"Unexpected symlink in model root {output}.")
    models = read_models(output / "MANIFEST.txt")
    expected_entries = set(models) | {"MANIFEST.txt"}
    if {path.name for path in output.iterdir()} != expected_entries:
        raise ValueError(f"Model root {output} includes missing or unexpected entries.")
    for name, entry in models.items():
        actual = hashes(output / name)
        expected = entry["files"]
        if actual != expected:
            mismatches = sorted(key for key in actual.keys() | expected.keys() if actual.get(key) != expected.get(key))
            raise ValueError(f"Model files differ from the manifest for {name}: {', '.join(mismatches)}")
        print(f"Verified {name} {entry['revision']} ({len(actual)} files)")
    return models


def mirror(lock_file: Path, output: Path) -> None:
    from huggingface_hub import snapshot_download

    pins = read_models(lock_file)
    if output.is_symlink():
        raise ValueError(f"Model output {output} is a symbolic link.")
    if output.exists():
        models = verify(output)
        actual_pins = {name: {key: entry[key] for key in ("repo", "revision")} for name, entry in models.items()}
        if actual_pins != pins:
            raise ValueError(f"{output} was built from a different lock. Choose a new output directory.")
        return

    snapshots = {}
    for name, entry in pins.items():
        snapshot = snapshot_download(repo_id=entry["repo"], revision=entry["revision"])
        snapshots[name] = Path(snapshot)

    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=f".{output.name}.", dir=output.parent) as scratch:
        stage = Path(scratch) / "models"
        stage.mkdir(mode=0o755)
        for name, snapshot in snapshots.items():
            # Materialize Hub cache symlinks so the mirror can move to a disconnected host.
            shutil.copytree(snapshot, stage / name, symlinks=False)
        models = {name: {**entry, "files": hashes(stage / name)} for name, entry in pins.items()}
        write_json(stage / "MANIFEST.txt", {"version": 1, "models": models})
        os.rename(stage, output)
    print(f"Mirrored {len(models)} pinned models into {output}.")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest="command", required=True)
    lock_parser = subcommands.add_parser("lock", help="Resolve Hugging Face model revisions online")
    lock_parser.add_argument("--lock", type=Path, required=True)
    lock_parser.add_argument("--include-mms", action="store_true")
    mirror_parser = subcommands.add_parser("mirror", help="Download the reviewed revisions and write checksums")
    mirror_parser.add_argument("--lock", type=Path, required=True)
    mirror_parser.add_argument("--output", type=Path, required=True)
    verify_parser = subcommands.add_parser("verify", help="Verify every file locally against MANIFEST.txt")
    verify_parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.command == "lock":
            resolve(args.lock, args.include_mms)
        elif args.command == "mirror":
            mirror(args.lock, args.output)
        else:
            verify(args.output)
    except (ImportError, KeyError, OSError, TypeError, ValueError, RuntimeError) as error:
        print(f"Model setup failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
