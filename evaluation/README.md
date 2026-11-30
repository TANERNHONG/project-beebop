# Beebop evaluation

The evaluation runs against audio and reference annotations already present on the workstation. Use the same held-out recording IDs for the three single-model baselines, the week-four diarization baseline, and the ensemble. Reserve pilot examples and training corrections in distinct manifests.

## Prepare the references

Install the CPU evaluation tools with Python 3.12 during setup, or install the same packages from a local wheelhouse with `pip --no-index`. Provide FFmpeg on the host for audio preparation. MeetEval builds a native extension from its source distribution, so build its wheel on the target Python and platform during setup.

```bash
python -m pip install -r evaluation/requirements.txt
```

For NSC sessions, annotate each selected speaker's track or tier in a local JSONL selection file. Paths are relative to that file. This is one example for Part 3 Separate Room. Offsets apply in seconds to both audio and annotations. When mixing, the default gain is the reciprocal of the track count and the output runs to the end of the longest track.

```json
{"id":"nsc3-separate-001","slice":"clean-two-speaker","tracks":[{"speaker":"a","audio":"NSC/001-a.wav","textgrid":"NSC/001-a.TextGrid","tier":"words"},{"speaker":"b","audio":"NSC/001-b.wav","textgrid":"NSC/001-b.TextGrid","tier":"words"}]}
```

For Same Room, provide the boundary microphone file at the record level as `audio` and specify the corresponding speaker TextGrid tiers under `tracks`. Check that their timestamps share the boundary microphone time axis and use the per-track `offset` where necessary. For Part 4 and Part 6, select the corresponding local audio and speaker labels in the same way. Provide `diarization` at the record level as `[{ "start": 0, "end": 1, "speaker": "a" }]` when independently checked speech intervals are available. The default uses the transcript interval timings as the speech reference.

For synthetic three- or four-speaker mixtures, list dry tracks with speaker labels and offsets chosen for the target amount of overlap. Split recordings by source speaker or session before mixing to keep training sources and evaluation sources distinct.

