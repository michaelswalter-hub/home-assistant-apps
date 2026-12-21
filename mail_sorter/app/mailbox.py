"""IMAP-Zugriff: Abrufen, Flags abgleichen, Aktionen ausführen.

Mails werden immer mit BODY.PEEK gelesen, damit das Abrufen sie nicht als
gelesen markiert.
"""
from __future__ import annotations

import base64
import email
import imaplib
import re
from datetime import datetime, timedelta, timezone
from email.header import decode_header, make_header
from email.policy import default as default_policy
from email.utils import getaddresses, parseaddr, parsedate_to_datetime

from bs4 import BeautifulSoup

PROVIDERS = {
    "gmail": ("imap.gmail.com", 993),
    "gmx": ("imap.gmx.net", 993),
    "webde": ("imap.web.de", 993),
    "tonline": ("secureimap.t-online.de", 993),
}

PARTIAL_BYTES = 400_000  # Große Anhänge nicht komplett laden
FALLBACK_NAMES = {
    "sent": ["gesendet", "sent", "gesendete objekte", "sent items", "[gmail]/gesendet", "[gmail]/sent mail"],
    "trash": ["papierkorb", "trash", "gelöscht", "deleted", "deleted items", "[gmail]/papierkorb", "[gmail]/trash"],
    "archive": ["archiv", "archive", "[gmail]/alle nachrichten", "[gmail]/all mail"],
    "junk": ["spam", "junk", "spamverdacht", "[gmail]/spam"],
}


# --- Modified UTF-7 (IMAP-Ordnernamen) -------------------------------------
def decode_mutf7(name: str) -> str:
    def repl(m):
        chunk = m.group(1)
        if chunk == "":
            return "&"
        b64 = chunk.replace(",", "/")
        b64 += "=" * (-len(b64) % 4)
        return base64.b64decode(b64).decode("utf-16-be")
    return re.sub(r"&([^-]*)-", repl, name)


def quote(name: str) -> str:
    return '"' + name.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _hdr(value) -> str:
    if value is None:
        return ""
    try:
        return str(make_header(decode_header(str(value)))).strip()
    except Exception:
        return str(value).strip()


def html_to_text(html: str) -> str:
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "head"]):
        tag.decompose()
    text = soup.get_text("\n")
    text = re.sub(r"[ \t\u00a0]+", " ", text)
    return re.sub(r"\n\s*\n+", "\n\n", text).strip()


def parse_message(raw: bytes) -> dict:
    msg = email.message_from_bytes(raw, policy=default_policy)
    from_name, from_addr = parseaddr(_hdr(msg.get("From")))
    to_addrs = [a.lower() for _, a in getaddresses([_hdr(msg.get("To")), _hdr(msg.get("Cc"))]) if a]
    try:
        date = parsedate_to_datetime(msg.get("Date")).astimezone(timezone.utc).isoformat()
    except Exception:
        date = datetime.now(timezone.utc).isoformat()

    plain, html, attachments = [], [], []
    for part in msg.walk():
        if part.is_multipart():
            continue
        filename = part.get_filename()
        disposition = (part.get_content_disposition() or "").lower()
        ctype = part.get_content_type()
        if filename or disposition == "attachment":
            attachments.append({"name": _hdr(filename) or "anhang", "type": ctype})
            continue
        try:
            content = part.get_content()
        except Exception:
            payload = part.get_payload(decode=True) or b""
            content = payload.decode(part.get_content_charset() or "utf-8", "replace")
        if ctype == "text/plain":
            plain.append(content)
        elif ctype == "text/html":
            html.append(content)

    body = "\n\n".join(plain).strip() if plain else html_to_text("\n".join(html))
    body = re.sub(r"\n{3,}", "\n\n", body)[:20000]
    snippet = re.sub(r"\s+", " ", body)[:220]
    return {
        "message_id": (msg.get("Message-ID") or "").strip(),
        "from_addr": (from_addr or "").lower(),
        "from_name": from_name or from_addr,
        "to_addrs": to_addrs,
        "subject": _hdr(msg.get("Subject")) or "(kein Betreff)",
        "date": date,
        "body": body,
        "snippet": snippet,
        "attachments": attachments,
        "list_unsubscribe": _hdr(msg.get("List-Unsubscribe")),
    }


def pdf_attachments(raw: bytes) -> list[tuple[str, bytes]]:
    msg = email.message_from_bytes(raw, policy=default_policy)
    found = []
    for part in msg.walk():
        name = _hdr(part.get_filename() or "")
        if part.get_content_type() == "application/pdf" or name.lower().endswith(".pdf"):
            data = part.get_payload(decode=True)
            if data:
                found.append((name or "rechnung.pdf", data))
    return found


