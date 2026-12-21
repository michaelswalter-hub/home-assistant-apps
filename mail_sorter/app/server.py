"""Web-Oberfläche (über Home-Assistant-Ingress) und JSON-API."""
from __future__ import annotations

import json
import base64
import hmac
import logging
import os
import secrets
import threading
from datetime import date
from pathlib import Path

from flask import Flask, jsonify, request, send_from_directory
from waitress import serve

import categories
from classifier import is_auto_important
from database import Database
from mailbox import Mailbox, pdf_attachments
from worker import Worker, load_options

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

DATA_DIR = Path(os.environ.get("MAIL_DATA_DIR", "/data/mail"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
STATIC = Path(__file__).parent / "static"

# Haiku 5.5, Prompts bis 100k Tokens (USD pro Million Tokens)
PRICE_IN, PRICE_OUT = 0.10, 0.50

db = Database(DATA_DIR / "mail.db")
OPTIONS = load_options()
categories.store = categories.CategoryStore(db, OPTIONS.get("auto_read", ["werbung", "newsletter", "system"]))
worker = Worker(db, OPTIONS)
app = Flask(__name__, static_folder=None)
app.json.sort_keys = False  # Kategorien in fester Reihenfolge

# --- Zugriffsschutz ------------------------------------------------------------
# Die Oberfläche kommt nur über Home-Assistant-Ingress (172.30.32.2). Andere Apps im
# internen Netz dürfen nur die Beleg-Schnittstelle nutzen – und nur mit Schlüssel.
INGRESS_IPS = {"172.30.32.2", "127.0.0.1"}
TOKEN_FILE = Path(os.environ.get("MAIL_TOKEN_FILE", "/share/mail_sorter/belege_token"))


def _belege_token() -> str:
    try:
        TOKEN_FILE.parent.mkdir(parents=True, exist_ok=True)
        if not TOKEN_FILE.exists():
            TOKEN_FILE.write_text(secrets.token_urlsafe(32))
            os.chmod(TOKEN_FILE, 0o600)
        return TOKEN_FILE.read_text().strip()
    except Exception as err:
        logging.warning("Beleg-Schlüssel nicht verfügbar: %s", err)
        return ""


BELEGE_TOKEN = _belege_token()


@app.before_request
def guard():
    if request.remote_addr in INGRESS_IPS:
        return None
    token = request.headers.get("X-Belege-Token", "")
    if request.path.startswith("/api/belege") and BELEGE_TOKEN and hmac.compare_digest(token, BELEGE_TOKEN):
        return None
    return jsonify({"error": "Kein Zugriff"}), 403


def public_mail(row: dict, full: bool = False) -> dict:
    out = {
        "id": row["id"], "account": row["account"], "from_name": row["from_name"],
        "from_addr": row["from_addr"], "subject": row["subject"], "date": row["date"],
        "snippet": row["snippet"], "seen": bool(row["seen"]), "answered": bool(row["answered"]),
        "category": row["category"] or "sonstiges", "importance": row["importance"],
        "deadline": row["deadline"] if (row["category"] or "sonstiges") in categories.store.fristen() else None,
        "summary": row["summary"], "classified_by": row["classified_by"],
        "attachments": json.loads(row["attachments"] or "[]"), "paperless_sent": bool(row["paperless_sent"]),
        "flagged": bool(row["flagged"]),
    }
    if full:
        out["body"] = row["body"]
        s = db.sender(row["from_addr"])
        out["sender"] = {
            "received": s["received"], "opened": s["opened"], "replied": s["replied"],
            "ignored": s["ignored"], "sent_to": s["sent_to"], "starred": s.get("starred") or 0,
            "user_category": s["user_category"],
            "important": s["important"], "auto_important": is_auto_important(s),
        }
    return out


@app.get("/")
def index():
    return send_from_directory(STATIC, "index.html")


@app.get("/static/<path:name>")
def static_files(name):
    resp = send_from_directory(STATIC, name)
    resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.get("/api/meta")
def meta():
    return jsonify({
        "categories": categories.store.labels(),
        "category_list": categories.store.all(),
        "accounts": [a["name"] for a in worker.accounts],
        "ai": worker.claude.enabled,
    })


@app.get("/api/mails")
def mails():
    where, params = ["state='inbox'"], []
    if request.args.get("account"):
        where.append("account=?")
        params.append(request.args["account"])
    if request.args.get("auswahl") == "1":
        keys = categories.store.auswahl() or ["-"]
        where.append(f"(category IN ({','.join('?' * len(keys))}) OR flagged=1)")
        params += keys
    elif request.args.get("category"):
        where.append("category=?")
        params.append(request.args["category"])
    if request.args.get("unread") == "1":
        where.append("seen=0")
    if request.args.get("starred") == "1":
        where.append("flagged=1")
    if request.args.get("q"):
        like = f"%{request.args['q']}%"
        where.append("(subject LIKE ? OR from_name LIKE ? OR from_addr LIKE ? OR body LIKE ?)")
        params += [like] * 4
    order = "date DESC" if request.args.get("sort") == "date" else "flagged DESC, seen ASC, importance DESC, date DESC"
    rows = db.query(f"SELECT * FROM mails WHERE {' AND '.join(where)} ORDER BY {order} LIMIT 500", params)
    counts = {r["category"] or "sonstiges": r["n"] for r in db.query(
        "SELECT category, COUNT(*) n FROM mails WHERE state='inbox' AND seen=0 GROUP BY category")}
    counts["_starred"] = db.one("SELECT COUNT(*) n FROM mails WHERE state='inbox' AND flagged=1")["n"]
    keys = categories.store.auswahl() or ["-"]
    counts["_auswahl"] = db.one(
        f"SELECT COUNT(*) n FROM mails WHERE state='inbox' AND seen=0 AND (category IN ({','.join('?' * len(keys))}) OR flagged=1)",
        keys)["n"]
    return jsonify({"mails": [public_mail(r) for r in rows], "unread_by_category": counts})


@app.get("/api/mails/<int:mail_id>")
def mail_detail(mail_id):
    row = db.one("SELECT * FROM mails WHERE id=?", (mail_id,))
    if not row:
        return jsonify({"error": "Nicht gefunden"}), 404
    return jsonify(public_mail(row, full=True))


@app.post("/api/mails/<int:mail_id>/action")
def mail_action(mail_id):
    body = request.get_json(force=True) or {}
    try:
        return jsonify(worker.action(mail_id, body.get("action", ""), body.get("value")))
    except (KeyError, ValueError) as err:
        return jsonify({"error": str(err)}), 400
    except Exception as err:
        logging.exception("Aktion fehlgeschlagen")
        return jsonify({"error": f"Aktion fehlgeschlagen: {err}"}), 500


@app.post("/api/bulk")
def bulk_action():
    body = request.get_json(force=True) or {}
    ids = [int(i) for i in body.get("ids") or []][:500]
    if not ids:
        return jsonify({"error": "Keine Mails ausgewählt"}), 400
    return jsonify(worker.bulk(ids, body.get("action", ""), body.get("value")))


@app.get("/api/categories")
def list_categories():
    return jsonify(categories.store.all())


@app.post("/api/categories")
def save_category():
    body = request.get_json(force=True) or {}
    try:
        cat = categories.store.save(body)
    except (KeyError, ValueError) as err:
        return jsonify({"error": str(err)}), 400
    if body.get("key") and any(k in body for k in ("importance", "auto_read")):
        threading.Thread(target=worker.apply_category_settings, args=(cat["key"],), daemon=True).start()
    elif any(k in body for k in ("label", "color", "auswahl", "fristen")):
        worker.wake_sensors()
    return jsonify(cat)


@app.post("/api/categories/<key>/move")
def move_category(key):
    categories.store.move(key, -1 if (request.get_json(force=True) or {}).get("dir") == "up" else 1)
    return jsonify({"ok": True})


@app.delete("/api/categories/<key>")
def delete_category(key):
    try:
        n = worker.delete_category(key)
    except ValueError as err:
        return jsonify({"error": str(err)}), 400
    return jsonify({"ok": True, "neu_zu_sortieren": n})


@app.post("/api/resort")
def resort():
    return jsonify({"ok": True, "neu_zu_sortieren": worker.resort_all()})


@app.post("/api/notify/<kind>")
def notify(kind):
    try:
        if kind == "summary":
            worker.notifier.send_summary()
        else:
            worker.notifier.send("📬 Mail-Sortierer", "Test: Benachrichtigungen kommen an.", tag="mail-test")
    except Exception as err:
        return jsonify({"error": str(err)}), 400
    return jsonify({"ok": True})


@app.get("/api/belege")
def belege():
    """Bons im ganzen Postfach finden: ?von=edeka&seit=2024-01-01"""
    sender = request.args.get("von", "")
    if len(sender) < 3:
        return jsonify({"error": "Absender fehlt"}), 400
    out = []
    for acc in worker.accounts:
        try:
            with Mailbox(acc) as mb:
                for hit in mb.search_receipts(sender, request.args.get("seit") or None):
                    out.append({"account": acc["name"], **hit})
        except Exception as err:
            logging.warning("Belege-Suche %s: %s", acc["name"], err)
    return jsonify(out)


@app.get("/api/belege/pdf")
def beleg_pdf():
    """PDF-Anhänge einer Mail: ?account=Gmail&folder=...&uid=123"""
    try:
        acc = worker.account(request.args["account"])
        with Mailbox(acc) as mb:
            mb.select(request.args["folder"])
            raw = mb.fetch_full(int(request.args["uid"]))
    except Exception as err:
        return jsonify({"error": str(err)}), 400
    return jsonify([{"name": n, "pdf": base64.b64encode(d).decode()} for n, d in pdf_attachments(raw)])


@app.get("/api/folders/<account>")
def folders(account):
    try:
        return jsonify(worker.folders(account))
    except Exception as err:
        return jsonify({"error": str(err)}), 500


@app.post("/api/sync")
def sync():
    worker.wake.set()
    return jsonify({"ok": True})


@app.post("/api/reclassify")
def reclassify():
    worker.reclassify_pending()
    return jsonify({"ok": True})


@app.get("/api/status")
def status():
    month = date.today().strftime("%Y-%m")
    usage = db.get("usage", {}).get(month, {"input": 0, "output": 0, "calls": 0})
    cost = usage["input"] / 1e6 * PRICE_IN + usage["output"] / 1e6 * PRICE_OUT
    learned = db.one("""SELECT COUNT(*) n FROM senders WHERE user_category IS NOT NULL OR important IS NOT NULL
                        OR replied>=2 OR sent_to>=2""")["n"]
    by = {r["classified_by"] or "-": r["n"] for r in db.query(
        "SELECT classified_by, COUNT(*) n FROM mails WHERE state='inbox' GROUP BY classified_by")}
    return jsonify({
        "accounts": worker.status, "usage": usage, "cost_usd": round(cost, 4),
        "learned_senders": learned, "classified_by": by,
        "pending": db.one("SELECT COUNT(*) n FROM mails WHERE state='inbox' AND classified_by IN ('fehler','ohne KI','neu')")["n"],
        "sensors": worker.sensors.enabled and not worker.sensors.last_error,
        "notify": {"service": worker.notifier.service, "enabled": worker.notifier.enabled,
                   "times": [f"{int(h):02d}:{m}" for h, m in worker.notifier.times],
                   "error": worker.notifier.last_error},
    })


@app.get("/api/senders")
def senders():
    rows = db.query("""SELECT * FROM senders WHERE received>0 OR sent_to>0
                       ORDER BY (important=1) DESC, replied+sent_to DESC, received DESC LIMIT 300""")
    out = []
    for s in rows:
        received = s["received"] or 0
        out.append({
            "addr": s["addr"], "name": s["name"], "received": received, "opened": s["opened"],
            "replied": s["replied"], "ignored": s["ignored"], "sent_to": s["sent_to"],
            "user_category": s["user_category"], "important": s["important"],
            "auto_important": is_auto_important(s),
            "read_rate": round((s["opened"] or 0) / received, 2) if received else None,
        })
    return jsonify(out)


@app.post("/api/senders")
def update_sender():
    body = request.get_json(force=True) or {}
    addr = (body.get("addr") or "").lower()
    if not addr:
        return jsonify({"error": "Adresse fehlt"}), 400
    fields = {}
    if "important" in body:
        fields["important"] = {True: 1, False: 0, None: None}.get(body["important"])
    if "user_category" in body:
        cat = body["user_category"]
        fields["user_category"] = cat if categories.store.valid(cat) else None
    db.set_sender(addr, **fields)
    return jsonify({"ok": True})


if __name__ == "__main__":
    worker.start()
    serve(app, host="0.0.0.0", port=8099, threads=8)
