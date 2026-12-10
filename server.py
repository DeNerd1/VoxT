"""
Start VoxTranslate:  python server.py  [--port 8000] [--host 0.0.0.0]

Hosting: the port can also come from the PORT environment variable, and the database
folder from DATA_DIR (point it at a persistent disk/volume so accounts survive restarts).

HTTPS (needed for the mic on other devices): put cert.pem and key.pem in a
"certs" folder next to this file and the server uses them automatically.
"""
from __future__ import annotations

import argparse
import logging
import os
import socket
import ssl
import sys
from pathlib import Path

if sys.version_info < (3, 8):
    sys.exit("VoxTranslate needs Python 3.8 or newer.")

try:
    from aiohttp import web
except ImportError:
    sys.exit("Missing package 'aiohttp'. Run:  python -m pip install -r requirements.txt")

from backend.app import create_app

ROOT = Path(__file__).resolve().parent


def lan_addresses() -> list[str]:
    addrs = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))  # no packet is sent; just picks the LAN interface
        addrs.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    return sorted(a for a in addrs if not a.startswith("127."))


def main():
    parser = argparse.ArgumentParser(description="VoxTranslate server")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", 8000)))
    args = parser.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    logging.getLogger("aiohttp.access").setLevel(logging.WARNING)

    ssl_ctx = None
    cert, key = ROOT / "certs" / "cert.pem", ROOT / "certs" / "key.pem"
    if cert.exists() and key.exists():
        ssl_ctx = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
        ssl_ctx.load_cert_chain(cert, key)

    scheme = "https" if ssl_ctx else "http"
    print("\n  VoxTranslate is running")
    print(f"  This PC:        {scheme}://localhost:{args.port}")
    for a in lan_addresses():
        print(f"  Other devices:  {scheme}://{a}:{args.port}")
    print("  Stop with Ctrl+C\n")

    data_dir = Path(os.environ.get("DATA_DIR") or ROOT / "data")
    print(f"  Database:       {data_dir / 'voxt.db'}\n")
    web.run_app(create_app(data_dir / "voxt.db"), host=args.host, port=args.port, ssl_context=ssl_ctx, print=None)


if __name__ == "__main__":
    main()
