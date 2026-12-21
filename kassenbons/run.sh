#!/usr/bin/with-contenv bashio
set -euo pipefail

export BON_DATA_DIR="/data/bons"
mkdir -p "${BON_DATA_DIR}"

bashio::log.info "Starte Kassenbons auf Port 8099"
cd /app
exec /opt/venv/bin/python3 -u server.py
