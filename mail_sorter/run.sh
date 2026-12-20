#!/usr/bin/with-contenv bashio
set -euo pipefail

export MAIL_DATA_DIR="/data/mail"
mkdir -p "${MAIL_DATA_DIR}"

# MQTT-Zugang vom Mosquitto-Broker (falls vorhanden) für die Dashboard-Sensoren
if bashio::services.available "mqtt"; then
  export MQTT_HOST="$(bashio::services mqtt 'host')"
  export MQTT_PORT="$(bashio::services mqtt 'port')"
  export MQTT_USER="$(bashio::services mqtt 'username')"
  export MQTT_PASSWORD="$(bashio::services mqtt 'password')"
  bashio::log.info "MQTT gefunden: Sensoren werden an Home Assistant gemeldet"
else
  bashio::log.warning "Kein MQTT-Broker gefunden: Sensoren sind abgeschaltet"
fi

bashio::log.info "Starte Mail-Sortierer auf Port 8099"
cd /app
exec /opt/venv/bin/python3 -u server.py
