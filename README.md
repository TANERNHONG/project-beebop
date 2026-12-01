# Beebop

Beebop turns a recorded conversation into a speaker-labelled Singlish transcript on one offline GPU workstation. Reviewers then check only the phrases the models disagree on.

It is a proof of concept. Three speech models transcribe the same audio, a word-level vote settles where they agree, and SEA-LION picks between the candidates where they don't. Anything still uncertain is flagged for a person. The audio never leaves the server, and every reviewer correction is kept as training data.

The goals, success criteria, data sources and 10-week timeline are in the [PoC plan](docs/poc-plan.md).

## How a recording moves through Beebop

```
upload ─► archive (FLAC) + 16 kHz mono working copy
       ─► find speakers ─► transcribe ×3 ─► align words ─► vote ─► SEA-LION on disputes
       ─► flagged transcript ─► review ─► exports and training data
```

1. **Upload.** A reviewer uploads WAV, FLAC, MP3, M4A or OGG. The API checks the file and stores it in MinIO with server-side encryption.
2. **Prepare.** The worker keeps a FLAC archive of the original and makes a 16 kHz mono working copy for the models and the player.
3. **Find speakers.** pyannote (community-1) finds who speaks when. The uploader can say how many speakers to expect.
4. **Transcribe.** MERaLiON-3-3B-ASR, Polyglot-Lion-1.7B and Whisper large-v3 each transcribe the same pause-based chunks.
5. **Align.** The Qwen3 forced aligner times each word. An MMS aligner is an optional fallback.
6. **Vote and reconcile.** Words are lined up across the three outputs and voted on. Where they disagree, Qwen-SEA-LION-v5-9B chooses one of the candidate readings. It can only pick, never write new words.
7. **Flag.** A phrase is flagged when the models disagreed, SEA-LION was unsure, speech overlaps, word timing was estimated, or the speaker is unknown.
8. **Review.** In the web app a reviewer listens to each flag, picks a reading or types the correct one, and marks the recording reviewed. Each change saves a new version. All model outputs stay on record.
9. **Export.** Transcripts download as TXT, DOCX, SRT or JSON. Reviewed corrections export as a JSONL manifest for fine-tuning.

## The parts

Everything runs from [compose.yaml](compose.yaml). Only `web` is published on the host. The other services sit on internal Docker networks, and the worker has no route out.

| Service | What it does |
| --- | --- |
| `web` | nginx serving the React app, proxying `/api/` to the API and `/auth/` to Keycloak |
| `api` | FastAPI: recordings, audio streaming, review edits, exports, audit log |
| `worker` | RQ worker on the GPU that runs the pipeline above |
| `postgres` | Recordings, transcript segments, edit history, audit events |
| `redis` | Job queue |
| `minio`, `minio-init` | Encrypted audio storage and its bucket setup |
| `keycloak`, `identity-db` | Sign-in with TOTP two-factor and the user roles |

## Repository layout

| Path | Contents |
| --- | --- |
| [backend/beebop/](backend/beebop/) | Python package: `api.py` (HTTP API), `worker.py` and `jobs.py` (queue), `pipeline.py` (orchestration), `ml.py` (model adapters), `consensus.py` (word vote), `reconcile.py` (SEA-LION), `review.py` (edits and speakers), `exports.py`, `audio.py`, `auth.py`, `data.py` (database models) |
| [frontend/](frontend/) | React and Vite app: `Recordings.tsx`, `Review.tsx`, `Auxiliary.tsx` (Evaluation, Training data, Audit log), `demo.ts` (sample data for local work) |
| [deployment/](deployment/) | Dockerfiles, nginx config, Keycloak realm, model mirroring script, preflight and egress checks |
| [evaluation/](evaluation/) | Benchmark tooling: prepare references, run models, score, and report against the PoC criteria |

## Try the interface locally

You don't need the GPU, a database or sign-in to work on the web app. Run it in development without an identity provider configured and it uses built-in sample recordings.

```bash
cd frontend
npm ci
npm run dev        # http://127.0.0.1:5173
```

In this mode the app runs entirely in the browser, and review edits are kept in local storage. Clear the site's storage to start over. Uploads need the real workstation. `npm run build` type-checks and builds the production bundle.

## Deploy on the workstation

The target is Ubuntu 24.04 with Docker, the NVIDIA Container Toolkit, and one GPU (48 GB is the first test size). Models are mirrored at pinned commits while the machine is online. The stack is then built and started with outbound traffic blocked.

Follow [deployment/README.md](deployment/README.md) step by step. Copy [.env.example](.env.example) to `.env` and fill in the secrets first.

## Roles

Users sign in through Keycloak with a TOTP code. Each user has one realm role.

| Role | Can do |
| --- | --- |
| `viewer` | Open recordings, play audio, read transcripts and history, download transcript exports |
| `reviewer` | Everything a viewer can, plus upload, correct transcripts, edit speakers, mark reviewed, export training data |
| `admin` | Everything a reviewer can, plus read the audit log |

Uploads, views, edits, exports and sign-ins are all written to the audit log.

Open **Settings** from the top bar to view your role and manage appearance, sign-in methods, and sessions. The [ST Marine access-management draft](docs/access-management.md) covers two-factor enrollment, recovery, role assignment, and pilot checks.

## Transcription guideline

Reviewers follow [guideline v1.2](evaluation/guidelines.md). In brief: write discourse particles as lah, leh, lor, meh, hor, sia and ah, write Mandarin in Hanzi, and keep fillers. Every correction records the guideline version it was made under.

## Measuring the proof of concept

[evaluation/](evaluation/) benchmarks each model, the pair votes and the full ensemble on held-out NSC and MNSC audio. It then reports against seven acceptance criteria:

| | Criterion |
| --- | --- |
| S1 | The ensemble's cpWER beats the best single model by the target (10%) |
| S2 | Speaker error (DER) holds after the week-4 baseline |
| S3 | No words appear that no model produced |
| S4 | The same file gives the same transcript across three runs |
| S5 | Zero outbound connections during processing |
| S6 | 10 minutes of audio reviewed in 30 minutes (pilot) |
| S7 | 1 hour of audio processed in 1 hour or less |

The week-6 gate: if the ensemble isn't 10% better, drop it. Keep the best single model with the aligner and spend the time on review and fine-tuning instead.

Place the report at `$BEEBOP_DATA_ROOT/evaluation/report.json` and it appears on the app's Evaluation page. You can also open a report file there directly. [evaluation/README.md](evaluation/README.md) covers preparing references and running benchmarks.

## Current gaps

- The repository has no automated test suite yet.
- These designed features have no backend yet, so the interface leaves them out:
  - starting an evaluation run from the app
  - a second TOTP check before exporting training data
  - Hugging Face dataset export
  - a language hint on upload
  - deleting recordings
  - undo
- The Evaluation page's "Published" column shows placeholders until the model-card scores are filled in.
- The Inter typeface isn't bundled, so the system UI font stands in.

In short: three models transcribe, a vote and SEA-LION settle the disputes, and people check only what's left, without the audio leaving the workstation.
