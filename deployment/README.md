# Deploy Beebop on the GPU workstation

Use Ubuntu 24.04, Docker Engine 28 or newer, Docker Compose 2.30 or newer, and NVIDIA Container Toolkit with a CUDA 12.9-compatible driver. Configure the NVIDIA Docker runtime before building the worker. The application uses one GPU and one queue worker. A 48 GB card is the initial test target for the model set. Measure peak memory and processing speed on the pilot hardware. [vLLM GPU requirements](https://docs.vllm.ai/en/v0.17.1/getting_started/installation/gpu/)

## 1. Prepare storage and identity

Mount a LUKS-backed filesystem at `/srv/beebop` or another location you control. Create the service directories after mounting it.

```bash
sudo install -d -m 0755 /srv/beebop/{postgres,keycloak,redis,evaluation}
sudo install -d -m 0700 -o 10001 -g 10001 /srv/beebop/minio
sudo install -d -m 0755 /srv/beebop/tls
sudo install -d -m 0755 -o "$(id -u)" -g "$(id -g)" /srv/beebop/mirror-setup
```

Install `fullchain.pem` and `privkey.pem` in the TLS directory. Use a certificate covering the HTTPS host and trusted by the reviewers' browsers. With the example origin, map `beebop.test` to `127.0.0.1` in the local hosts file. Set a LAN address and matching internal DNS entry to admit reviewers on the pilot network. Restrict ingress to that network.

Create a private `.env` from `.env.example`. Set all secrets to distinct values. `openssl rand -hex 32` produces URL-safe database, Redis, and MinIO passwords. Set `MINIO_KMS_SECRET_KEY` to `beebop:` followed by the output of `openssl rand -base64 32`. Store a protected copy of the MinIO key with the deployment credentials. The same key is required when restoring encrypted audio.

## 2. Mirror and review models

The setup machine needs network access and enough space for both the Hub cache and the copied snapshots. Accept the pyannote gated model terms through your Hugging Face account. Review the model licences for the intended pilot and use a read token when resolving or mirroring gated repositories.

```bash
python3.12 -m venv .venv-mirror
.venv-mirror/bin/pip install 'huggingface_hub==2.5.0'
.venv-mirror/bin/python deployment/models.py lock \
  --lock /srv/beebop/mirror-setup/models.lock.json --include-mms
```

The lock command prints the commit-specific location of each model. Review MERaLiON's code and its pinned runtime package before proceeding. The `--include-mms` flag adds the optional forced-alignment fallback. SEA-LION resolves to `aisingapore/Qwen-SEA-LION-v5-9B`.

```bash
.venv-mirror/bin/python deployment/models.py mirror \
  --lock /srv/beebop/mirror-setup/models.lock.json \
  --output /srv/beebop/models
python3 deployment/models.py verify --output /srv/beebop/models
```

Keep the lock and `MANIFEST.txt` alongside the pilot results. The manifest records the commit and SHA-256 of every file. The worker mounts the mirror read-only. Build future model sets into a new directory so each evaluation run can refer to a fixed snapshot.

## 3. Build online and start offline

The images fetch dependencies during the build step. The MinIO image is built from the pinned community source release. PostgreSQL, Keycloak, Redis, and MinIO data use the LUKS mount. MinIO also encrypts the audio objects with SSE-S3 and gives the API and worker bucket-scoped credentials.

```bash
set -a
source .env
set +a
bash deployment/preflight.sh
docker compose pull postgres identity-db redis keycloak
docker compose build api worker web minio minio-init
```

Disconnect the workstation from the internet or block outbound traffic at the host or network boundary. Leave local client access available if the pilot uses the LAN. Start from the locally built images.

```bash
docker compose up -d --no-build --pull never
docker compose ps
docker compose logs -f api worker keycloak
```

Open the Keycloak admin console at the configured HTTPS origin under `/auth/admin/`. Use the bootstrap account to create users in the **Beebop** realm and assign each user one of the realm roles `admin`, `reviewer`, or `viewer`. Application users enroll a TOTP authenticator when signing in. Use a named administrative account with TOTP to administer Keycloak after bootstrap. Existing realms retain their settings when containers restart. Apply later realm changes through Keycloak administration.

Sign in to Beebop at the configured HTTPS origin. The app uses OIDC Authorization Code with PKCE. Keycloak requires assurance level 2 and the API checks that claim on signed access tokens. The Keycloak event log stores authentication events.

## 4. Validate the pilot setup

Run the worker's egress probe after startup. It exercises private service DNS and TCP, followed by blocked public DNS, IPv4, and IPv6 paths.

```bash
bash deployment/check-egress.sh
```

For the S5 acceptance run, capture the workstation's external-interface traffic while a recording completes with outbound traffic blocked. Keep the packet capture and firewall counters with the evaluation evidence. Repeat the same file three times with the same model manifest for S4. Check that the same account can review the transcript, then exercise exports and the audit log with pilot users. Use test accounts for each of the three roles and verify that a viewer's edit and export requests are denied.

Place the generated evaluation report at `$BEEBOP_DATA_ROOT/evaluation/report.json` with read permission for UID 10001. The API reads this file through a read-only mount.

Stop the application worker before running a benchmark in a one-off GPU container. Give the read-only evaluation inputs and writable result directory suitable permissions for UID/GID 10001.

```bash
docker compose stop worker
docker compose run --rm --no-deps worker python -m evaluation --help
docker compose start worker
```

The workstation is needed to verify CUDA memory, the protected login flow, MinIO encryption, egress isolation, and processing with the model snapshots. Dataset access and benchmark results are handled separately from deployment.
