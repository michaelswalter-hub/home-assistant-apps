"""SQLite-Speicher für Mails, gelernte Absender-Profile und Korrekturen."""
from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS mails (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account TEXT NOT NULL,
    folder TEXT NOT NULL,
    uidvalidity INTEGER NOT NULL,
    uid INTEGER NOT NULL,
    message_id TEXT,
    from_addr TEXT,
    from_name TEXT,
    to_addrs TEXT,
    subject TEXT,
    date TEXT,
    snippet TEXT,
    body TEXT,
    attachments TEXT DEFAULT '[]',
    seen INTEGER DEFAULT 0,
    flagged INTEGER DEFAULT 0,
    answered INTEGER DEFAULT 0,
    category TEXT,
    importance INTEGER DEFAULT 50,
    base_importance INTEGER DEFAULT 50,
    deadline TEXT,
    summary TEXT,
    classified_by TEXT,
    paperless_sent INTEGER DEFAULT 0,
    notified INTEGER DEFAULT 0,
    state TEXT DEFAULT 'inbox',
    created_at TEXT,
    UNIQUE(account, folder, uidvalidity, uid)
);
CREATE INDEX IF NOT EXISTS idx_mails_state ON mails(state, date);
CREATE INDEX IF NOT EXISTS idx_mails_from ON mails(from_addr);

CREATE TABLE IF NOT EXISTS senders (
    addr TEXT PRIMARY KEY,
    name TEXT,
    received INTEGER DEFAULT 0,
    opened INTEGER DEFAULT 0,
    replied INTEGER DEFAULT 0,
    ignored INTEGER DEFAULT 0,
    sent_to INTEGER DEFAULT 0,
    user_category TEXT,
    important INTEGER,
    ai_categories TEXT DEFAULT '{}',
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS corrections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_addr TEXT,
    subject TEXT,
    old_category TEXT,
    new_category TEXT,
    created_at TEXT
);

CREATE TABLE IF NOT EXISTS kv (
    key TEXT PRIMARY KEY,
    value TEXT
);
"""


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


class Database:
    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.executescript(SCHEMA)
        self._migrate()
        self._conn.commit()

    def _migrate(self):
        cols = {r[1] for r in self._conn.execute("PRAGMA table_info(senders)")}
        if "starred" not in cols:
            self._conn.execute("ALTER TABLE senders ADD COLUMN starred INTEGER DEFAULT 0")

    @contextmanager
    def tx(self):
        with self._lock:
            try:
                yield self._conn
                self._conn.commit()
            except Exception:
                self._conn.rollback()
                raise

    def query(self, sql: str, params=()) -> list[dict]:
        with self._lock:
            return [dict(r) for r in self._conn.execute(sql, params).fetchall()]

    def one(self, sql: str, params=()) -> dict | None:
        rows = self.query(sql, params)
        return rows[0] if rows else None

    # --- Schlüssel/Wert ---------------------------------------------------
    def get(self, key: str, default=None):
        row = self.one("SELECT value FROM kv WHERE key=?", (key,))
        if not row:
            return default
        try:
            return json.loads(row["value"])
        except Exception:
            return default

    def set(self, key: str, value) -> None:
        with self.tx() as c:
            c.execute(
                "INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (key, json.dumps(value)),
            )

    # --- Absender ---------------------------------------------------------
    def sender(self, addr: str) -> dict:
        row = self.one("SELECT * FROM senders WHERE addr=?", (addr,))
        if row:
            row["ai_categories"] = json.loads(row.get("ai_categories") or "{}")
            return row
        return {
            "addr": addr, "name": None, "received": 0, "opened": 0, "replied": 0,
            "ignored": 0, "sent_to": 0, "starred": 0, "user_category": None, "important": None,
            "ai_categories": {},
        }

    def bump_sender(self, addr: str, name: str | None = None, **inc) -> None:
        if not addr:
            return
        with self.tx() as c:
            c.execute(
                "INSERT INTO senders(addr,name,updated_at) VALUES(?,?,?) ON CONFLICT(addr) DO NOTHING",
                (addr, name, now()),
            )
            if name:
                c.execute("UPDATE senders SET name=COALESCE(name,?) WHERE addr=?", (name, addr))
            for field, amount in inc.items():
                if field in {"received", "opened", "replied", "ignored", "sent_to", "starred"}:
                    c.execute(
                        f"UPDATE senders SET {field}={field}+?, updated_at=? WHERE addr=?",
                        (amount, now(), addr),
                    )

    def set_sender(self, addr: str, **fields) -> None:
        allowed = {"user_category", "important", "sent_to"}
        with self.tx() as c:
            c.execute(
                "INSERT INTO senders(addr,updated_at) VALUES(?,?) ON CONFLICT(addr) DO NOTHING",
                (addr, now()),
            )
            for field, value in fields.items():
                if field in allowed:
                    c.execute(f"UPDATE senders SET {field}=?, updated_at=? WHERE addr=?", (value, now(), addr))

    def add_ai_category(self, addr: str, category: str) -> None:
        if not addr or not category:
            return
        s = self.sender(addr)
        cats = s["ai_categories"]
        cats[category] = cats.get(category, 0) + 1
        with self.tx() as c:
            c.execute(
                "INSERT INTO senders(addr,updated_at) VALUES(?,?) ON CONFLICT(addr) DO NOTHING",
                (addr, now()),
            )
            c.execute("UPDATE senders SET ai_categories=? WHERE addr=?", (json.dumps(cats), addr))
