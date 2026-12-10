#!/usr/bin/env bash
# One-time (and update) setup of VoxTranslate on a Debian/Ubuntu server.
#
#   sudo ./deploy/setup-linux.sh                     # https://<your-ip>.sslip.io (no domain needed)
#   sudo ./deploy/setup-linux.sh --domain talk.example.com
#   sudo ./deploy/setup-linux.sh --no-https          # plain http on port 8000, no Caddy
#
# What it does:
#   - copies the app to /opt/voxtranslate, data lives in /var/lib/voxtranslate
#   - runs it as a background service "voxtranslate" (starts on boot, restarts if it crashes)
#   - installs Caddy in front of it, which gets a free https certificate automatically
# Run it again after pulling new code to update; your data is kept.
set -euo pipefail

APP_DIR=/opt/voxtranslate
DATA_DIR=/var/lib/voxtranslate
SERVICE=voxtranslate
APP_USER=voxt
PORT=8000
DOMAIN=""
HTTPS=1

while [ $# -gt 0 ]; do
    case "$1" in
        --domain) DOMAIN="${2:-}"; shift 2 ;;
        --no-https) HTTPS=0; shift ;;
        --port) PORT="${2:-}"; shift 2 ;;
        -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
        *) echo "Unknown option: $1 (see --help)"; exit 1 ;;
    esac
done

if [ "$(id -u)" -ne 0 ]; then echo "Please run with sudo:  sudo $0 $*"; exit 1; fi
if ! command -v apt-get >/dev/null; then echo "This script supports Debian/Ubuntu (apt). See README for other systems."; exit 1; fi
if ! command -v systemctl >/dev/null; then echo "systemd is required."; exit 1; fi

SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"
[ -f "$SRC_DIR/server.py" ] || { echo "Run this from the VoxTranslate folder (server.py not found)."; exit 1; }

say() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }

say "Installing system packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq python3 python3-venv rsync curl ca-certificates >/dev/null

say "Copying the app to $APP_DIR"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin "$APP_USER"
mkdir -p "$APP_DIR" "$DATA_DIR"
rsync -a --delete \
    --exclude '.git' --exclude '.venv' --exclude 'data' --exclude 'certs' \
    --exclude '__pycache__' --exclude '*.pyc' --exclude '*.bat' --exclude '*.ps1' \
    "$SRC_DIR"/ "$APP_DIR"/
# Bring over an existing local database the first time (e.g. copied from your PC into ./data).
if [ -f "$SRC_DIR/data/voxt.db" ] && [ ! -f "$DATA_DIR/voxt.db" ]; then
    echo "Importing existing database from $SRC_DIR/data"
    cp "$SRC_DIR"/data/voxt.db* "$DATA_DIR"/
fi
chown -R "$APP_USER":"$APP_USER" "$DATA_DIR"
chmod 750 "$DATA_DIR"

say "Setting up Python environment"
[ -x "$APP_DIR/.venv/bin/python" ] || python3 -m venv "$APP_DIR/.venv"
"$APP_DIR/.venv/bin/pip" install --disable-pip-version-check -q -r "$APP_DIR/requirements.txt"

LISTEN=127.0.0.1
[ "$HTTPS" -eq 1 ] || LISTEN=0.0.0.0

say "Creating the background service ($SERVICE)"
cat > /etc/systemd/system/$SERVICE.service <<UNIT
[Unit]
Description=VoxTranslate translated calling server
After=network-online.target
Wants=network-online.target

[Service]
User=$APP_USER
Group=$APP_USER
WorkingDirectory=$APP_DIR
Environment=DATA_DIR=$DATA_DIR
Environment=PORT=$PORT
ExecStart=$APP_DIR/.venv/bin/python server.py --host $LISTEN
Restart=always
RestartSec=3
# Hardening: the app can only write to its data folder.
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$DATA_DIR

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now $SERVICE >/dev/null
systemctl restart $SERVICE

# Wait for it to answer.
for _ in $(seq 1 20); do
    curl -fs "http://127.0.0.1:$PORT/healthz" >/dev/null && break
    sleep 0.5
done
if ! curl -fs "http://127.0.0.1:$PORT/healthz" >/dev/null; then
    echo "The service did not start. Recent log:"; journalctl -u $SERVICE -n 30 --no-pager; exit 1
fi
echo "VoxTranslate is running on port $PORT."

PUBLIC_IP="$(curl -fs4 --max-time 5 https://api.ipify.org || curl -fs4 --max-time 5 https://ifconfig.me || true)"

open_firewall() {
    if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then
        for p in "$@"; do ufw allow "$p" >/dev/null; done
        echo "Opened in ufw: $*"
    fi
}

if [ "$HTTPS" -eq 0 ]; then
    open_firewall "$PORT/tcp"
    say "Done (http only)"
    echo "Open:  http://${PUBLIC_IP:-<server-ip>}:$PORT"
    echo "Note: browsers block the mic on plain http, except on localhost. Re-run without --no-https for real use."
    exit 0
fi

if [ -z "$DOMAIN" ]; then
    [ -n "$PUBLIC_IP" ] || { echo "Could not detect the public IP. Use --domain your.domain"; exit 1; }
    DOMAIN="${PUBLIC_IP//./-}.sslip.io"   # free name that points to your IP, e.g. 1-2-3-4.sslip.io
fi

say "Installing Caddy (automatic https)"
if ! command -v caddy >/dev/null; then
    # Distribution package first (Debian 12+, Ubuntu 24.04+); official repository as fallback.
    if ! apt-get install -y -qq caddy >/dev/null 2>&1; then
        apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https gnupg >/dev/null 2>&1 || true
        curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
        curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
        apt-get update -qq && apt-get install -y -qq caddy >/dev/null
    fi
fi
command -v caddy >/dev/null || { echo "Caddy could not be installed. Install it manually (https://caddyserver.com/docs/install) and re-run."; exit 1; }

if [ -f /etc/caddy/Caddyfile ] && ! grep -q "# managed by VoxTranslate" /etc/caddy/Caddyfile; then
    cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.before-voxtranslate.$(date +%s)"
    echo "Saved your previous Caddyfile next to it."
fi
cat > /etc/caddy/Caddyfile <<CADDY
# managed by VoxTranslate (deploy/setup-linux.sh)
$DOMAIN {
    encode gzip
    reverse_proxy 127.0.0.1:$PORT
}
CADDY
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
systemctl enable --now caddy >/dev/null
systemctl reload caddy || systemctl restart caddy
open_firewall 80/tcp 443/tcp

say "Done"
echo "Open:  https://$DOMAIN"
echo
echo "If the page doesn't load within a minute:"
echo "  - open ports 80 and 443 (TCP) in your cloud provider's firewall / security group"
echo "  - check:  sudo systemctl status $SERVICE caddy   and   sudo journalctl -u caddy -n 50"
echo "Update later: git pull, then run this script again (data is kept in $DATA_DIR)."
