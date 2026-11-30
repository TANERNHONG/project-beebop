#!/bin/sh
set -eu

export MC_HOST_beebop="http://${MINIO_ROOT_USER}:${MINIO_ROOT_PASSWORD}@minio:9000"
attempts=0
until mc ready beebop >/dev/null 2>&1; do
  attempts=$((attempts + 1))
  if [ "$attempts" -eq 60 ]; then
    echo "MinIO did not become ready." >&2
    exit 1
  fi
  sleep 2
done

mc mb --ignore-existing beebop/beebop-audio
mc encrypt set sse-s3 beebop/beebop-audio
mc admin policy create beebop beebop-audio /opt/beebop/minio-policy.json
mc admin user add beebop "$S3_ACCESS_KEY" "$S3_SECRET_KEY"
mc admin policy attach beebop beebop-audio --user "$S3_ACCESS_KEY"
