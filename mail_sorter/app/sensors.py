"""Dashboard-Sensoren per MQTT-Discovery an Home Assistant melden."""
from __future__ import annotations

import json
import logging
import os
import re
from datetime import date

log = logging.getLogger("mail_sorter")

try:
    import paho.mqtt.client as mqtt
except Exception:  # pragma: no cover
    mqtt = None

DEVICE = {
    "identifiers": ["mail_sorter"],
    "name": "Mail-Sortierer",
    "manufacturer": "home-assistant-apps",
    "model": "Mail-Sortierer",
}


def slug(text: str) -> str:
    text = text.lower().replace("ä", "ae").replace("ö", "oe").replace("ü", "ue").replace("ß", "ss")
    return re.sub(r"[^a-z0-9]+", "_", text).strip("_") or "konto"


class Sensors:
    def __init__(self):
        self.client = None
        self._announced: set[str] = set()
        host = os.environ.get("MQTT_HOST")
        if not host or mqtt is None:
            log.info("MQTT nicht verfügbar – keine Sensoren")
            return
        try:
            client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="mail_sorter")
            if os.environ.get("MQTT_USER"):
                client.username_pw_set(os.environ["MQTT_USER"], os.environ.get("MQTT_PASSWORD"))
            client.will_set("mail_sorter/status", "offline", retain=True)
            client.connect(host, int(os.environ.get("MQTT_PORT") or 1883), 60)
            client.loop_start()
            client.publish("mail_sorter/status", "online", retain=True)
            self.client = client
        except Exception as err:
            log.warning("MQTT-Verbindung fehlgeschlagen: %s", err)

    def _announce(self, key: str, name: str, icon: str, unit: str | None = None, device_class: str | None = None):
        if key in self._announced or not self.client:
            return
        config = {
            "name": name,
            "unique_id": f"mail_sorter_{key}",
            "object_id": f"mail_{key}",
            "state_topic": f"mail_sorter/{key}/state",
            "json_attributes_topic": f"mail_sorter/{key}/attributes",
            "availability_topic": "mail_sorter/status",
            "icon": icon,
            "device": DEVICE,
        }
        if unit:
            config["unit_of_measurement"] = unit
            config["state_class"] = "measurement"
        if device_class:
            config["device_class"] = device_class
        self.client.publish(f"homeassistant/sensor/mail_sorter/{key}/config", json.dumps(config), retain=True)
        self._announced.add(key)

    def _send(self, key: str, state, attributes: dict):
        self.client.publish(f"mail_sorter/{key}/state", "None" if state is None else str(state), retain=True)
        self.client.publish(f"mail_sorter/{key}/attributes", json.dumps(attributes, ensure_ascii=False), retain=True)

    def publish(self, db, accounts: list[dict]):
        if not self.client:
            return

        def short(rows):
            return [
                {"von": r["from_name"] or r["from_addr"], "betreff": r["subject"],
                 "kategorie": r["category"], "frist": r["deadline"], "info": r["summary"]}
                for r in rows[:5]
            ]

        for acc in accounts:
            key = f"ungelesen_{slug(acc['name'])}"
            self._announce(key, f"Ungelesen {acc['name']}", "mdi:email-outline", "Mails")
            n = db.one("SELECT COUNT(*) n FROM mails WHERE state='inbox' AND seen=0 AND account=?", (acc["name"],))["n"]
            self._send(key, n, {"konto": acc["name"]})

        important = db.query(
            "SELECT * FROM mails WHERE state='inbox' AND seen=0 AND importance>=60 ORDER BY importance DESC, date DESC"
        )
        self._announce("wichtig", "Wichtige ungelesene Mails", "mdi:email-alert", "Mails")
        self._send("wichtig", len(important), {"mails": short(important)})

        invoices = db.query(
            "SELECT * FROM mails WHERE state='inbox' AND seen=0 AND category='rechnung' ORDER BY date DESC"
        )
        self._announce("rechnungen", "Neue Rechnungen", "mdi:receipt-text", "Mails")
        self._send("rechnungen", len(invoices), {"mails": short(invoices)})

        deadlines = db.query(
            "SELECT * FROM mails WHERE state='inbox' AND deadline>=? ORDER BY deadline ASC",
            (date.today().isoformat(),),
        )
        self._announce("naechste_frist", "Nächste Mail-Frist", "mdi:calendar-alert", device_class="date")
        self._send("naechste_frist", deadlines[0]["deadline"] if deadlines else None, {"mails": short(deadlines)})

        per_cat = {r["category"]: r["n"] for r in db.query(
            "SELECT category, COUNT(*) n FROM mails WHERE state='inbox' AND seen=0 GROUP BY category")}
        self._announce("kategorien", "Ungelesen nach Kategorie", "mdi:shape", "Mails")
        self._send("kategorien", sum(per_cat.values()), per_cat)
