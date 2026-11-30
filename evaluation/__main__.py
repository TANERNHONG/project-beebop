import argparse
import json
import subprocess
import sys
from pathlib import Path

from .common import SCENARIOS, write_rows
from .metrics import score
from .prepare import prepare
from .report import build_report, read_json
from .run import run


def nsc_index(corpus, output, parts):
    from lhotse.recipes.nsc import prepare_nsc

    for part in parts:
        prepare_nsc(corpus, dataset_part=part, output_dir=output)


def output_json(data, output):
    if output:
        write_rows(output, [data])
    else:
        print(json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False))


def positive_integer(value):
    converted = int(value)
    if converted < 1:
        raise argparse.ArgumentTypeError("must be at least 1")
    return converted


def create_parser():
    parser = argparse.ArgumentParser(description="Prepare and score Project Beebop's offline evaluation.")
    commands = parser.add_subparsers(dest="command", required=True)

    index = commands.add_parser("nsc-index", help="Create Lhotse supervisions for selected local NSC parts.")
    index.add_argument("corpus", type=Path)
    index.add_argument("output", type=Path)
    index.add_argument("--part", action="append", required=True)

    prep = commands.add_parser("prepare", help="Prepare a reference manifest and 16 kHz mono audio.")
    prep.add_argument("sessions", type=Path)
    prep.add_argument("manifest", type=Path)
    prep.add_argument("audio_dir", type=Path)
    prep.add_argument("--ffmpeg", default="ffmpeg")

    bench = commands.add_parser("run", help="Run selected offline inference benchmarks on the GPU worker.")
    bench.add_argument("manifest", type=Path)
    bench.add_argument("output_dir", type=Path)
    bench.add_argument("--scenario", choices=SCENARIOS, action="append")
    bench.add_argument("--repeats", type=positive_integer, default=1)
    bench.add_argument("--recording", action="append", default=[])
    bench.add_argument("--model-manifest", type=Path)

    scoring = commands.add_parser("score", help="Score completed runs against the reference manifest.")
    scoring.add_argument("manifest", type=Path)
    scoring.add_argument("runs", type=Path, nargs="+")
    scoring.add_argument("-o", "--output", type=Path)

    gate = commands.add_parser("report", help="Report evidence against acceptance criteria S1 to S7.")
    gate.add_argument("scores", type=Path)
    gate.add_argument("--week4", type=Path)
    gate.add_argument("--week4-scenario", choices=SCENARIOS, default="whisper")
    gate.add_argument("--evidence", type=Path)
    gate.add_argument("-o", "--output", type=Path)
    return parser


def main():
    args = create_parser().parse_args()
    try:
        if args.command == "nsc-index":
            nsc_index(args.corpus, args.output, args.part)
        elif args.command == "prepare":
            prepare(args.sessions, args.manifest, args.audio_dir, args.ffmpeg)
        elif args.command == "run":
            run(args.manifest, args.output_dir, args.scenario or SCENARIOS, args.repeats, args.recording, args.model_manifest)
        elif args.command == "score":
            output_json(score(args.manifest, args.runs), args.output)
        elif args.command == "report":
            output_json(build_report(
                read_json(args.scores),
                read_json(args.week4) if args.week4 else {},
                args.week4_scenario,
                read_json(args.evidence) if args.evidence else {},
            ), args.output)
    except (FileNotFoundError, ImportError, KeyError, TypeError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"Evaluation failed: {error}")


if __name__ == "__main__":
    main()
