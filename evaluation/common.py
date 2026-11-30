import hashlib
import json
import os
import re
import tempfile
from pathlib import Path

GUIDELINE_VERSION = "1.2"
MODELS = ("meralion", "polyglot", "whisper")
SCENARIOS = {
    "meralion": (("meralion",), False),
    "polyglot": (("polyglot",), False),
    "whisper": (("whisper",), False),
    "meralion+polyglot": (("meralion", "polyglot"), False),
    "meralion+whisper": (("meralion", "whisper"), False),
    "polyglot+whisper": (("polyglot", "whisper"), False),
    "ensemble-vote": (MODELS, False),
    "ensemble": (MODELS, True),
}


def read_rows(path):
    with path.open(encoding="utf-8-sig") as source:
        for number, line in enumerate(source, 1):
            if line.isspace():
                continue
            try:
                value = json.loads(line)
                if not isinstance(value, dict):
                    raise ValueError("each row must be a JSON object")
            except ValueError as exc:
                raise ValueError(f"{path}, line {number}: {exc}") from exc
            yield value


def write_rows(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        "w", encoding="utf-8", newline="\n", dir=path.parent, delete=False
    ) as target:
        temporary = Path(target.name)
        try:
            for row in rows:
                target.write(json.dumps(row, ensure_ascii=False, allow_nan=False) + "\n")
            target.close()
            temporary.replace(path)
        finally:
            target.close()
            temporary.unlink(missing_ok=True)


def read_records(path):
    records = {}
    for row in read_rows(path):
        key = row["id"]
        if not isinstance(key, str) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,79}", key):
            raise ValueError(f"Invalid recording ID {key!r} in {path}")
        if key in records:
            raise ValueError(f"Duplicate recording ID {key!r} in {path}")
        records[key] = row
    if not records:
        raise ValueError(f"No recordings in {path}")
    return records


def local_path(value, manifest):
    path = (manifest.resolve().parent / value).resolve()
    if not path.is_file():
        raise FileNotFoundError(path)
    return path


def manifest_path(path, manifest):
    try:
        return os.path.relpath(path, manifest.resolve().parent)
    except ValueError:
        return str(path)


def sha256(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()
