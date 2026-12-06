# Mood Diary: one container serves the web page and the API.
# Works on ARM (Oracle Ampere) and x86 servers.
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    # everything that must survive a redeploy lives in /app/data (mount a volume there)
    DATA_DIR=/app/data \
    HF_HOME=/app/data/hf-cache \
    MODELSCOPE_CACHE=/app/data/modelscope-cache \
    # each browser gets its own private diary, and fair-use limits are on
    MULTI_USER=1

WORKDIR /app

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*

# CPU-only PyTorch (much smaller than the default GPU build)
COPY requirements.txt .
RUN pip install --no-cache-dir torch torchaudio --index-url https://download.pytorch.org/whl/cpu \
 && pip install --no-cache-dir -r requirements.txt

COPY backend ./backend
COPY frontend ./frontend

EXPOSE 8000
# the emotion models download on the first start (a few minutes), so give it time before checking health
HEALTHCHECK --interval=30s --timeout=5s --start-period=300s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health')" || exit 1

CMD ["uvicorn", "backend.app:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]