class Mailbox:
    def __init__(self, account: dict):
        self.account = account
        provider = account.get("provider", "custom")
        host, port = PROVIDERS.get(provider, (None, 993))
        self.host = account.get("imap_host") or host
        self.port = int(account.get("imap_port") or port)
        self.conn: imaplib.IMAP4_SSL | None = None
        self._folders: dict | None = None

    # --- Verbindung --------------------------------------------------------
    def __enter__(self):
        self.connect()
        return self

    def __exit__(self, *exc):
        self.close()

    def connect(self):
        if not self.host:
            raise RuntimeError(f"Kein IMAP-Server für Konto {self.account.get('name')}")
        self.conn = imaplib.IMAP4_SSL(self.host, self.port, timeout=60)
        self.conn.login(self.account["email"], self.account["password"])

    def close(self):
        if self.conn is not None:
            try:
                self.conn.logout()
            except Exception:
                pass
            self.conn = None

    def _ok(self, typ, data, what):
        if typ != "OK":
            raise RuntimeError(f"IMAP {what} fehlgeschlagen: {data}")
        return data

    # --- Ordner ------------------------------------------------------------
    def folders(self) -> dict:
        """Ordner mit Sonderfunktion (Gesendet, Papierkorb, Archiv, Spam) finden."""
        if self._folders is not None:
            return self._folders
        data = self._ok(*self.conn.list(), "LIST")
        names, special = [], {}
        for line in data:
            if not line:
                continue
            line = line.decode("utf-8", "replace") if isinstance(line, bytes) else str(line)
            m = re.match(r'\((?P<flags>[^)]*)\) (?P<delim>"[^"]*"|NIL) (?P<name>.+)$', line)
            if not m:
                continue
            raw = m.group("name").strip()
            if raw.startswith('"') and raw.endswith('"'):
                raw = raw[1:-1].replace('\\"', '"').replace("\\\\", "\\")
            flags = m.group("flags").lower()
            if "\\noselect" in flags:
                continue
            names.append(raw)
            for key, flag in (("sent", "\\sent"), ("trash", "\\trash"), ("archive", "\\archive"),
                              ("all", "\\all"), ("junk", "\\junk")):
                if flag in flags:
                    special[key] = raw
        lower = {decode_mutf7(n).lower(): n for n in names}
        for key, candidates in FALLBACK_NAMES.items():
            if key not in special:
                for cand in candidates:
                    if cand in lower:
                        special[key] = lower[cand]
                        break
        if "archive" not in special and "all" in special:
            special["archive"] = special["all"]  # Gmail: Archivieren = aus dem Posteingang nehmen
        self._folders = {"all_names": names, **special}
        return self._folders

    def folder_list(self) -> list[dict]:
        return [{"raw": n, "name": decode_mutf7(n)} for n in self.folders()["all_names"]]

    def select(self, folder: str, readonly: bool = True) -> int:
        self._ok(*self.conn.select(quote(folder), readonly=readonly), f"SELECT {folder}")
        typ, data = self.conn.response("UIDVALIDITY")
        try:
            return int(data[0])
        except Exception:
            return 0

    # --- Lesen -------------------------------------------------------------
    def search_since(self, days: int) -> list[int]:
        since = (datetime.now() - timedelta(days=days)).strftime("%d-%b-%Y")
        data = self._ok(*self.conn.uid("SEARCH", None, f"SINCE {since}"), "SEARCH")
        return [int(x) for x in (data[0] or b"").split()]

    def fetch_flags(self, uids: list[int]) -> dict[int, set]:
        result: dict[int, set] = {}
        for chunk in _chunks(uids, 300):
            data = self._ok(*self.conn.uid("FETCH", ",".join(map(str, chunk)), "(FLAGS)"), "FETCH FLAGS")
            for item in data:
                line = item.decode() if isinstance(item, bytes) else (item[0].decode() if isinstance(item, tuple) else "")
                um = re.search(r"UID (\d+)", line)
                fm = re.search(r"FLAGS \(([^)]*)\)", line)
                if um:
                    result[int(um.group(1))] = set((fm.group(1) if fm else "").split())
        return result

    def fetch_messages(self, uids: list[int]):
        """Liefert (uid, flags, geparste Mail) – höchstens PARTIAL_BYTES pro Mail."""
        for chunk in _chunks(uids, 25):
            data = self._ok(
                *self.conn.uid("FETCH", ",".join(map(str, chunk)), f"(FLAGS BODY.PEEK[]<0.{PARTIAL_BYTES}>)"),
                "FETCH",
            )
            for item in data:
                if not isinstance(item, tuple):
                    continue
                meta = item[0].decode("utf-8", "replace")
                um = re.search(r"UID (\d+)", meta)
                fm = re.search(r"FLAGS \(([^)]*)\)", meta)
                if not um:
                    continue
                try:
                    parsed = parse_message(item[1])
                except Exception as err:  # kaputte Mail nicht alles abbrechen lassen
                    parsed = {"subject": f"(nicht lesbar: {err})", "from_addr": "", "from_name": "",
                              "to_addrs": [], "date": datetime.now(timezone.utc).isoformat(),
                              "body": "", "snippet": "", "attachments": [], "message_id": "",
                              "list_unsubscribe": ""}
                yield int(um.group(1)), set((fm.group(1) if fm else "").split()), parsed

    def fetch_full(self, uid: int) -> bytes:
        data = self._ok(*self.conn.uid("FETCH", str(uid), "(BODY.PEEK[])"), "FETCH")
        for item in data:
            if isinstance(item, tuple):
                return item[1]
        raise RuntimeError("Mail nicht gefunden")

    def sent_recipients(self, days: int = 365) -> dict[str, int]:
        """Wem hast du geschrieben? Zählt Empfänger im Gesendet-Ordner."""
        sent = self.folders().get("sent")
        if not sent:
            return {}
        self.select(sent)
        uids = self.search_since(days)
        counts: dict[str, int] = {}
        for chunk in _chunks(uids, 200):
            data = self._ok(
                *self.conn.uid("FETCH", ",".join(map(str, chunk)), "(BODY.PEEK[HEADER.FIELDS (TO CC)])"),
                "FETCH",
            )
            for item in data:
                if not isinstance(item, tuple):
                    continue
                msg = email.message_from_bytes(item[1])
                for _, addr in getaddresses([_hdr(msg.get("To")), _hdr(msg.get("Cc"))]):
                    if addr:
                        counts[addr.lower()] = counts.get(addr.lower(), 0) + 1
        return counts

    def search_receipts(self, sender: str, since: str | None = None) -> list[dict]:
        """Mails eines Absenders mit PDF-Anhang im ganzen Postfach (Gmail: „Alle Nachrichten“)."""
        folders = self.folders()
        folder = folders.get("all") or "INBOX"
        validity = self.select(folder)
        crit = f'FROM "{re.sub(r"[^A-Za-z0-9@._-]", "", sender)}"'
        if since:
            crit += " SINCE " + datetime.fromisoformat(since).strftime("%d-%b-%Y")
        data = self._ok(*self.conn.uid("SEARCH", None, crit), "SEARCH")
        uids = [int(x) for x in (data[0] or b"").split()]
        found = []
        for chunk in _chunks(uids, 100):
            data = self._ok(*self.conn.uid(
                "FETCH", ",".join(map(str, chunk)),
                "(BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID)])"), "FETCH")
            for item in data:
                if not isinstance(item, tuple):
                    continue
                meta = item[0].decode("utf-8", "replace")
                if "pdf" not in meta.lower():
                    continue  # kein PDF-Anhang
                um = re.search(r"UID (\d+)", meta)
                msg = email.message_from_bytes(item[1])
                try:
                    when = parsedate_to_datetime(msg.get("Date")).astimezone(timezone.utc).isoformat()
                except Exception:
                    when = None
                found.append({"folder": folder, "uidvalidity": validity, "uid": int(um.group(1)),
                              "message_id": (msg.get("Message-ID") or "").strip(),
                              "from": _hdr(msg.get("From")), "subject": _hdr(msg.get("Subject")), "date": when})
        return found

    # --- Aktionen ----------------------------------------------------------
    def set_flag(self, uid: int, flag: str, on: bool) -> None:
        op = "+FLAGS.SILENT" if on else "-FLAGS.SILENT"
        self._ok(*self.conn.uid("STORE", str(uid), op, f"({flag})"), "STORE")

    def set_flag_many(self, uids: list[int], flag: str, on: bool) -> None:
        op = "+FLAGS.SILENT" if on else "-FLAGS.SILENT"
        for chunk in _chunks(uids, 200):
            self._ok(*self.conn.uid("STORE", ",".join(map(str, chunk)), op, f"({flag})"), "STORE")

    def move(self, uid: int, dest: str) -> None:
        caps = {c.decode().upper() if isinstance(c, bytes) else c.upper() for c in self.conn.capabilities}
        if "MOVE" in caps:
            self._ok(*self.conn.uid("MOVE", str(uid), quote(dest)), "MOVE")
            return
        self._ok(*self.conn.uid("COPY", str(uid), quote(dest)), "COPY")
        self.set_flag(uid, "\\Deleted", True)
        if "UIDPLUS" in caps:
            self.conn.uid("EXPUNGE", str(uid))
        else:
            self.conn.expunge()


def _chunks(items, size):
    for i in range(0, len(items), size):
        yield items[i:i + size]
