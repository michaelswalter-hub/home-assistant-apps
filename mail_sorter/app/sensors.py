"""Dashboard-Sensoren an Home Assistant melden.

Bevorzugt über die Home-Assistant-API (homeassistant_api). Die Sensoren werden
bei jedem Abgleich neu geschrieben, also auch nach einem Neustart von HA
spätestens nach einem Abruf-Intervall wieder da.
"""
from __future__ import annotations

import logging
import os
import re
from datetime import date

import requests

log = logging.getLogger("mail_sorter")
API = "http://supervisor/core/api/states/"


def slug(text: str) -> str:
    text = text.lower().replace("ä", "ae").replace("ö", "oe").replace("ü", "ue").replace("ß", "ss")
    return re.sub(r"[^a-z0-9]+", "_", text).strip("_") or "konto"


class Sensors:
    def __init__(self):
        self.token = os.environ.get("SUPERVISOR_TOKEN")
        self.enabled = bool(self.token)
        self.last_error: str | None = None
        if not self.enabled:
            log.info("Kein Zugriff auf die Home-Assistant-API – keine Sensoren")

    def _send(self, entity: str, state, attributes: dict):
        resp = requests.post(
            API + entity,
            headers={"Authorization": f"Bearer {self.token}"},
            json={"state": "unknown" if state is None else state, "attributes": attributes},
            timeout=10,
        )
        if resp.status_code >= 300:
            raise RuntimeError(f"{entity}: HTTP {resp.status_code} {resp.text[:200]}")

    def publish(self, db, accounts: list[dict]):
        if not self.enabled:
            return
        try:
            self._publish(db, accounts)
            self.last_error = None
        except Exception as err:
            self.last_error = str(err)[:200]
            log.warning("Sensoren konnten nicht gemeldet werden: %s", err)

    def _publish(self, db, accounts: list[dict]):
        import categories
        fristen = set(categories.store.fristen())

        def short(rows, n=8):
            return [
                {"id": r["id"], "von": r["from_name"] or r["from_addr"], "betreff": r["subject"],
                 "kategorie": r["category"], "frist": r["deadline"] if r["category"] in fristen else None, "info": r["summary"] or r["snippet"],
                 "datum": r["date"], "wichtig": bool(r["flagged"])}
                for r in rows[:n]
            ]

        common = {"unit_of_measurement": "Mails", "state_class": "measurement"}
        for acc in accounts:
            n = db.one("SELECT COUNT(*) n FROM mails WHERE state='inbox' AND seen=0 AND account=?", (acc["name"],))["n"]
            self._send(f"sensor.mail_ungelesen_{slug(acc['name'])}", n, {
                **common, "friendly_name": f"Ungelesen {acc['name']}", "icon": "mdi:email-outline"})

        important = db.query(
            """SELECT * FROM mails WHERE state='inbox' AND (flagged=1 OR (seen=0 AND importance>=60))
               ORDER BY flagged DESC, importance DESC, date DESC""")
        self._send("sensor.mail_wichtig", len(important), {
            **common, "friendly_name": "Wichtige Mails", "icon": "mdi:email-alert", "mails": short(important)})

        invoices = db.query(
            "SELECT * FROM mails WHERE state='inbox' AND seen=0 AND category='rechnung' ORDER BY date DESC")
        self._send("sensor.mail_rechnungen", len(invoices), {
            **common, "friendly_name": "Neue Rechnungen", "icon": "mdi:receipt-text", "mails": short(invoices)})

        keys = sorted(fristen) or ["-"]
        deadlines = db.query(
            f"SELECT * FROM mails WHERE state='inbox' AND deadline>=? AND category IN ({','.join('?' * len(keys))}) "
            "ORDER BY deadline ASC", (date.today().isoformat(), *keys))
        self._send("sensor.mail_naechste_frist", deadlines[0]["deadline"] if deadlines else None, {
            "friendly_name": "Nächste Mail-Frist", "icon": "mdi:calendar-alert", "device_class": "date",
            "mails": short(deadlines)})

        per_cat = {r["category"] or "sonstiges": r["n"] for r in db.query(
            "SELECT category, COUNT(*) n FROM mails WHERE state='inbox' AND seen=0 GROUP BY category")}
        newest = db.query("SELECT * FROM mails WHERE state='inbox' AND seen=0 ORDER BY date DESC LIMIT 8")
        import categories
        info = {c["key"]: {"name": c["label"], "farbe": c["color"]} for c in categories.store.all()}
        auswahl = categories.store.auswahl()
        self._send("sensor.mail_ungelesen", sum(per_cat.values()), {
            **common, "friendly_name": "Ungelesene Mails", "icon": "mdi:email-multiple",
            "kategorien": per_cat, "kategorie_info": info, "auswahl": auswahl,
            "auswahl_ungelesen": sum(n for k, n in per_cat.items() if k in auswahl), "mails": short(newest)})