The Lhotse NSC recipe can index individual parts of the distribution. In an environment prepared with the NSC fork of Praat-textgrids, install the fork at the reviewed commit during setup and run the indexer. The recipe recognizes specific part names such as `PART3_SameCloseMic`. Check the part identifiers against the recipe and the local distribution. [Lhotse NSC recipe](https://lhotse.readthedocs.io/en/v1.27.0/_modules/lhotse/recipes/nsc.html)

```bash
python -m pip install --force-reinstall "git+https://github.com/pzelasko/Praat-textgrids@<reviewed-commit>"
python -m evaluation nsc-index /data/nsc /data/nsc-index --part PART3_SameCloseMic
```

For each selected track, supply `lhotse_supervisions` pointing to the resulting supervision JSONL or JSONL.GZ and `lhotse_recording_id` identifying the record in that file. These fields can stand in for `textgrid` and `tier`. The selection file assigns speaker labels and pairs the recordings that share a session.

For a locally exported MNSC utterance, use one entry per utterance in the official test splits and set `speaker_eval` to false. Replace the example duration and transcript with those from the reference. This slice reports WER and CER. [MNSC dataset](https://huggingface.co/datasets/MERaLiON/Multitask-National-Speech-Corpus-v1)

```json
{"id":"mnsc-test-001","slice":"mnsc-utterance","audio":"MNSC/test/001.flac","speaker_eval":false,"segments":[{"start":0.0,"end":1.8,"text":"Can lah, I'll go."}]}
```

Prepare the final manifest and local copies for the worker.

```bash
python -m evaluation prepare /data/selected.jsonl /data/reference.jsonl /data/eval-audio
```

The preparation command skips NSC silence labels `<S>` and `<Z>`. Review the resulting reference text, speaker assignments, duration, and interval coverage before freezing the evaluation set. The reference manifest records each recording's slice, normalized audio path, duration, and speaker-labeled text.

## Establish baselines and run ablations

Stop the regular worker queue consumer before running a one-off inference benchmark on the same GPU. Use an absolute bind mount whose data is readable by UID 10001 and whose run-output directory is writable by that UID. The selected audio must be reachable inside the mount from the paths in the reference manifest. The runtime reads the deployed model manifest from `/models/MANIFEST.txt`.

```bash
docker compose stop worker
docker compose run --rm --no-deps -v /srv/beebop/eval:/eval worker \
  python -m evaluation run /eval/reference.jsonl /eval/week4-runs \
  --scenario meralion --scenario polyglot --scenario whisper
docker compose run --rm --no-deps -v /srv/beebop/eval:/eval worker \
  python -m evaluation run /eval/reference.jsonl /eval/week6-runs \
  --scenario meralion+polyglot --scenario meralion+whisper --scenario polyglot+whisper \
  --scenario ensemble-vote --scenario ensemble
docker compose run --rm --no-deps -v /srv/beebop/eval:/eval worker \
  python -m evaluation run /eval/reference.jsonl /eval/week6-runs \
  --scenario ensemble --recording nsc3-separate-001 --repeats 3
docker compose start worker
```

Rerun an interrupted command with the same inputs to resume completed runs. Each result records the audio and runtime fingerprints and the inference elapsed time, including model loads. Peak worker GPU memory is PyTorch's allocator measurement and excludes the separate reconciler process. See the deployment preflight for model and egress checks.

## Score and assess

```bash
python -m evaluation score /srv/beebop/eval/reference.jsonl /srv/beebop/eval/week4-runs -o week4.json
python -m evaluation score /srv/beebop/eval/reference.jsonl /srv/beebop/eval/week4-runs /srv/beebop/eval/week6-runs -o scores.json
python -m evaluation report scores.json --week4 week4.json --evidence pilot-evidence.json -o report.json
```

Each scenario includes aggregate and per-slice metrics with numerators and denominators. Rates are fractions. The scorer uses the first run for accuracy. It compares three or more pinned repeats byte for byte at the transcript-text level. WER uses chronological segment order and CER ignores spaces. cpWER permutes speaker labels separately per conversation, concatenates each speaker's normalized words in time order, then pools errors across recordings. DER uses regular diarization, full audio scoring windows, a 0.25 second collar, and overlap included. [JiWER](https://jitsi.github.io/jiwer/reference/process/) · [MeetEval](https://github.com/fgnt/meeteval) · [pyannote.metrics](https://pyannote.github.io/pyannote-metrics/reference.html)

The hallucination check compares lexical output tokens against the preserved raw ASR candidate tokens for the recording. The model's choice validation is also enforced separately in the inference pipeline. The gate requires the full speaker evaluation set for S1–S3.

Supply measured pilot evidence using the following fields. The three timing and accuracy thresholds remain provisional until the week-four baseline review. After that review, record the confirmed values and change `targets_confirmed` to true.

```json
{
  "targets_confirmed": false,
  "relative_improvement_target": 0.10,
  "review_ratio_target": 3.0,
  "throughput_ratio_target": 1.0,
  "offline": {
    "egress_blocked": true,
    "completed": true,
    "outbound_connections": 0,
    "capture": "captures/actual-run.pcap"
  },
  "review": [],
  "throughput": []
}
```

The connection capture should cover the entire inference run on the isolated worker and count external connections. For review, record `recording`, `audio_seconds`, and `elapsed_seconds` for each reviewer session on at least ten minutes of audio. For throughput, supply the same fields plus `gpu` and use the job's end-to-end processing time for a recording of at least one hour. Include elapsed ingest and processing time, excluding human review. These are supplied observations. The report distinguishes pending evidence from measured failures.

At week six, use S1 to decide whether to retain the ensemble or pursue the best single model with the aligner. Produce the final report after the pilot using the confirmed thresholds and the retained week-four baseline. Keep details about the source manifest, model pins, offline capture, job timing, and review sessions with the report.
