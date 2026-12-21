#!/usr/bin/with-contenv bashio
set -euo pipefail

export MAIL_DATA_DIR="/data/mail"
mkdir -p "${MAIL_DATA_DIR}"

bashio::log.info "Starte Mail-Sortierer auf Port 8099"
cd /app
exec /opt/venv/bin/python3 -u server.py
