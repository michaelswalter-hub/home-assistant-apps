"""SQLite: Bons, Positionen, Produkte (mit Warengruppe) und Status."""
from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path

# Oberkategorien und ihre Warengruppen (Reihenfolge = Anzeige)
KATEGORIEN = {
    "Lebensmittel": ["Obst & Gemüse", "Brot & Backwaren", "Milch & Eier", "Käse", "Fleisch & Wurst", "Fisch",
                     "Tiefkühl", "Vorrat & Konserven", "Frühstück & Aufstrich", "Süßes & Snacks", "Getränke",
                     "Alkohol", "Kaffee & Tee"],
    "Drogerie": ["Drogerie & Hygiene"],
    "Gesundheit": ["Apotheke & Gesundheit"],
    "Haushalt": ["Haushalt"],
    "Tanken & Auto": ["Kraftstoff", "Auto & Zubehör"],
    "Mode": ["Kleidung & Schuhe"],
    "Baumarkt & Garten": ["Baumarkt & Garten"],
    "Elektronik": ["Elektronik"],
    "Freizeit": ["Bücher, Spiel & Freizeit"],
    "Gastronomie": ["Restaurant & Café"],
    "Tier": ["Tierbedarf"],
    "Sonstiges": ["Sonstiges"],
}
WARENGRUPPEN = [g for gruppen in KATEGORIEN.values() for g in gruppen]
OBER = {g: k for k, gruppen in KATEGORIEN.items() for g in gruppen}


def ober(gruppe: str | None) -> str:
    return OBER.get(gruppe or "Sonstiges", "Sonstiges")


SCHEMA = """
CREATE TABLE IF NOT EXISTS bons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id TEXT UNIQUE,
    laden TEXT, filiale TEXT, datum TEXT, uhrzeit TEXT,
    summe REAL, positionen_summe REAL, pruefen INTEGER DEFAULT 0,
    pdf_name TEXT, erfasst TEXT
);
CREATE INDEX IF NOT EXISTS idx_bons_datum ON bons(datum);
CREATE TABLE IF NOT EXISTS reisen (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    von TEXT, bis TEXT, name TEXT, name_von_dir INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS positionen (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bon_id INTEGER, name TEXT, produkt TEXT, produkt_key TEXT,
    menge REAL, einheit TEXT, einzelpreis REAL, preis REAL, art TEXT
);
CREATE INDEX IF NOT EXISTS idx_pos_bon ON positionen(bon_id);
CREATE INDEX IF NOT EXISTS idx_pos_key ON positionen(produkt_key);
CREATE TABLE IF NOT EXISTS produkte (
    key TEXT PRIMARY KEY, name TEXT, warengruppe TEXT, von_dir INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS gesehen (
    message_id TEXT PRIMARY KEY, ergebnis TEXT, zeit TEXT
);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
"""


class Store:
    def __init__(self, path: Path):
        self._lock = threading.RLock()
        self._c = sqlite3.connect(str(path), check_same_thread=False)
        self._c.row_factory = sqlite3.Row
        self._c.create_function("ober", 1, ober, deterministic=True)
        self._c.execute("PRAGMA journal_mode=WAL")
        self._c.executescript(SCHEMA)
        cols = {r[1] for r in self._c.execute("PRAGMA table_info(bons)")}
        for col, typ in (("beleg_account", "TEXT"), ("beleg_folder", "TEXT"), ("beleg_uid", "INTEGER"),
                         ("ort", "TEXT"), ("land", "TEXT"), ("lat", "REAL"), ("lon", "REAL"), ("reise_id", "INTEGER")):
            if col not in cols:
                self._c.execute(f"ALTER TABLE bons ADD COLUMN {col} {typ}")
        cols = {r[1] for r in self._c.execute("PRAGMA table_info(produkte)")}
        for col, typ in (("produktgruppe", "TEXT"), ("pg_von_dir", "INTEGER DEFAULT 0")):
            if col not in cols:
                self._c.execute(f"ALTER TABLE produkte ADD COLUMN {col} {typ}")
        self._c.commit()

    @contextmanager
    def tx(self):
        with self._lock:
            try:
                yield self._c
                self._c.commit()
            except Exception:
                self._c.rollback()
                raise

    def q(self, sql, params=()) -> list[dict]:
        with self._lock:
            return [dict(r) for r in self._c.execute(sql, params).fetchall()]

    def one(self, sql, params=()) -> dict | None:
        rows = self.q(sql, params)
        return rows[0] if rows else None

    def get(self, key, default=None):
        r = self.one("SELECT value FROM kv WHERE key=?", (key,))
        return json.loads(r["value"]) if r else default

    def set(self, key, value):
        with self.tx() as c:
            c.execute("INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                      (key, json.dumps(value)))
