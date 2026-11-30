#!/usr/bin/env bash
set -euo pipefail

docker compose exec -T worker python - <<'PY'
import socket

# Confirm the service still has its private network.
for host, port in (("postgres", 5432), ("redis", 6379), ("minio", 9000)):
    with socket.create_connection((host, port), timeout=3):
        print(f"Reachable local service: {host}:{port}")

try:
    socket.getaddrinfo("huggingface.co", 443)
except socket.gaierror:
    print("External DNS blocked")
else:
    raise SystemExit("External DNS unexpectedly succeeded")

for host in ("1.1.1.1", "2606:4700:4700::1111"):
    try:
        connection = socket.create_connection((host, 443), timeout=3)
    except OSError:
        print(f"External connection blocked: {host}")
    else:
        connection.close()
        raise SystemExit(f"External connection unexpectedly succeeded: {host}")
PY
