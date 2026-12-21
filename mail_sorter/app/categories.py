"""Kategorien – in der App anpassbar (Name, Farbe, Beschreibung für Claude, Auswahl, automatisch gelesen)."""
from __future__ import annotations

import re
import threading

DEFAULTS = [
    {"key": "persoenlich", "label": "Persönlich", "color": "#7c5cff", "importance": 70, "auswahl": True,
     "desc": "von echten Menschen an die Person (Familie, Freunde, Kollegen, Handwerker, Ärzte)"},
    {"key": "rechnung", "label": "Rechnung", "color": "#e5484d", "importance": 70, "auswahl": True,
     "desc": "Rechnungen, Zahlungsaufforderungen, Mahnungen, Gutschriften, Kontoauszüge"},
    {"key": "versand", "label": "Versand", "color": "#f5a524", "importance": 45, "auswahl": False,
     "desc": "Bestell-, Versand- und Zustellbestätigungen, Sendungsverfolgung"},
    {"key": "termin", "label": "Termin & Frist", "color": "#03a9f4", "importance": 70, "auswahl": True,
     "desc": "Termine, Einladungen, Fristen, Behördenpost, Verträge mit Handlungsbedarf"},
    {"key": "konto", "label": "Konto & Sicherheit", "color": "#8d6e63", "importance": 50, "auswahl": True,
     "desc": "Login-Hinweise, Passwort, Sicherheitswarnungen, Konto-Änderungen"},
    {"key": "newsletter", "label": "Newsletter", "color": "#2fa46b", "importance": 20, "auswahl": False,
     "desc": "abonnierte Inhalte, Infobriefe, Vereins-/Schulmitteilungen ohne Handlungsbedarf"},
    {"key": "werbung", "label": "Werbung", "color": "#9aa3ad", "importance": 10, "auswahl": False,
     "desc": "Angebote, Rabatte, Marketing"},
    {"key": "system", "label": "Systemmeldungen", "color": "#14b8a6", "importance": 15, "auswahl": False,
     "desc": "automatische Meldungen von Servern, Geräten und Diensten (Backups, Monitoring, Updates, "
             "Cron-Jobs, NAS, Router, Proxmox, Smart Home, CI, Speicherplatz). Läuft alles normal: "
             "importance 0-20. Meldet sie einen Fehler, Ausfall oder dringenden Handlungsbedarf: importance 70-90."},
    {"key": "sonstiges", "label": "Sonstiges", "color": "#68717d", "importance": 35, "auswahl": False,
     "desc": "alles andere"},
]
FALLBACK = "sonstiges"
NO_DEADLINE = {"newsletter", "werbung", "system"}
PUSH_DEFAULT = {"rechnung", "versand", "termin"}  # Standard: Push-Nachricht bei neuen Mails  # Standard: Fristen hier ignorieren
# Bei diesen Kategorien reicht der Absender – der Inhalt ändert wenig.
SENDER_ONLY = {"newsletter", "werbung", "konto", "versand", "sonstiges"}


def slugify(text: str) -> str:
    text = text.lower().replace("ä", "ae").replace("ö", "oe").replace("ü", "ue").replace("ß", "ss")
    return re.sub(r"[^a-z0-9]+", "_", text).strip("_")[:30] or "kategorie"


class CategoryStore:
    def __init__(self, db, seed_auto_read: list[str] | None = None):
        self.db = db
        self._lock = threading.Lock()
        if self.db.get("categories") is None:
            auto = set(seed_auto_read or [])
            cats = [{**c, "auto_read": c["key"] in auto, "builtin": True} for c in DEFAULTS]
            self.db.set("categories", cats)

    # --- Lesen --------------------------------------------------------------
    def all(self) -> list[dict]:
        cats = self.db.get("categories") or []
        for c in cats:
            c.setdefault("fristen", c["key"] not in NO_DEADLINE)
            c.setdefault("push", c["key"] in PUSH_DEFAULT)
        return cats

    def keys(self) -> list[str]:
        return [c["key"] for c in self.all()]

    def get(self, key: str) -> dict | None:
        return next((c for c in self.all() if c["key"] == key), None)

    def valid(self, key) -> bool:
        return isinstance(key, str) and self.get(key) is not None

    def labels(self) -> dict[str, str]:
        return {c["key"]: c["label"] for c in self.all()}

    def importance(self, key: str) -> int:
        c = self.get(key)
        return int(c.get("importance", 40)) if c else 35

    def fristen(self) -> list[str]:
        """Kategorien, deren Fristen zählen (Werbe-Aktionen „nur bis …“ zählen nicht)."""
        return [c["key"] for c in self.all() if c.get("fristen", c["key"] not in NO_DEADLINE)]

    def auto_read(self) -> list[str]:
        return [c["key"] for c in self.all() if c.get("auto_read")]

    def auswahl(self) -> list[str]:
        return [c["key"] for c in self.all() if c.get("auswahl")]

    def prompt_lines(self) -> str:
        return "\n".join(f"- {c['key']}: {c.get('desc') or c['label']}" for c in self.all())

    # --- Ändern -------------------------------------------------------------
    def save(self, data: dict) -> dict:
        """Neu anlegen (ohne key) oder ändern (mit key)."""
        with self._lock:
            cats = self.all()
            label = str(data.get("label") or "").strip()[:40]
            key = data.get("key")
            if key:
                cat = next((c for c in cats if c["key"] == key), None)
                if not cat:
                    raise KeyError("Kategorie nicht gefunden")
            else:
                if not label:
                    raise ValueError("Bitte einen Namen angeben")
                base = slugify(label)
                key, n = base, 2
                while any(c["key"] == key for c in cats):
                    key, n = f"{base}_{n}", n + 1
                cat = {"key": key, "label": label, "color": "#6366f1", "importance": 40,
                       "auswahl": True, "auto_read": False, "fristen": True, "push": False, "builtin": False, "desc": ""}
                cats.insert(max(0, len(cats) - 1), cat)  # vor „Sonstiges“
            if label:
                cat["label"] = label
            if "color" in data and re.fullmatch(r"#[0-9a-fA-F]{6}", str(data["color"])):
                cat["color"] = data["color"]
            if "desc" in data:
                cat["desc"] = str(data["desc"] or "").strip()[:400]
            if "importance" in data:
                cat["importance"] = max(0, min(100, int(data["importance"])))
            for flag in ("auswahl", "auto_read", "fristen", "push"):
                if flag in data:
                    cat[flag] = bool(data[flag])
            self.db.set("categories", cats)
            return cat

    def delete(self, key: str) -> None:
        if key == FALLBACK:
            raise ValueError("„Sonstiges“ kann nicht gelöscht werden")
        with self._lock:
            cats = [c for c in self.all() if c["key"] != key]
            self.db.set("categories", cats)

    def move(self, key: str, direction: int) -> None:
        with self._lock:
            cats = self.all()
            i = next((n for n, c in enumerate(cats) if c["key"] == key), None)
            j = (i or 0) + direction
            if i is None or not (0 <= j < len(cats)):
                return
            cats[i], cats[j] = cats[j], cats[i]
            self.db.set("categories", cats)


store: CategoryStore | None = None
