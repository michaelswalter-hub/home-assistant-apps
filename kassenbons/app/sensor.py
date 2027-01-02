"""Zahlen für das Dashboard als Sensor nach Home Assistant melden."""
from __future__ import annotations

import logging
import os
import threading
import time

import requests

log = logging.getLogger("kassenbons")
API = "http://supervisor/core/api/states/"
# Dunkle Stufen der Diagrammpalette (Dashboard ist dunkel)
FARBEN = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef"]
REST = "#5b6470"


class Sensor:
    def __init__(self, app):
        self.app = app
        self.token = os.environ.get("SUPERVISOR_TOKEN")
        self.wake = threading.Event()

    def _json(self, path: str):
        with self.app.test_request_context(path):
            view, args = self.app.url_map.bind("").match(path.split("?")[0])
            return self.app.view_functions[view](**args).get_json()

    def melden(self):
        if not self.token:
            return
        u = self._json("/api/uebersicht?raster=monat&ebene=ober")
        von, bis = u["reihe"][-1]["von"], u["reihe"][-1]["bis"]
        g = self._json(f"/api/warengruppen?von={von}&bis={bis}")
        k = self._json(f"/api/warengruppen?von={von}&bis={bis}&ebene=ober")
        uw = self._json("/api/uebersicht?raster=monat")
        farbe = lambda gruppe: FARBEN[u["top"].index(gruppe)] if gruppe in u["top"] else REST
        farbe_w = lambda gruppe: FARBEN[uw["top"].index(gruppe)] if gruppe in uw["top"] else REST
        bons = self._json("/api/bons?zeitraum=3monate")[:6]
        produkte = self._json("/api/produkte?zeitraum=monat&sort=summe")[:5]
        eingang = self._json("/api/eingang")
        m = u["monat"]
        attrs = {
            "friendly_name": "Einkäufe diesen Monat", "icon": "mdi:cart-outline",
            "unit_of_measurement": "€", "device_class": "monetary", "state_class": "total",
            "vormonat_bis_heute": m["vormonat_bis_heute"], "vormonat": m["vormonat"],
            "einkaeufe": m["einkaeufe"], "einkaeufe_vormonat": m["einkaeufe_vormonat"],
            "schnitt_einkauf": u["schnitt_einkauf"],
            "kategorien": [{"name": x["gruppe"], "summe": x["summe"], "farbe": farbe(x["gruppe"])} for x in k["gruppen"]],
            "gruppen": [{"name": x["gruppe"], "summe": x["summe"], "farbe": farbe_w(x["gruppe"])} for x in g["gruppen"]],
            "verlauf": [{"label": r["label"], "summe": r["summe"], "anzahl": r["anzahl"],
                         "teile": [{"farbe": farbe(k), "summe": v} for k, v in
                                   sorted(r["gruppen"].items(), key=lambda kv: u["top"].index(kv[0]))]
                                  + ([{"farbe": REST, "summe": r["uebrige"]}] if r["uebrige"] else [])}
                        for r in u["reihe"][-6:]],
            "letzte_bons": [{"id": b["id"], "datum": b["datum"], "laden": b["laden"], "summe": b["summe"],
                             "artikel": b["artikel"]} for b in bons],
            "top_produkte": [{"name": p["name"], "summe": p["summe"], "kaeufe": p["kaeufe"]} for p in produkte],
            "eingang": sum(1 for e in eingang if e["status"] != "wartet_mail"),
            "eingang_bereit": sum(1 for e in eingang if e["status"] in ("bereit", "fehler", "zahlung")),
        }
        r = requests.post(API + "sensor.kassenbons_monat", headers={"Authorization": f"Bearer {self.token}"},
                          json={"state": m["summe"], "attributes": attrs}, timeout=10)
        if r.status_code >= 300:
            log.warning("Sensor: HTTP %s %s", r.status_code, r.text[:150])

    def start(self):
        def loop():
            time.sleep(20)
            while True:
                try:
                    self.melden()
                except Exception:
                    log.exception("Sensor konnte nicht gemeldet werden")
                self.wake.wait(1800)  # alle 30 Minuten oder nach neuen Bons
                self.wake.clear()
        threading.Thread(target=loop, daemon=True).start()
