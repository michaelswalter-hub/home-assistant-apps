"""Push-Nachrichten über die Home-Assistant-App und Zusammenfassung morgens/abends."""
from __future__ import annotations

import logging
import os
import re
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import requests

import categories
from classifier import is_auto_important

log = logging.getLogger("mail_sorter")
CORE = "http://supervisor/core/api/"
APP_PATH = "/1a52d194_mail_sorter"
URGENT = 85  # so wichtig, dass immer benachrichtigt wird (z. B. Rauchmelder, Backup-Fehler)


class Notifier:
    def __init__(self, db, options: dict):
        self.db = db
        self.service = (options.get("notify_service") or "").strip().removeprefix("notify.")
        self.token = os.environ.get("SUPERVISOR_TOKEN")
        self.times = [t for t in re.findall(r"\b([01]?\d|2[0-3]):([0-5]\d)\b", options.get("summary_times") or "")]
        self.tz = None
        self.last_error: str | None = None
        if not self.db.get("notify_init"):
            # Beim ersten Start nicht für alte Mails benachrichtigen
            with self.db.tx() as c:
                c.execute("UPDATE mails SET notified=1")
            self.db.set("notify_init", datetime.now().isoformat())

    @property
    def enabled(self) -> bool:
        return bool(self.service and self.token)

    def _timezone(self) -> ZoneInfo:
        if self.tz is None:
            try:
                r = requests.get(CORE + "config", headers={"Authorization": f"Bearer {self.token}"}, timeout=10)
                self.tz = ZoneInfo(r.json().get("time_zone") or "Europe/Berlin")
            except Exception:
                self.tz = ZoneInfo("Europe/Berlin")
        return self.tz

    def send(self, title: str, message: str, tag: str = "mail", mail_id: int | None = None) -> None:
        if not self.enabled:
            raise RuntimeError("Kein Benachrichtigungsdienst eingestellt")
        # Antippen öffnet die Mails-Seite, bei einer einzelnen Mail gleich diese Mail
        ziel = f"{APP_PATH}?mail={int(mail_id)}" if mail_id else APP_PATH
        resp = requests.post(
            CORE + f"services/notify/{self.service}",
            headers={"Authorization": f"Bearer {self.token}"},
            json={"title": title, "message": message, "data": {
                "url": ziel, "clickAction": ziel, "group": "mails", "tag": tag,
                "push": {"thread-id": "mails"}}},
            timeout=15,
        )
        if resp.status_code >= 300:
            self.last_error = f"HTTP {resp.status_code}: {resp.text[:150]}"
            raise RuntimeError(self.last_error)
        self.last_error = None

    # --- Neue Mails -----------------------------------------------------------
    def _reason(self, row: dict) -> str | None:
        if row["seen"] or row["state"] != "inbox":
            return None
        cat = categories.store.get(row["category"] or "") or {}
        sender = self.db.sender(row["from_addr"])
        if sender.get("important") == 1 or (sender.get("important") is None and is_auto_important(sender)):
            return "kontakt"
        if (row["importance"] or 0) >= URGENT:
            return "dringend"
        if cat.get("push", row["category"] in categories.PUSH_DEFAULT) and cat.get("key") not in categories.store.auto_read():
            return row["category"]
        return None

    def new_mails(self) -> int:
        if not self.enabled:
            return 0
        rows = self.db.query("SELECT * FROM mails WHERE notified=0 AND classified_by IS NOT NULL "
                             "AND classified_by NOT IN ('neu','fehler') ORDER BY importance DESC, date DESC")
        if not rows:
            return 0
        hits = [(r, self._reason(r)) for r in rows]
        hits = [(r, why) for r, why in hits if why]
        with self.db.tx() as c:
            c.executemany("UPDATE mails SET notified=1 WHERE id=?", [(r["id"],) for r in rows])
        if not hits:
            return 0
        labels = categories.store.labels()
        try:
            if len(hits) <= 3:
                for r, why in hits:
                    prefix = {"kontakt": "⭐ ", "dringend": "❗ "}.get(why, "")
                    head = f"{prefix}{r['from_name'] or r['from_addr']}"
                    info = r["summary"] or r["subject"]
                    if r["deadline"] and r["category"] in categories.store.fristen():
                        info += f" (bis {date.fromisoformat(r['deadline']).strftime('%d.%m.')})"
                    self.send(head, f"{labels.get(r['category'], '')}: {info}", tag=f"mail-{r['id']}", mail_id=r["id"])
            else:
                lines = [f"• {r['from_name'] or r['from_addr']}: {r['summary'] or r['subject']}" for r, _ in hits[:6]]
                more = f"\n… und {len(hits) - 6} weitere" if len(hits) > 6 else ""
                self.send(f"📬 {len(hits)} neue wichtige Mails", "\n".join(lines) + more, tag="mail-sammel")
        except Exception as err:
            log.warning("Push-Nachricht fehlgeschlagen: %s", err)
        return len(hits)

    # --- Zusammenfassung ----------------------------------------------------
    def due_summary(self) -> str | None:
        """Gibt den fälligen Zeitpunkt (z. B. '07:00') zurück, falls noch nicht gesendet."""
        if not self.enabled or not self.times:
            return None
        now = datetime.now(self._timezone())
        for h, m in self.times:
            slot = now.replace(hour=int(h), minute=int(m), second=0, microsecond=0)
            key = f"summary:{now.date().isoformat()}:{int(h):02d}:{m}"
            if slot <= now < slot + timedelta(minutes=60) and not self.db.get(key):
                return key
        return None

    def summary_text(self) -> tuple[str, str]:
        auswahl = categories.store.auswahl() or ["-"]
        ph = ",".join("?" * len(auswahl))
        unread = self.db.one("SELECT COUNT(*) n FROM mails WHERE state='inbox' AND seen=0")["n"]
        sel = self.db.query(
            f"SELECT * FROM mails WHERE state='inbox' AND seen=0 AND (category IN ({ph}) OR flagged=1) "
            "ORDER BY flagged DESC, importance DESC, date DESC", auswahl)
        fristen = categories.store.fristen() or ["-"]
        today = date.today()
        soon = self.db.query(
            f"SELECT * FROM mails WHERE state='inbox' AND deadline>=? AND deadline<=? "
            f"AND category IN ({','.join('?' * len(fristen))}) ORDER BY deadline",
            (today.isoformat(), (today + timedelta(days=3)).isoformat(), *fristen))
        hour = datetime.now(self._timezone()).hour
        title = ("☀️ Mails am Morgen" if hour < 12 else "🌙 Mails am Abend")
        if not sel and not soon:
            return title, f"Nichts Wichtiges offen 🎉 ({unread} ungelesen insgesamt)"
        lines = [f"{len(sel)} in deiner Auswahl ungelesen, {unread} insgesamt."]
        for r in sel[:4]:
            lines.append(f"• {r['from_name'] or r['from_addr']}: {r['summary'] or r['subject']}")
        if len(sel) > 4:
            lines.append(f"… und {len(sel) - 4} weitere")
        if soon:
            lines.append("Fristen: " + ", ".join(
                f"{date.fromisoformat(r['deadline']).strftime('%d.%m.')} {r['from_name'] or r['from_addr']}"
                for r in soon[:3]))
        return title, "\n".join(lines)

    def send_summary(self, key: str | None = None) -> None:
        title, text = self.summary_text()
        self.send(title, text, tag="mail-zusammenfassung")
        if key:
            self.db.set(key, datetime.now().isoformat())
