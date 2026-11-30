# Project Beebop: speaker-attributed transcription PoC

_Plan v0.1 · 27 Nov 2026 · Owner: Shawn Tan_

## 1. Goal

Show that a fully offline pipeline can take a multi-speaker recording of Singapore-accented speech and produce a speaker-attributed transcript that is:

- more accurate than any single open model,
- consistent from run to run,
- quick for a human to correct, with every correction kept as training data.

### In scope
- Offline diarization, ASR and reconciliation on one GPU workstation
- Web UI: upload, review, correct, export
- Strong authentication on the UI
- Evaluation on open Singapore speech data, then a small pilot on internal or mock recordings

### Out of scope (PoC)
- PDPA and data-governance controls (deferred to production)
- Per-person voice models
- Real-time / streaming transcription
- High availability, multi-site deployment

---

## 2. Success criteria (go / no-go)

| # | Criterion | Target |
|---|---|---|
| S1 | Speaker-attributed WER (cpWER) on the NSC eval set | Ensemble beats best single model by ≥10% relative |
| S2 | Diarization error rate (DER) on the NSC eval set | Baseline set in week 4; no regression after |
| S3 | Reconciler hallucination | 0 output words that appear in no ASR candidate |
| S4 | Consistency | Identical transcript text across 3 runs of the same file |
| S5 | Offline | Zero outbound connections during inference (egress-blocked test) |
| S6 | Review effort | Correcting 10 min of audio takes ≤30 min |
| S7 | Throughput | 1 h recording processed in ≤1 h on the PoC GPU |

S1, S6 and S7 are placeholders. Confirm them after the week-4 baseline.

---

## 3. Architecture

```mermaid
flowchart TD
  A[Upload] --> B[Ingest: hash, archive, 16 kHz mono copy]
  B --> C[Diarization: pyannote community-1]
  B --> D[VAD chunks ≤30 s, cut at pauses]
  D --> E1[ASR: MERaLiON-3-3B-ASR]
  D --> E2[ASR: Polyglot-Lion-1.7B]
  D --> E3[ASR: Whisper large-v3]
  E1 --> F[Forced alignment: Qwen3-ForcedAligner]
  E2 --> F
  E3 --> F
  F --> G[Time-aligned word voting]
  C --> H[Assign words to speakers]
  G --> H
  H --> I[SEA-LION: pick a candidate or flag]
  I --> J[Review UI]
  J --> K[(Versioned corrections → training manifest)]
```

### Design rules
1. **Chunk by silence, not by speaker.** ASR sees full context. Speaker labels are applied afterwards, word by word.
2. **One aligner for every ASR output**, so all hypotheses sit on the same time axis and can be voted on.
3. **The SLM never writes free text.** It returns a candidate index or `UNSURE`. Code rejects anything else.
4. **Pin everything.** Model commit hashes, greedy decoding / temperature 0, fixed seeds and batch sizes.
5. **Nothing leaves the box.** Models load from a local mirror with `HF_HUB_OFFLINE=1`; network egress blocked.

---

## 4. Tech stack

| Layer | Choice | Notes |
|---|---|---|
| OS / runtime | Ubuntu 24.04, NVIDIA driver + CUDA 12.x, Docker + NVIDIA Container Toolkit | One container per service; egress blocked |
| Language | Python 3.12 | pyannote.audio 4.x needs Python ≥3.10 |
| Diarization | `pyannote/speaker-diarization-community-1` | CC-BY-4.0, gated on HF. Runs offline from a local copy. Its `exclusive_speaker_diarization` output simplifies word→speaker mapping |
| ASR 1 (primary) | `MERaLiON/MERaLiON-3-3B-ASR` (A*STAR) | Singapore English plus code-switching with Mandarin, Malay, Tamil, Vietnamese, Cantonese, Hokkien. Open model has **no timestamps** → needs the aligner. Uses `trust_remote_code` |
| ASR 2 | `knoveleng/polyglot-lion-1.7b` | MIT. Qwen3-ASR fine-tuned on Singapore data. Avg error 14.85 vs 14.32 for MERaLiON-2-10B-ASR, at ~6× smaller |
| ASR 3 (baseline) | `openai/whisper-large-v3` | Generic reference point |
| Forced alignment | `Qwen/Qwen3-ForcedAligner-0.6B` via `qwen-asr` | Apache-2.0. Word timestamps, 11 languages, ≤5 min audio per call. Fallback: MMS-based `ctc-forced-aligner` |
| Voting | Time-aligned ROVER (custom, or NIST SCTK `rover`) | Produces consensus + per-word agreement score |
| Reconciler | SEA-LION v5 9B instruct (Qwen3.5-9B base, released Nov 2026) | Confirm repo ID and licence on huggingface.co/aisingapore. Serve with vLLM, JSON-constrained output |
| Backend API | FastAPI + Uvicorn | |
| Job queue | Redis + RQ, single GPU worker | Loads models one at a time to fit one GPU |
| Database | PostgreSQL 16 | Recordings, segments, words, candidates, edits, audit |
| Audio storage | MinIO (S3-compatible), server-side encryption, on the PoC box | "Local" = on-prem, never cloud |
| Auth | Keycloak (OIDC) + MFA (TOTP or WebAuthn) | Roles: admin, reviewer, viewer |
| Frontend | React + TypeScript + wavesurfer.js (regions plugin) | Waveform, speaker lanes, click-to-play, inline edit |
| Audio tools | ffmpeg, flac, sox | |
| Evaluation | `jiwer` (WER/CER), `pyannote.metrics` (DER), `meeteval` (cpWER) | DER with 0.25 s collar, overlap included |
| Data prep | `lhotse` NSC recipe (needs its forked `textgrids` package) | NSC transcripts are Praat TextGrids |

