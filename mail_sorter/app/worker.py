"""Hintergrund-Abgleich der Postfächer und alle Aktionen mit Lerneffekt."""
from __future__ import annotations

import json
import logging
import re
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

import categories
from classifier import Claude, adjust_importance, rule_category
from database import Database, now
from mailbox import Mailbox, pdf_attachments
from notifier import Notifier
from sensors import Sensors

log = logging.getLogger("mail_sorter")
INBOX = "INBOX"
AI_BATCH = 8


def load_options(path: Path = Path("/data/options.json")) -> dict:
    try:
        return json.loads(path.read_text())
    except Exception:
        return {}


class Worker:
    def __init__(self, db: Database, options: dict):
        self.db = db
        self.options = options
        self.accounts = [a for a in options.get("accounts", []) if a.get("email") and a.get("password")]
        self.claude = Claude(options.get("anthropic_api_key", ""), options.get("claude_model", "claude-haiku-5-5"), db)
        self.sensors = Sensors()
        self.notifier = Notifier(db, options)
        self.wake = threading.Event()
        self.status: dict[str, dict] = {a["name"]: {"state": "wartet"} for a in self.accounts}
        if not db.get("installed_at"):
            db.set("installed_at", now())

    def account(self, name: str) -> dict:
        for acc in self.accounts:
            if acc["name"] == name:
                return acc
        raise KeyError(name)

    # --- Schleife ----------------------------------------------------------
    def start(self):
        threading.Thread(target=self._loop, name="sync", daemon=True).start()

    def _loop(self):
        first = True
        while True:
            for acc in self.accounts:
                self.status[acc["name"]] = {"state": "läuft", "since": now()}
                try:
                    stats = self.sync_account(acc)
                    self.status[acc["name"]] = {"state": "ok", "at": now(), **stats}
                except Exception as err:
                    log.exception("Abgleich %s fehlgeschlagen", acc["name"])
                    self.status[acc["name"]] = {"state": "fehler", "at": now(), "error": str(err)[:300]}
            if self.claude.enabled:
                try:  # Mails, die noch nicht (oder neu) sortiert werden müssen
                    self.reclassify_pending(limit=None if first else 300)
                except Exception:
                    log.exception("Nachsortieren fehlgeschlagen")
                first = False
            self.sensors.publish(self.db, self.accounts)
            try:
                self.notifier.new_mails()
                key = self.notifier.due_summary()
                if key:
                    self.notifier.send_summary(key)
            except Exception:
                log.exception("Benachrichtigung fehlgeschlagen")
            self.wake.wait(int(self.options.get("poll_minutes", 5)) * 60)
            self.wake.clear()

    # --- Abgleich eines Kontos --------------------------------------------
    def sync_account(self, acc: dict) -> dict:
        name = acc["name"]
        days = int(self.options.get("days_back", 30))
        new_rows = []
        with Mailbox(acc) as mb:
            last_scan = self.db.get(f"sent_scan:{name}")
            if not last_scan or time.time() - last_scan > 86400:  # einmal am Tag
                self._learn_from_sent(mb)
                self.db.set(f"sent_scan:{name}", time.time())

            validity = mb.select(INBOX)
            uids = set(mb.search_since(days))
            known = {r["uid"]: r for r in self.db.query(
                "SELECT * FROM mails WHERE account=? AND folder=? AND uidvalidity=? AND state='inbox'",
                (name, INBOX, validity))}
            with self.db.tx() as c:  # UIDVALIDITY geändert: alte Einträge stillegen
                c.execute("UPDATE mails SET state='old' WHERE account=? AND folder=? AND uidvalidity<>? AND state='inbox'",
                          (name, INBOX, validity))

            # 1) Bekannte Mails: Flags abgleichen und daraus lernen
            present = [u for u in known if u in uids]
            flags = mb.fetch_flags(present) if present else {}
            missing = [u for u in known if u not in uids]
            still_there = mb.fetch_flags(missing) if missing else {}
            for uid, row in known.items():
                if uid in flags:
                    self._apply_flags(row, flags[uid])
                elif uid in still_there:  # nur aus dem Zeitfenster gefallen
                    self._set(row["id"], state="old")
                else:  # außerhalb der App gelöscht oder verschoben
                    self._set(row["id"], state="removed")
                    if not row["seen"]:
                        self.db.bump_sender(row["from_addr"], ignored=1)

            # 2) Neue Mails holen
            new_uids = sorted(u for u in uids if u not in known and not self.db.one(
                "SELECT 1 FROM mails WHERE account=? AND folder=? AND uidvalidity=? AND uid=?",
                (name, INBOX, validity, u)))
            for uid, fl, mail in mb.fetch_messages(new_uids):
                row = self._insert(name, validity, uid, fl, mail)
                if row:
                    new_rows.append(row)

        self._classify(new_rows)
        self._paperless(acc, new_rows)
        auto = self.auto_read(acc)
        return {"neu": len(new_rows), "im_fenster": len(uids), "auto_gelesen": auto}

    def auto_read(self, acc: dict) -> int:
        """Ungelesene Mails der gewählten Kategorien (z. B. Werbung) als gelesen markieren.

        Zählt nicht als „geöffnet“, damit das Lernen nicht verfälscht wird.
        Mit Stern markierte und wichtige Mails (z. B. „Backup fehlgeschlagen“) bleiben unangetastet.
        """
        cats = categories.store.auto_read()
        if not cats:
            return 0
        rows = self.db.query(
            f"SELECT id, folder, uid FROM mails WHERE account=? AND state='inbox' AND seen=0 AND flagged=0 AND importance<60 "
            f"AND category IN ({','.join('?' * len(cats))})", (acc["name"], *cats))
        if not rows:
            return 0
        by_folder: dict[str, list[dict]] = {}
        for r in rows:
            by_folder.setdefault(r["folder"], []).append(r)
        with Mailbox(acc) as mb:
            for folder, items in by_folder.items():
                mb.select(folder, readonly=False)
                mb.set_flag_many([r["uid"] for r in items], "\\Seen", True)
        with self.db.tx() as c:
            c.executemany("UPDATE mails SET seen=1 WHERE id=?", [(r["id"],) for r in rows])
        log.info("%s: %d Mails automatisch als gelesen markiert", acc["name"], len(rows))
        return len(rows)

    def _learn_from_sent(self, mb: Mailbox):
        try:
            counts = mb.sent_recipients(365)
        except Exception as err:
            log.warning("Gesendet-Ordner nicht lesbar: %s", err)
            return
        for addr, n in counts.items():
            # mehrere Konten: der höchste Wert zählt
            self.db.set_sender(addr, sent_to=max(n, self.db.sender(addr)["sent_to"] or 0))
        log.info("Aus dem Gesendet-Ordner gelernt: %d Empfänger", len(counts))

    def _insert(self, account, validity, uid, fl, mail) -> dict | None:
        seen = int("\\Seen" in fl)
        answered = int("\\Answered" in fl)
        with self.db.tx() as c:
            cur = c.execute(
                """INSERT OR IGNORE INTO mails(account,folder,uidvalidity,uid,message_id,from_addr,from_name,
                   to_addrs,subject,date,snippet,body,attachments,seen,flagged,answered,created_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (account, INBOX, validity, uid, mail["message_id"], mail["from_addr"], mail["from_name"],
                 json.dumps(mail["to_addrs"]), mail["subject"], mail["date"], mail["snippet"], mail["body"],
                 json.dumps(mail["attachments"]), seen, int("\\Flagged" in fl), answered, now()),
            )
            if not cur.rowcount:
                return None
            mail_id = cur.lastrowid
        self.db.bump_sender(mail["from_addr"], mail["from_name"], received=1, opened=seen, replied=answered,
                            starred=int("\\Flagged" in fl))
        return self.db.one("SELECT * FROM mails WHERE id=?", (mail_id,))

    def _apply_flags(self, row: dict, fl: set):
        seen = int("\\Seen" in fl)
        answered = int("\\Answered" in fl)
        flagged = int("\\Flagged" in fl)
        if flagged != row["flagged"]:
            if flagged:  # in Gmail mit Stern markiert
                self.db.bump_sender(row["from_addr"], starred=1)
            self._set(row["id"], flagged=flagged)
        if seen and not row["seen"]:
            self.db.bump_sender(row["from_addr"], opened=1)
        if answered and not row["answered"]:
            self.db.bump_sender(row["from_addr"], replied=1)
        if seen != row["seen"] or answered != row["answered"]:
            self._set(row["id"], seen=seen, answered=answered)

    def _set(self, mail_id: int, **fields):
        cols = ", ".join(f"{k}=?" for k in fields)
        with self.db.tx() as c:
            c.execute(f"UPDATE mails SET {cols} WHERE id=?", (*fields.values(), mail_id))

    # --- Einsortieren ------------------------------------------------------
    def _classify(self, rows: list[dict]):
        need_ai = []
        for row in rows:
            sender = self.db.sender(row["from_addr"])
            cat = rule_category(sender)
            if cat:
                self._store_class(row, sender, cat, categories.store.importance(cat), None, None, "gelernt")
            elif self.claude.enabled:
                need_ai.append(row)
            else:
                self._store_class(row, sender, "sonstiges", 40, None, None, "ohne KI")

        examples = self.db.query(
            "SELECT from_addr, subject, new_category FROM corrections ORDER BY id DESC LIMIT 15")
        for i in range(0, len(need_ai), AI_BATCH):
            batch = need_ai[i:i + AI_BATCH]
            mails = [{**r, "attachments": json.loads(r["attachments"] or "[]")} for r in batch]
            try:
                result = self.claude.classify(mails, examples)
            except Exception as err:
                log.warning("Claude nicht erreichbar: %s", err)
                result = {}
            for idx, row in enumerate(batch):
                sender = self.db.sender(row["from_addr"])
                res = result.get(idx)
                if not res:
                    self._store_class(row, sender, "sonstiges", 40, None, None, "fehler")
                    continue
                self.db.add_ai_category(row["from_addr"], res["category"])
                base = max(res["importance"], 90) if res["mahnung"] else res["importance"]
                summary = ("Mahnung: " if res["mahnung"] else "") + res["summary"]
                self._store_class(row, sender, res["category"], base, res["deadline"], summary, "claude")

    def _store_class(self, row, sender, category, base, deadline, summary, by):
        importance = adjust_importance(base, category, sender)
        self._set(row["id"], category=category, importance=importance, base_importance=base,
                  deadline=deadline, summary=summary, classified_by=by)
        row.update(category=category, importance=importance, deadline=deadline, summary=summary)

    # --- Kategorien ändern -------------------------------------------------
    def delete_category(self, key: str) -> int:
        categories.store.delete(key)
        with self.db.tx() as c:
            c.execute("UPDATE senders SET user_category=NULL WHERE user_category=?", (key,))
            n = c.execute("UPDATE mails SET category=?, classified_by='neu' WHERE category=? AND state='inbox'",
                          (categories.FALLBACK, key)).rowcount
        for s in self.db.query("SELECT addr, ai_categories FROM senders WHERE ai_categories LIKE ?", (f'%"{key}"%',)):
            cats = json.loads(s["ai_categories"] or "{}")
            cats.pop(key, None)
            with self.db.tx() as c:
                c.execute("UPDATE senders SET ai_categories=? WHERE addr=?", (json.dumps(cats), s["addr"]))
        self.wake.set()
        return n

    def resort_all(self) -> int:
        """Alle Mails (außer von dir festgelegte) neu einsortieren, z. B. nach neuen Kategorien."""
        with self.db.tx() as c:
            c.execute("UPDATE senders SET ai_categories='{}'")
            n = c.execute("UPDATE mails SET classified_by='neu' WHERE state='inbox' "
                          "AND COALESCE(classified_by,'') <> 'du'").rowcount
        self.wake.set()
        return n

    def apply_category_settings(self, key: str):
        """Nach Änderung von Wichtigkeit oder „automatisch gelesen“ sofort anwenden."""
        base = categories.store.importance(key)
        for r in self.db.query("SELECT id, from_addr, classified_by, base_importance FROM mails "
                               "WHERE category=? AND state='inbox'", (key,)):
            b = base if r["classified_by"] in ("du", "gelernt") else (r["base_importance"] or base)
            self._set(r["id"], importance=adjust_importance(b, key, self.db.sender(r["from_addr"])))
        if key in categories.store.auto_read():
            for acc in self.accounts:
                try:
                    self.auto_read(acc)
                except Exception:
                    log.exception("Automatisch lesen fehlgeschlagen")
        self.wake_sensors()

    def _migrate_system(self):
        """0.4.0: neue Kategorie „Systemmeldungen“ – bisher „Sonstiges“ einmal neu einordnen."""
        if self.db.get("migrated_system"):
            return
        for s in self.db.query("SELECT addr, ai_categories FROM senders WHERE ai_categories LIKE '%sonstiges%'"):
            cats = json.loads(s["ai_categories"] or "{}")
            cats.pop("sonstiges", None)
            with self.db.tx() as c:
                c.execute("UPDATE senders SET ai_categories=? WHERE addr=?", (json.dumps(cats), s["addr"]))
        with self.db.tx() as c:
            c.execute("UPDATE mails SET classified_by='fehler' WHERE state='inbox' AND category='sonstiges' "
                      "AND classified_by IN ('claude','gelernt')")
        self.db.set("migrated_system", now())

    def reclassify_pending(self, limit: int | None = None):
        self._migrate_system()
        sql = "SELECT * FROM mails WHERE state='inbox' AND classified_by IN ('fehler','ohne KI','neu') ORDER BY date DESC"
        rows = self.db.query(sql + (f" LIMIT {int(limit)}" if limit else ""))
        if rows:
            log.info("Sortiere %d Mails nach", len(rows))
        self._classify(rows)
        self.wake_sensors()

    # --- Paperless ---------------------------------------------------------
    def _paperless(self, acc: dict, rows: list[dict]):
        if not self.options.get("paperless_enabled"):
            return
        installed = self.db.get("installed_at", now())
        for row in rows:
            # Nur Rechnungen, die nach der Installation ankommen, gehen automatisch an Paperless
            if row.get("category") == "rechnung" and row["date"] >= installed:
                try:
                    self.send_to_paperless(row["id"])
                except Exception as err:
                    log.warning("Paperless-Ablage fehlgeschlagen: %s", err)

    def send_to_paperless(self, mail_id: int, mail_ohne_pdf: bool = False) -> dict:
        """PDF-Anhänge in den Paperless-Eingang legen. Hat die Mail keine PDFs und ist mail_ohne_pdf gesetzt,
        geht die Mail selbst als .eml hinein – Paperless macht daraus mit Tika/Gotenberg ein PDF."""
        row = self.db.one("SELECT * FROM mails WHERE id=?", (mail_id,))
        if not row or row["paperless_sent"]:
            return {"pdfs": 0, "mail": False}
        attachments = json.loads(row["attachments"] or "[]")
        hat_pdf = any(a["name"].lower().endswith(".pdf") or a["type"] == "application/pdf" for a in attachments)
        if not hat_pdf and not mail_ohne_pdf:
            return {"pdfs": 0, "mail": False}
        target = Path(self.options.get("paperless_consume_dir", "/share/paperless-ngx/consume"))
        target.mkdir(parents=True, exist_ok=True)
        with Mailbox(self.account(row["account"])) as mb:
            mb.select(row["folder"])
            raw = mb.fetch_full(row["uid"])
        prefix = row["date"][:10] + "_" + re.sub(r"[^A-Za-z0-9]+", "-", row["from_name"] or "absender")[:30]

        def ablegen(name: str, data: bytes):
            # erst unter einem Namen, den Paperless ignoriert, dann umbenennen – nie halbe Dateien im Eingang
            tmp = target / f"._{name}.part"
            tmp.write_bytes(data)
            tmp.rename(target / name)

        count = 0
        for name, data in pdf_attachments(raw):
            ablegen(f"{prefix}_{re.sub(r'[^A-Za-z0-9._-]+', '_', name)}", data)
            count += 1
        als_mail = False
        if not count and mail_ohne_pdf:
            betreff = re.sub(r"[^A-Za-z0-9ÄÖÜäöüß]+", "-", row["subject"] or "Mail").strip("-")[:50] or "Mail"
            ablegen(f"{prefix}_{betreff}.eml", raw)
            als_mail = True
        if count or als_mail:
            self._set(mail_id, paperless_sent=1)
        return {"pdfs": count, "mail": als_mail}

    # --- Aktionen aus der Oberfläche ---------------------------------------
    def _recategorize(self, from_addr: str, category: str, by: str):
        sender = self.db.sender(from_addr)
        for r in self.db.query("SELECT id FROM mails WHERE from_addr=? AND state='inbox'", (from_addr,)):
            base = categories.store.importance(category)
            imp = adjust_importance(base, category, sender)
            self._set(r["id"], category=category, importance=imp, base_importance=base,
                      classified_by=by)

    def _imap(self, row: dict, fn):
        with Mailbox(self.account(row["account"])) as mb:
            folders = mb.folders()
            mb.select(row["folder"], readonly=False)
            return fn(mb, folders)

    def action(self, mail_id: int, action: str, value: str | None = None, sync_sensors: bool = True) -> dict:
        row = self.db.one("SELECT * FROM mails WHERE id=?", (mail_id,))
        if not row:
            raise KeyError("Mail nicht gefunden")
        result = {"ok": True}

        if action in {"category", "werbung"}:
            new = "werbung" if action == "werbung" else value
            if not categories.store.valid(new):
                raise ValueError("Unbekannte Kategorie")
            prev_rule = self.db.sender(row["from_addr"])["user_category"]
            result["undo"] = {"action": "undo_category", "value": json.dumps(
                {"category": row["category"], "rule": prev_rule, "by": row["classified_by"]})}
            with self.db.tx() as c:
                c.execute("INSERT INTO corrections(from_addr,subject,old_category,new_category,created_at) VALUES(?,?,?,?,?)",
                          (row["from_addr"], row["subject"], row["category"], new, now()))
            self.db.set_sender(row["from_addr"], user_category=new)
            self._recategorize(row["from_addr"], new, "du")
            if new in categories.store.auto_read():
                threading.Thread(target=self.auto_read, args=(self.account(row["account"]),), daemon=True).start()
            elif action == "werbung" and not row["seen"]:
                self._imap(row, lambda mb, f: mb.set_flag(row["uid"], "\\Seen", True))
                self._set(mail_id, seen=1)

        elif action == "undo_category":
            info = json.loads(value or "{}")
            cat = info.get("category") if categories.store.valid(info.get("category")) else categories.FALLBACK
            self.db.set_sender(row["from_addr"], user_category=info.get("rule"))
            with self.db.tx() as c:
                c.execute("DELETE FROM corrections WHERE id=(SELECT MAX(id) FROM corrections WHERE from_addr=?)",
                          (row["from_addr"],))
            self._recategorize(row["from_addr"], cat, info.get("by") or "claude")

        elif action == "star":
            on = not row["flagged"] if value is None else value in {"1", "ja", "true", True}
            self._imap(row, lambda mb, f: mb.set_flag(row["uid"], "\\Flagged", on))
            self._set(mail_id, flagged=int(on))
            if on:
                self.db.bump_sender(row["from_addr"], starred=1)
            result["flagged"] = on

        elif action == "important":
            flag = {"ja": 1, "nein": 0}.get(value)
            self.db.set_sender(row["from_addr"], important=flag)
            sender = self.db.sender(row["from_addr"])
            for r in self.db.query("SELECT id, category, base_importance FROM mails WHERE from_addr=? AND state='inbox'",
                                   (row["from_addr"],)):
                self._set(r["id"], importance=adjust_importance(r["base_importance"] or 40, r["category"] or "sonstiges", sender))

        elif action == "paperless":
            result.update(self.send_to_paperless(mail_id, mail_ohne_pdf=True))

        elif action in {"read", "unread"}:
            on = action == "read"
            self._imap(row, lambda mb, f: mb.set_flag(row["uid"], "\\Seen", on))
            if on and not row["seen"]:
                self.db.bump_sender(row["from_addr"], opened=1)
            self._set(mail_id, seen=int(on))

        elif action in {"archive", "trash", "move"}:
            def do(mb, folders):
                dest = {"archive": folders.get("archive"), "trash": folders.get("trash"), "move": value}[action]
                if not dest:
                    raise RuntimeError("Zielordner nicht gefunden")
                mb.move(row["uid"], dest)
            self._imap(row, do)
            if not row["seen"]:
                self.db.bump_sender(row["from_addr"], ignored=1)
            self._set(mail_id, state={"archive": "archived", "trash": "trashed", "move": "moved"}[action])
        else:
            raise ValueError("Unbekannte Aktion")

        if sync_sensors:
            self.wake_sensors()
        return result

    def bulk(self, ids: list[int], action: str, value: str | None = None) -> dict:
        done, errors, senders = 0, [], set()
        for mail_id in ids:
            row = self.db.one("SELECT from_addr FROM mails WHERE id=?", (mail_id,))
            # Kategorie gilt pro Absender – jeden Absender nur einmal umstellen
            if action in {"category", "werbung"} and row and row["from_addr"] in senders:
                done += 1
                continue
            try:
                self.action(mail_id, action, value, sync_sensors=False)
                done += 1
                if row:
                    senders.add(row["from_addr"])
            except Exception as err:
                errors.append(str(err)[:120])
        self.wake_sensors()
        return {"ok": not errors, "done": done, "errors": errors[:5]}

    def wake_sensors(self):
        threading.Thread(target=lambda: self.sensors.publish(self.db, self.accounts), daemon=True).start()

    def folders(self, account: str) -> list[dict]:
        with Mailbox(self.account(account)) as mb:
            return mb.folder_list()
