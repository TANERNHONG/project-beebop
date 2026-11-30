#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "$1" >&2
  exit 1
}

: "${BEEBOP_DATA_ROOT:?Source the deployment .env with exported variables}"
: "${BEEBOP_MODEL_DIR:?Set BEEBOP_MODEL_DIR}"
: "${BEEBOP_TLS_DIR:?Set BEEBOP_TLS_DIR}"
: "${BEEBOP_PUBLIC_ORIGIN:?Set BEEBOP_PUBLIC_ORIGIN}"

if [[ "$BEEBOP_PUBLIC_ORIGIN" =~ ^https://([A-Za-z0-9.-]+)(:[0-9]+)?$ ]]; then
  host="${BASH_REMATCH[1]}"
else
  fail "Use an HTTPS DNS origin with no trailing slash."
fi

for store in keycloak postgres minio redis evaluation; do
  path="$BEEBOP_DATA_ROOT/$store"
  [[ -d "$path" && ! -L "$path" ]] || fail "Create $path on the encrypted volume."
  source_device="$(findmnt -n -o SOURCE -T "$path")"
  source_device="${source_device%%\[*}"
  [[ -b "$source_device" ]] || fail "$path is not backed by a block device."
  lsblk -sn -o TYPE,FSTYPE "$source_device" | awk '
    $1 == "crypt" { crypt=1 }
    $2 == "crypto_LUKS" { luks=1 }
    END { exit !(crypt && luks) }
  ' || fail "$path must be backed by a mounted LUKS device."
done

openssl x509 -in "$BEEBOP_TLS_DIR/fullchain.pem" -noout -checkend 0
openssl x509 -in "$BEEBOP_TLS_DIR/fullchain.pem" -noout -checkhost "$host" |
  grep -qF 'does match certificate' || fail "The TLS certificate must cover $host."
certificate_key="$(openssl x509 -in "$BEEBOP_TLS_DIR/fullchain.pem" -noout -pubkey)"
private_key="$(openssl pkey -in "$BEEBOP_TLS_DIR/privkey.pem" -pubout)"
[[ "$certificate_key" == "$private_key" ]] || fail "The TLS certificate and key differ."

docker compose config --quiet
nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv
python3 deployment/models.py verify --output "$BEEBOP_MODEL_DIR"
