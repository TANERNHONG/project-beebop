FROM golang:1.25-bookworm AS build
ENV CGO_ENABLED=0
RUN go install -trimpath github.com/minio/minio@RELEASE.2025-10-15T17-29-55Z
RUN go install -trimpath github.com/minio/mc@RELEASE.2025-08-13T08-35-41Z

FROM debian:bookworm-slim AS store
COPY --from=build /go/bin/minio /usr/local/bin/minio
ENV HOME=/tmp
USER 10001:10001
ENTRYPOINT ["minio"]

FROM debian:bookworm-slim AS client
COPY --from=build /go/bin/mc /usr/local/bin/mc
COPY deployment/minio-policy.json deployment/minio-init.sh /opt/beebop/
ENV HOME=/tmp
USER 10001:10001
ENTRYPOINT ["sh", "/opt/beebop/minio-init.sh"]
