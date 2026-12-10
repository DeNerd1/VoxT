#!/usr/bin/env bash
# VoxTranslate: Linux/macOS version of start-server.bat.
# Sets up a private Python environment on first run, then starts the server.
#   ./start-server.sh                 -> http://<this machine>:8000
#   ./start-server.sh --port 9000
# For an always-on server with https, use:  sudo ./deploy/setup-linux.sh
set -euo pipefail
cd "$(dirname "$0")"

PY="$(command -v python3 || true)"
if [ -z "$PY" ]; then
    echo "Python 3.8+ is needed. On Ubuntu/Debian:  sudo apt install python3 python3-venv"
    exit 1
fi

if [ ! -x .venv/bin/python ]; then
    echo "Setting up VoxTranslate for the first time..."
    if ! "$PY" -m venv .venv; then
        echo "Could not create a Python environment. On Ubuntu/Debian:  sudo apt install python3-venv"
        rm -rf .venv
        exit 1
    fi
fi

.venv/bin/python -m pip install --disable-pip-version-check -q -r requirements.txt
exec .venv/bin/python server.py "$@"