---

## 5. Requirements

### Functional

| ID | Requirement |
|---|---|
| F1 | Upload WAV, FLAC, MP3, M4A, OGG; reject other formats |
| F2 | Auto-run diarization + transcription; show job progress |
| F3 | Transcript view with speaker lanes and word timing; click a word to play from there |
| F4 | Highlight disputed spans (ASR models disagreed) and overlapped speech |
| F5 | Edit text; rename, merge, split speakers; adjust segment boundaries |
| F6 | Version every edit: ASR candidates, reconciled text, corrected text, editor, time, guideline version |
| F7 | Export TXT, DOCX, SRT, JSON |
| F8 | Export corrected segments as a training manifest (JSONL: audio path, start, end, text, speaker) |
| F9 | Audit log of logins, views, edits, exports |

### Non-functional

| ID | Requirement |
|---|---|
| N1 | All inference offline. No external APIs (MERaLiON's hosted API is excluded) |
| N2 | SSO + MFA for every user; role-based access |
| N3 | Encryption at rest for audio and database |
| N4 | Archive the original file + SHA-256. Use FLAC only if the source is PCM/WAV; keep lossy sources in their original container |
| N5 | Same input + same model versions → same transcript |
| N6 | Runs on one GPU workstation (§7) |

---

## 6. Pipeline detail

1. **Ingest.** SHA-256 the upload. Archive the original (FLAC if WAV/PCM; otherwise as-is, because re-encoding lossy audio to FLAC only makes it bigger). Make a 16 kHz mono working copy.
2. **Diarize.** pyannote community-1 on the working copy. Store regular and exclusive diarization.
3. **Chunk.** VAD-based chunks ≤30 s, cut at pauses, 0.5 s padding. MERaLiON works in 30 s windows internally anyway.
4. **Transcribe.** Run each ASR model over the chunks. Store every hypothesis.
5. **Align.** Qwen3-ForcedAligner adds word timestamps to each hypothesis.
6. **Vote.** Time-aligned word voting → consensus text + per-word agreement.
7. **Assign speakers.** Each word goes to the speaker with the largest time overlap in the exclusive diarization. Words in overlapped speech are flagged.
8. **Reconcile.** Disputed spans only. SEA-LION gets the candidates plus surrounding context and returns `{"choice": <index>}` or `{"choice": "UNSURE"}`. Code validates the reply; if invalid, keep the vote result and flag it.
9. **Review.** Flags show in the UI. Each correction creates a new version; nothing is overwritten.

---

## 7. Hardware (PoC)

| Item | Recommendation |
|---|---|
| GPU | 1× 48 GB (e.g. L40S, RTX 6000 Ada). This is an estimate. MERaLiON's model card says self-hosting is practical on a single 80 GB GPU, so test memory in week 1. A 24 GB card can work if models load one at a time and SEA-LION runs 4-bit |
| CPU / RAM | 16+ cores, 128 GB RAM |
| Storage | 4 TB NVMe (datasets, model mirror, recordings) |
| Network | Internet only during setup; egress blocked afterwards |

Fine-tuning reference: Polyglot-Lion was trained on 783 h of audio in 48 h on one RTX PRO 6000, for about US$81. A LoRA run on your corrections is feasible on similar hardware.

---

## 8. Pilot data (open Singapore speech)

| Dataset | What it is | Use in PoC | Access |
|---|---|---|---|
| **IMDA National Speech Corpus (NSC)** | ~10,600 h of Singapore English in 6 parts | Main eval source | Request through IMDA's NSC page (delivered by Dropbox). Singapore Open Data Licence. Contact: nsc@imda.gov.sg |
| NSC Part 3 (~900 h) | Conversations on daily life and gameplay; ~500 speaker pairs | Diarization + ASR eval. **Separate Room** sessions have one track per speaker → sum them to get 2-speaker mixes with exact speaker labels. **Same Room** sessions add a boundary mic → realistic room audio | Part of NSC |
| NSC Part 4 (~900 h) | Code-switching: Singlish ↔ Mandarin / Malay / Tamil | Code-switching stress test | Part of NSC |
| NSC Part 5 (~1,500 h) | Debate, finance, positive- and negative-emotion conversations | Heated / emotional speech | Part of NSC |
| NSC Part 6 (~1,300 h) | Simulated phone calls: hotel/restaurant, bank/insurance, HDB/MOE/MSF | Phone-quality, service-call style | Part of NSC |
| **MNSC** (MERaLiON) | Standardised NSC splits with a human-verified test set; short utterance clips | Quick ASR benchmark, comparable with published results | HF: `MERaLiON/Multitask-National-Speech-Corpus-v1` (check card for terms) |
| `mesolitica/IMDA-STT` | Community HF copy of NSC Part 3, one MP3 per utterance | ASR smoke test while the IMDA request is pending | Hugging Face (verify licence chain) |
| AMI Meeting Corpus (optional) | Multi-speaker meetings, non-Singapore | Sanity-check diarization with 3–5 speakers | Public download |

### Proposed eval set (~20 h)

| Slice | Source | Size |
|---|---|---|
| Clean 2-speaker | Part 3 Separate Room, tracks summed | 40 conversations |
| Room audio | Part 3 Same Room, boundary mic | 20 conversations |
| Code-switching | Part 4 | 20 conversations |
| Phone calls | Part 6 | 20 calls |
| Multi-speaker (synthetic) | 3–4 NSC speakers mixed with controlled overlap | 20 mixes |
| Utterance ASR | MNSC test splits | All |

**Gap:** open Singapore conversational data is almost all 2-speaker. Real meetings have more. Close it with synthetic mixes now and a few mock internal meetings in the pilot.

NSC is large. Download only the parts and sessions you need.

---

## 9. Downloads checklist

### System
- [ ] NVIDIA driver, CUDA 12.x, cuDNN
- [ ] Docker + NVIDIA Container Toolkit
- [ ] `ffmpeg`, `flac`, `sox`, `git-lfs`
- [ ] Python 3.12 (`uv` recommended)
- [ ] Node 22 LTS (frontend)

### Python packages
```bash
uv pip install torch torchaudio transformers accelerate \
  "pyannote.audio>=4" pyannote.metrics qwen-asr vllm \
  jiwer meeteval lhotse soundfile librosa \
  fastapi uvicorn sqlalchemy "psycopg[binary]" redis rq minio
```

### Models (mirror once, then run offline)
```bash
# pyannote is gated: accept the terms on its HF page first, then use a token
export HF_TOKEN=<your token>

huggingface-cli download pyannote/speaker-diarization-community-1 --local-dir models/pyannote-community-1
huggingface-cli download MERaLiON/MERaLiON-3-3B-ASR            --local-dir models/meralion-3-3b-asr
huggingface-cli download knoveleng/polyglot-lion-1.7b          --local-dir models/polyglot-lion-1.7b
huggingface-cli download Qwen/Qwen3-ForcedAligner-0.6B         --local-dir models/qwen3-forced-aligner-0.6b
huggingface-cli download openai/whisper-large-v3               --local-dir models/whisper-large-v3
huggingface-cli download aisingapore/<SEA-LION-v5-9B-instruct> --local-dir models/sealion-v5-9b   # confirm exact repo ID

# at runtime
export HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1
```
Record every model's commit hash and file hashes in `models/MANIFEST.txt`.

### Containers
- [ ] `postgres:16`, `redis:7`, `minio/minio`, `quay.io/keycloak/keycloak`
- [ ] `vllm/vllm-openai` (serves SEA-LION)

### Frontend packages
- [ ] `react`, `typescript`, `wavesurfer.js`

### Data
- [ ] NSC request submitted to IMDA in week 0 (lead time unknown)
- [ ] MNSC test splits
- [ ] `mesolitica/IMDA-STT` subset for smoke tests

### Security pre-checks
- [ ] Review MERaLiON's `trust_remote_code` files; pin the reviewed commit
- [ ] Hash all model files; keep hashes with the manifest
- [ ] Read the MERaLiON-3 Public Licence and each SEA-LION model card licence before any production use

---

## 10. Plan and timeline (10 weeks)

| Week | Phase | Deliverable |
|---|---|---|
| 0 | Setup | Hardware ready; NSC requested; model mirror + hashes; egress blocked |
| 1–2 | Data | Eval set (§8); normalisation rules (§11); scoring scripts |
| 2–4 | Baseline | DER for pyannote; WER and cpWER for each ASR model alone; memory + speed per model |
| 4–6 | Ensemble | Aligner + voting + SEA-LION reconciler; ablation: each model alone vs pairs vs all three |
| 4–8 | UI (in parallel) | Upload, review, edit, version history, export, Keycloak MFA |
| 8–9 | Pilot | 5–10 internal or mock recordings through the full flow; review time measured |
| 9–10 | Report | Results vs §2; go/no-go; optional LoRA fine-tune on corrections |

**Week-6 gate:** if the ensemble doesn't beat the best single model by the S1 margin, drop to the best single model + aligner and put the time into the UI and fine-tuning.

---

## 11. Transcription and normalisation rules

Agree these before anyone corrects anything:
- Spell discourse particles one way: lah, leh, lor, meh, hor, sia, ah
- Code-switched words: pick one script (e.g. Hanzi or Hanyu Pinyin for Mandarin) and keep to it
- Fillers and false starts: keep or drop, consistently
- Follow NSC transcription conventions where possible, so corrections line up with public training data
- For WER scoring: lowercase, strip punctuation, normalise particle spellings, remove annotation tags

---

## 12. Data model (core tables)

| Table | Key fields |
|---|---|
| `recordings` | id, sha256, original_uri, working_uri, duration, uploaded_by, created_at |
| `segments` | id, recording_id, start, end, speaker_label, speaker_name (nullable) |
| `words` | id, segment_id, start, end, text, agreement, flagged |
| `candidates` | id, segment_id, model_id, model_commit, text |
| `edits` | id, segment_id, version, before, after, editor, guideline_version, created_at |
| `audit_log` | id, user, action, object, timestamp |

---

## 13. Risks

| Risk | Mitigation |
|---|---|
| Qwen3-ForcedAligner supports 11 languages; Malay/Tamil code-switching may align poorly | Test on NSC Part 4 in week 2; fall back to MMS-based `ctc-forced-aligner` per segment |
| Open data is mostly 2-speaker | Synthetic mixes + mock internal meetings |
| Overlapping speech | Exclusive diarization picks one speaker; overlaps flagged for review |
| Ensemble too slow on one GPU | Week-6 gate; drop the weakest model |
| SLM rewrites text | Choice-only output, validated in code; S3 test |
| `trust_remote_code` runs repo code | Code review, pinned commit, run in a container with no network |
| Licence terms differ per model | Licence review before production |

---

## 14. After the PoC (not now)

- PDPA / governance, retention, consent to reuse recordings as training data
- Speaker identification by name (enrolment voiceprints), handled as biometric data
- Periodic LoRA fine-tuning on corrections, promoted only if gold-set WER improves

---

## Sources

- pyannote community-1: https://huggingface.co/pyannote/speaker-diarization-community-1
- pyannote.audio 4.0 release note: https://www.pyannote.ai/changelog/community-1-now-available
- MERaLiON-3-3B-ASR: https://huggingface.co/MERaLiON/MERaLiON-3-3B-ASR
- MERaLiON-AudioLLM paper (NSC part breakdown): https://arxiv.org/abs/2412.09818
- Polyglot-Lion paper: https://arxiv.org/abs/2603.16184 · code: https://github.com/knoveleng/polyglot-lion
- Qwen3-ASR / ForcedAligner: https://github.com/QwenLM/Qwen3-ASR · https://arxiv.org/abs/2601.21337
- SEA-LION: https://github.com/aisingapore/sealion · https://huggingface.co/aisingapore
- IMDA National Speech Corpus: https://www.imda.gov.sg/about-imda/emerging-technologies-and-research/artificial-intelligence/national-speech-corpus
- MNSC dataset: https://huggingface.co/datasets/MERaLiON/Multitask-National-Speech-Corpus-v1 · paper: https://arxiv.org/abs/2501.01034
- lhotse NSC recipe: https://lhotse.readthedocs.io/en/v1.27.0/_modules/lhotse/recipes/nsc.html
- Singlish TTS paper (mesolitica/IMDA-STT, NSC Part 3 stats): https://arxiv.org/pdf/2607.23027
- Diarization benchmark (DER method): https://arxiv.org/abs/2509.26177
