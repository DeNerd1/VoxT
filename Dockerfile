# VoxTranslate server. Works on any host that runs containers (Render, Railway, Fly.io, a VPS...).
# Mount a persistent disk/volume at /data so accounts and call history survive restarts.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DATA_DIR=/data \
    PORT=8000

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY server.py .
COPY backend ./backend
COPY public ./public

RUN useradd --create-home voxt && mkdir -p /data && chown voxt /data
USER voxt

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s CMD python -c "import os,urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\",\"8000\")}/healthz')"
CMD ["python", "server.py"]
