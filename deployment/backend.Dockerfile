FROM ubuntu:24.04 AS base

ENV DEBIAN_FRONTEND=noninteractive \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PATH=/opt/beebop/bin:$PATH

RUN apt-get update \
    && apt-get install --yes --no-install-recommends ca-certificates ffmpeg flac sox python3.12-venv \
    && rm -rf /var/lib/apt/lists/* \
    && python3.12 -m venv /opt/beebop \
    && groupadd --gid 10001 beebop \
    && useradd --uid 10001 --gid 10001 --no-create-home beebop

WORKDIR /app
COPY backend/requirements.txt /requirements.txt
RUN pip install --no-cache-dir -r /requirements.txt

FROM base AS api
COPY backend/beebop /app/beebop
USER beebop
CMD ["uvicorn", "beebop.api:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]

FROM base AS worker
RUN apt-get update \
    && apt-get install --yes --no-install-recommends build-essential libsndfile1 python3.12-dev \
    && rm -rf /var/lib/apt/lists/*
COPY backend/requirements-ml.txt backend/requirements-reconciler.txt /
RUN pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cu129 -r /requirements-ml.txt \
    && python3.12 -m venv /opt/beebop-reconciler \
    && /opt/beebop-reconciler/bin/pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cu129 -r /requirements-reconciler.txt
COPY backend/beebop /app/beebop
COPY evaluation /app/evaluation
USER beebop
CMD ["python", "-m", "beebop.worker"]
