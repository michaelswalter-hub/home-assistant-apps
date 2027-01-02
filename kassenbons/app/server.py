"""Kassenbons: Web-Oberfläche (Ingress) und Auswertungen."""
from __future__ import annotations

import json
import logging
import os
import subprocess
import threading
from datetime import date, timedelta
from pathlib import Path

from flask import Flask, abort, jsonify, request, send_file, send_from_directory
from pypdf import PdfReader
from waitress import serve

from erfassen import Erfasser, ort_felder, produkt_key
from foto import LAEDEN, FotoBons
from markierung import fehlende_doppelte, finden, zeilen
from store import KATEGORIEN, WARENGRUPPEN, Store
from zahlungen import Zahlungen

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
DATA = Path(os.environ.get("BON_DATA_DIR", "/data/bons"))
DATA.mkdir(parents=True, exist_ok=True)
STATIC = Path(__file__).parent / "static"


def load_options() -> dict:
    try:
        return json.loads(Path("/data/options.json").read_text())
    except Exception:
        return {}


store = Store(DATA / "bons.db")
erfasser = Erfasser(store, load_options())
fotos = FotoBons(erfasser, DATA)
zahlungen = Zahlungen(erfasser, load_options().get("laeden") or [])
app = Flask(__name__, static_folder=None)
app.json.sort_keys = False
INGRESS_IPS = {"172.30.32.2", "127.0.0.1"}


@app.before_request
def guard():
    if request.remote_addr not in INGRESS_IPS:
        return jsonify({"error": "Kein Zugriff"}), 403
    return None


@app.get("/")
def index():
    resp = send_from_directory(STATIC, "index.html")
    resp.headers["Cache-Control"] = "no-cache"  # neue Versionen sofort laden
    return resp


@app.get("/static/<path:name>")
def static_files(name):
    resp = send_from_directory(STATIC, name)
    resp.headers["Cache-Control"] = "no-cache"
    return resp


# --- Zeitraum ---------------------------------------------------------------------
def zeitraum() -> tuple[str, str]:
    heute = date.today()
    von, bis = request.args.get("von"), request.args.get("bis")
    if von and bis:
        try:
            return date.fromisoformat(von).isoformat(), date.fromisoformat(bis).isoformat()
        except ValueError:
            pass
    z = request.args.get("zeitraum", "monat")
    if z == "vormonat":
        ende = heute.replace(day=1) - timedelta(days=1)
        return ende.replace(day=1).isoformat(), ende.isoformat()
    if z == "3monate":
        return (heute - timedelta(days=92)).isoformat(), heute.isoformat()
    if z == "jahr":
        return (heute - timedelta(days=365)).isoformat(), heute.isoformat()
    if z == "alles":
        return "0000-01-01", "9999-12-31"
    return heute.replace(day=1).isoformat(), heute.isoformat()


def laden_filter() -> tuple[str, list]:
    laden = request.args.get("laden")
    return ("AND b.laden=?", [laden.upper()]) if laden else ("", [])


SENSOR_WECKEN = []  # wird beim Start mit sensor.wake.set gefüllt


def _sensor_wecken():
    for cb in SENSOR_WECKEN:
        cb()


def sonstiges_einsortieren(einmalig: str | None = None) -> int:
    """Produkte unter „Sonstiges“, die du nicht selbst zugeordnet hast, von der KI neu einsortieren lassen."""
    if einmalig and store.get(einmalig):
        return 0
    rows = store.q("SELECT key, name FROM produkte WHERE warengruppe='Sonstiges' AND COALESCE(von_dir,0)=0 ORDER BY key")
    geaendert = 0
    for i in range(0, len(rows), 80):
        teil = rows[i:i + 80]
        zuordnung = erfasser.einsortieren([r["name"] for r in teil])
        with store.tx() as c:
            for r in teil:
                g = zuordnung.get(r["name"])
                if g and g != "Sonstiges":
                    c.execute("UPDATE produkte SET warengruppe=? WHERE key=? AND COALESCE(von_dir,0)=0", (g, r["key"]))
                    geaendert += 1
    if einmalig:
        store.set(einmalig, True)
    logging.info("Sonstiges neu einsortiert: %d von %d Produkten", geaendert, len(rows))
    return geaendert


@app.post("/api/sonstiges/einsortieren")
def sonstiges_einsortieren_api():
    try:
        n = sonstiges_einsortieren()
    except Exception as err:
        return jsonify({"error": str(err)[:200]}), 500
    _sensor_wecken()
    return jsonify({"ok": True, "geaendert": n})


PG_LOCK = threading.Lock()


def produktgruppen_zuordnen() -> int:
    """Produkten ohne Produktgruppe eine zuordnen lassen ("" = bewusst keine Gruppe)."""
    if not erfasser.api_key or not PG_LOCK.acquire(blocking=False):
        return 0
    try:
        n = 0
        while True:
            rows = store.q("SELECT key, name FROM produkte WHERE produktgruppe IS NULL ORDER BY key LIMIT 100")
            if not rows:
                break
            bekannte = [r["produktgruppe"] for r in store.q(
                "SELECT produktgruppe, COUNT(*) c FROM produkte WHERE produktgruppe<>'' GROUP BY produktgruppe ORDER BY c DESC")]
            zu = erfasser.produktgruppen([r["name"] for r in rows], bekannte)
            with store.tx() as c:
                for r in rows:
                    c.execute("UPDATE produkte SET produktgruppe=? WHERE key=? AND produktgruppe IS NULL",
                              (zu.get(r["name"]) or "", r["key"]))
            n += len(rows)
        if n:
            logging.info("Produktgruppen zugeordnet: %d Produkte", n)
        return n
    finally:
        PG_LOCK.release()


def produktgruppen_im_hintergrund():
    def los():
        _sicher(produktgruppen_zuordnen)
        orte_und_reisen()
    threading.Thread(target=los, daemon=True).start()


def _sicher(fn):
    try:
        fn()
    except Exception:
        logging.exception("%s fehlgeschlagen", fn.__name__)


def _median(xs):
    xs = sorted(xs)
    n = len(xs)
    return None if not n else (xs[n // 2] if n % 2 else (xs[n // 2 - 1] + xs[n // 2]) / 2)


def _bereinigt(reihen: dict) -> dict[str, list[tuple[str, float]]]:
    """Je Produkt nur Käufe in der häufigsten Einheit und ohne Ausreißer (andere Packung unter gleichem Namen)."""
    out = {}
    for k, r in reihen.items():
        einheiten = [x[2] if len(x) > 2 else "stk" for x in r]
        haupt = max(set(einheiten), key=einheiten.count) if einheiten else "stk"
        ps = [(x[0], x[1]) for x in r if x[1] and x[1] > 0 and (x[2] if len(x) > 2 else "stk") == haupt]
        m = _median([p for _, p in ps])
        if m:
            out[k] = [(d, p) for d, p in ps if 0.5 <= p / m <= 2]
    return out


def preisindex(reihen: dict) -> list[dict]:
    """Preisniveau je Monat: jeder Kauf geteilt durch den üblichen Preis (Median) desselben Produkts,
    davon der Median je Monat × 100. 100 = üblicher Preis. Marken und Packungsgrößen stören so nicht,
    und es gibt keine aufsummierten Abweichungen wie bei einer Verkettung."""
    rein = _bereinigt(reihen)
    monate: dict[str, list[float]] = {}
    for r in rein.values():
        m = _median([p for _, p in r])
        for d, p in r:
            monate.setdefault(d[:7], []).append(p / m)
    return [{"d": m + "-15", "v": round(_median(v) * 100, 1), "n": len(v)} for m, v in sorted(monate.items())]


def aenderung(reihen: dict, monate: int | None = 12):
    """Preisänderung: je Produkt Median der letzten 4 Monate gegen den Median derselben 4 Monate ein Jahr davor
    (bzw. gegen die ersten 4 Monate), davon der Median über die Produkte der Gruppe."""
    rein = _bereinigt(reihen)
    alle = [d for r in rein.values() for d, _ in r]
    if not alle:
        return None
    ende = date.fromisoformat(max(alle))
    jetzt_von = (ende - timedelta(days=120)).isoformat()
    if monate is None:
        anfang = date.fromisoformat(min(alle))
        alt_von, alt_bis = anfang.isoformat(), (anfang + timedelta(days=120)).isoformat()
    else:
        alt_bis = (ende - timedelta(days=30 * monate)).isoformat()
        alt_von = (ende - timedelta(days=30 * monate + 120)).isoformat()
    if alt_bis >= jetzt_von:
        return None
    q = []
    for r in rein.values():
        neu = _median([p for d, p in r if d >= jetzt_von])
        alt = _median([p for d, p in r if alt_von <= d <= alt_bis])
        if neu and alt:
            q.append(neu / alt)
    return round((_median(q) - 1) * 100, 1) if q else None


def _gruppen_reihen(where: str = "", params: tuple = ()):
    reihen: dict[str, dict[str, list]] = {}
    for r in store.q(f"""SELECT pr.produktgruppe g, p.produkt_key k, b.datum d, p.einzelpreis ep, p.einheit eh
            FROM positionen p JOIN bons b ON b.id=p.bon_id JOIN produkte pr ON pr.key=p.produkt_key
            WHERE p.art='artikel' AND pr.produktgruppe<>'' AND p.einzelpreis IS NOT NULL {where}
            ORDER BY b.datum""", params):
        reihen.setdefault(r["g"], {}).setdefault(r["k"], []).append((r["d"], r["ep"], r["eh"] or "stk"))
    return reihen


@app.get("/api/produktgruppen")
def produktgruppen_liste():
    von, bis = zeitraum()
    lf, lp = laden_filter()
    where, params = "", []
    if request.args.get("q"):
        where = " AND (pr.produktgruppe LIKE ? OR p.produkt LIKE ?)"
        params = [f"%{request.args['q']}%"] * 2
    rows = store.q(f"""SELECT pr.produktgruppe name, SUM(p.preis) summe, COUNT(DISTINCT p.bon_id) kaeufe,
            COUNT(DISTINCT p.produkt_key) produkte, MAX(pr.warengruppe) warengruppe, MAX(b.datum) zuletzt
            FROM positionen p JOIN bons b ON b.id=p.bon_id JOIN produkte pr ON pr.key=p.produkt_key
            WHERE p.art='artikel' AND pr.produktgruppe<>'' AND b.datum>=? AND b.datum<=? {lf} {where}
            GROUP BY pr.produktgruppe""", (von, bis, *lp, *params))
    reihen = _gruppen_reihen()
    haeufig = {}
    for r in store.q("""SELECT produktgruppe g, warengruppe w, COUNT(*) n FROM produkte WHERE produktgruppe<>''
                        GROUP BY g, w ORDER BY n"""):
        haeufig[r["g"]] = r["w"]  # die häufigste kommt zuletzt
    out = []
    for r in rows:
        r["warengruppe"] = haeufig.get(r["name"], r["warengruppe"])
        rg = reihen.get(r["name"], {})
        out.append({**r, "summe": round(r["summe"] or 0, 2), "aenderung_12m": aenderung(rg, 12),
                    "aenderung": aenderung(rg, None)})
    sort = request.args.get("sort", "summe")
    key = {"summe": lambda x: -x["summe"], "kaeufe": lambda x: -x["kaeufe"], "name": lambda x: x["name"].lower(),
           "preis": lambda x: -(x["aenderung_12m"] if x["aenderung_12m"] is not None else -999)}.get(sort, lambda x: -x["summe"])
    out.sort(key=key)
    offen = store.one("SELECT COUNT(*) n FROM produkte WHERE produktgruppe IS NULL")["n"]
    return jsonify({"gruppen": out[:500], "offen": offen})


@app.get("/api/produktgruppe")
def produktgruppe():
    name = request.args.get("name", "")
    von, bis = zeitraum()
    produkte_ = store.q("""SELECT pr.key, pr.name, pr.warengruppe, SUM(p.preis) summe, COUNT(DISTINCT p.bon_id) kaeufe,
            SUM(p.menge) menge, MAX(p.einheit) einheit, MAX(b.datum) zuletzt,
            SUM(CASE WHEN b.datum>=? AND b.datum<=? THEN p.preis ELSE 0 END) summe_zeitraum
            FROM produkte pr JOIN positionen p ON p.produkt_key=pr.key AND p.art='artikel' JOIN bons b ON b.id=p.bon_id
            WHERE pr.produktgruppe=? GROUP BY pr.key ORDER BY summe DESC""", (von, bis, name))
    reihen = _gruppen_reihen(" AND pr.produktgruppe=?", (name,)).get(name, {})
    letzte = {k: r[-1][1] for k, r in reihen.items() if r}
    for x in produkte_:
        x["preis_aktuell"] = letzte.get(x["key"])
        x["summe"] = round(x["summe"] or 0, 2)
    idx = preisindex(reihen)
    return jsonify({"name": name, "produkte": produkte_, "index": idx,
                    "aenderung_12m": aenderung(reihen, 12), "aenderung": aenderung(reihen, None),
                    "summe": round(sum(x["summe"] for x in produkte_), 2),
                    "summe_zeitraum": round(sum(x["summe_zeitraum"] or 0 for x in produkte_), 2),
                    "zeitraum": {"von": von, "bis": bis},
                    "alle": [r["produktgruppe"] for r in store.q(
                        "SELECT DISTINCT produktgruppe FROM produkte WHERE produktgruppe<>'' ORDER BY produktgruppe")]})


ORT_LOCK = threading.Lock()
HEIM_KM = 60       # weiter weg als das gilt als unterwegs
REISE_LUECKE = 3   # Tage ohne Bon, die eine Reise noch zusammenhalten


def orte_nachtragen() -> int:
    """Bons ohne Ort: Ort, Land und Koordinaten aus Laden und Adresse bestimmen lassen (je Adresse einmal)."""
    if not erfasser.api_key or not ORT_LOCK.acquire(blocking=False):
        return 0
    try:
        n = 0
        for _ in range(20):
            rows = store.q("""SELECT laden, COALESCE(filiale,'') filiale FROM bons WHERE ort IS NULL
                              GROUP BY laden, COALESCE(filiale,'') LIMIT 60""")
            if not rows:
                break
            res = erfasser.orte([f"{r['laden']} | {r['filiale'] or '-'}" for r in rows])
            with store.tx() as c:
                for i, r in enumerate(rows):
                    ort, land, lat, lon = ort_felder(res.get(i) or {})
                    c.execute("UPDATE bons SET ort=?, land=?, lat=?, lon=? WHERE ort IS NULL AND laden=? AND COALESCE(filiale,'')=?",
                              (ort or "", land, lat, lon, r["laden"], r["filiale"]))
                    n += 1
        if n:
            logging.info("Orte nachgetragen: %d Adressen", n)
        return n
    finally:
        ORT_LOCK.release()


def _km(a, b) -> float:
    from math import asin, cos, radians, sin, sqrt
    la1, lo1, la2, lo2 = map(radians, (a[0], a[1], b[0], b[1]))
    h = sin((la2 - la1) / 2) ** 2 + cos(la1) * cos(la2) * sin((lo2 - lo1) / 2) ** 2
    return 6371 * 2 * asin(sqrt(h))


def reisen_erkennen() -> int:
    """Bons weit weg von zu Hause (Ort mit den meisten Bons) zu Reisen zusammenfassen."""
    rows = store.q("SELECT id, datum, ort, lat, lon FROM bons WHERE lat IS NOT NULL AND lon IS NOT NULL ORDER BY datum, id")
    if not rows:
        return 0
    zaehl: dict = {}
    for r in rows:
        k = (round(r["lat"], 1), round(r["lon"], 1))
        zaehl[k] = zaehl.get(k, 0) + 1
    heim = max(zaehl, key=zaehl.get)
    weg = [r for r in rows if _km(heim, (r["lat"], r["lon"])) > HEIM_KM]
    teile: list[list] = []
    for r in weg:
        if teile and (date.fromisoformat(r["datum"]) - date.fromisoformat(teile[-1][-1]["datum"])).days <= REISE_LUECKE:
            teile[-1].append(r)
        else:
            teile.append([r])
    alte = store.q("SELECT * FROM reisen")
    benutzt = set()
    with store.tx() as c:
        c.execute("UPDATE bons SET reise_id=NULL")
        for t in teile:
            von, bis = t[0]["datum"], t[-1]["datum"]
            orte_ = {}
            for r in t:
                if r["ort"]:
                    orte_[r["ort"]] = orte_.get(r["ort"], 0) + 1
            name = max(orte_, key=orte_.get) if orte_ else "Reise"
            alt = next((a for a in alte if a["id"] not in benutzt and a["von"] <= bis and a["bis"] >= von), None)
            if alt:
                rid = alt["id"]
                c.execute("UPDATE reisen SET von=?, bis=?, name=CASE WHEN name_von_dir=1 THEN name ELSE ? END WHERE id=?",
                          (von, bis, name, rid))
            else:
                rid = c.execute("INSERT INTO reisen(von,bis,name) VALUES(?,?,?)", (von, bis, name)).lastrowid
            benutzt.add(rid)
            c.executemany("UPDATE bons SET reise_id=? WHERE id=?", [(rid, r["id"]) for r in t])
        for a in alte:
            if a["id"] not in benutzt:
                c.execute("DELETE FROM reisen WHERE id=?", (a["id"],))
    return len(teile)


def orte_und_reisen():
    _sicher(orte_nachtragen)
    _sicher(reisen_erkennen)


@app.get("/api/reisen")
def reisen_liste():
    rows = store.q("""SELECT r.id, r.name, r.von, r.bis, r.name_von_dir, COUNT(b.id) bons, SUM(b.summe) summe,
                      GROUP_CONCAT(DISTINCT b.land) laender
                      FROM reisen r JOIN bons b ON b.reise_id=r.id GROUP BY r.id ORDER BY r.von DESC""")
    for r in rows:
        r["summe"] = round(r["summe"] or 0, 2)
        r["laender"] = [x for x in (r["laender"] or "").split(",") if x]
    return jsonify(rows)


@app.get("/api/reisen/<int:rid>")
def reise(rid):
    r = store.one("SELECT * FROM reisen WHERE id=?", (rid,))
    if not r:
        return jsonify({"error": "Reise nicht gefunden"}), 404
    orte_ = store.q("""SELECT COALESCE(NULLIF(ort,''),'?') ort, land, COUNT(*) bons, SUM(summe) summe FROM bons
                       WHERE reise_id=? GROUP BY ort, land ORDER BY summe DESC""", (rid,))
    kat = store.q("""SELECT ober(COALESCE(pr.warengruppe,'Sonstiges')) gruppe, SUM(p.preis) summe FROM positionen p
                     JOIN bons b ON b.id=p.bon_id LEFT JOIN produkte pr ON pr.key=p.produkt_key
                     WHERE b.reise_id=? AND p.art='artikel' GROUP BY gruppe ORDER BY summe DESC""", (rid,))
    return jsonify({**r, "orte": orte_, "kategorien": kat,
                    "summe": round(sum(o["summe"] or 0 for o in orte_), 2)})


@app.post("/api/reisen/<int:rid>")
def reise_umbenennen(rid):
    name = str((request.get_json(silent=True) or {}).get("name") or "").strip()[:60]
    if not name:
        return jsonify({"error": "Bitte einen Namen angeben"}), 400
    with store.tx() as c:
        c.execute("UPDATE reisen SET name=?, name_von_dir=1 WHERE id=?", (name, rid))
    return jsonify({"ok": True})


def doppelte_ergaenzen():
    """Bons mit ⚠: doppelt gedruckte Zeilen, die die KI nur einmal übernommen hat, nachtragen."""
    for b in store.q("SELECT id, summe, message_id FROM bons WHERE pruefen=1"):
        if str(b["message_id"]).startswith("foto:"):
            continue
        try:
            pos = store.q("SELECT * FROM positionen WHERE bon_id=? ORDER BY id", (b["id"],))
            neu = fehlende_doppelte(zeilen(erfasser.original(b["id"])), pos, b["summe"])
        except Exception as err:
            logging.info("Bon %s nicht ergänzt: %s", b["id"], err)
            continue
        if not neu:
            continue
        with store.tx() as c:
            for p in neu:
                c.execute("INSERT INTO positionen(bon_id,name,produkt,produkt_key,menge,einheit,einzelpreis,preis,art) "
                          "VALUES(?,?,?,?,?,?,?,?,?)", (b["id"], p["name"], p["produkt"], p["produkt_key"], p["menge"],
                                                         p["einheit"], p["einzelpreis"], p["preis"], p["art"]))
            c.execute("UPDATE bons SET positionen_summe=(SELECT ROUND(SUM(preis),2) FROM positionen WHERE bon_id=?), "
                      "pruefen=0 WHERE id=?", (b["id"], b["id"]))
        logging.info("Bon %s: %d doppelte Zeile(n) nachgetragen", b["id"], len(neu))


# --- Status ---------------------------------------------------------------------------
@app.get("/api/status")
def status():
    u = store.get("usage", {"input": 0, "output": 0})
    return jsonify({
        "erfasser": erfasser.status,
        "bons": store.one("SELECT COUNT(*) n FROM bons")["n"],
        "pruefen": store.one("SELECT COUNT(*) n FROM bons WHERE pruefen=1")["n"],
        "ohne_bon": store.one("SELECT COUNT(*) n FROM gesehen WHERE ergebnis='kein_bon'")["n"],
        "fehler": store.one("SELECT COUNT(*) n FROM gesehen WHERE ergebnis LIKE 'fehler%'")["n"],
        "kosten_usd": round(u["input"] / 1e6 * 0.10 + u["output"] / 1e6 * 0.50, 3),
        "laeden": [r["laden"] for r in store.q("SELECT DISTINCT laden FROM bons ORDER BY laden")],
        "laeden_vorschlag": LAEDEN,
        "eingang": fotos.anzahl() + zahlungen.anzahl(),
        "applepay": {"empfang": zahlungen.verbunden_ws, "letzte": zahlungen.letztes_ereignis,
                     "anzahl": store.one("SELECT COUNT(*) n FROM zahlungen")["n"]},
        "laeden_mail": sorted(zahlungen.mail_laeden),
        "warengruppen": WARENGRUPPEN,
        "kategorien": KATEGORIEN,
        "ki": bool(erfasser.api_key),
    })


@app.post("/api/sync")
def sync():
    threading.Thread(target=erfasser.lauf, daemon=True).start()
    return jsonify({"ok": True})


# --- Übersicht ----------------------------------------------------------------
@app.get("/api/uebersicht")
def uebersicht():
    lf, lp = laden_filter()
    art = request.args.get("raster", "monat")
    heute = date.today()
    if art == "woche":
        start = heute - timedelta(days=heute.weekday()) - timedelta(weeks=11)
        rows = store.q(f"SELECT b.datum, b.summe FROM bons b WHERE b.datum>=? {lf}", (start.isoformat(), *lp))
        buckets = {}
        for i in range(12):
            d = start + timedelta(weeks=i)
            buckets[d.isoformat()] = {"label": f"KW {d.isocalendar()[1]}", "von": d.isoformat(),
                                      "bis": (d + timedelta(days=6)).isoformat(), "summe": 0.0, "anzahl": 0}
        for r in rows:
            d = date.fromisoformat(r["datum"])
            k = (d - timedelta(days=d.weekday())).isoformat()
            if k in buckets:
                buckets[k]["summe"] += r["summe"] or 0
                buckets[k]["anzahl"] += 1
    else:
        y, m = heute.year, heute.month
        keys = []
        for _ in range(12):
            keys.append(f"{y:04d}-{m:02d}")
            m -= 1
            if m == 0:
                y, m = y - 1, 12
        keys.reverse()
        names = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"]
        def monatsende(k):
            y2, m2 = int(k[:4]), int(k[5:])
            return (date(y2 + (m2 == 12), m2 % 12 + 1, 1) - timedelta(days=1)).isoformat()
        buckets = {k: {"label": f"{names[int(k[5:]) - 1]} {k[2:4]}", "langname": f"{['Januar','Februar','März','April','Mai','Juni','Juli','August','September','Oktober','November','Dezember'][int(k[5:]) - 1]} {k[:4]}",
                       "von": k + "-01", "bis": monatsende(k), "summe": 0.0, "anzahl": 0} for k in keys}
        for r in store.q(f"SELECT b.datum, b.summe FROM bons b WHERE b.datum>=? {lf}", (keys[0] + "-01", *lp)):
            k = r["datum"][:7]
            if k in buckets:
                buckets[k]["summe"] += r["summe"] or 0
                buckets[k]["anzahl"] += 1
    # Gruppen je Balken: die 7 größten (über die ganze Zeit, damit die Farben stabil bleiben)
    gx = gruppen_ausdruck()
    top = [r["gruppe"] for r in store.q(f"""
        SELECT {gx} gruppe, SUM(p.preis) s FROM positionen p
        JOIN bons b ON b.id=p.bon_id LEFT JOIN produkte pr ON pr.key=p.produkt_key
        WHERE p.art='artikel' AND {gx}<>'Sonstiges' {lf}
        GROUP BY gruppe ORDER BY s DESC LIMIT 7""", tuple(lp))]
    erster = min(v["von"] for v in buckets.values())
    for r in store.q(f"""
        SELECT b.datum, {gx} gruppe, SUM(p.preis) s FROM positionen p
        JOIN bons b ON b.id=p.bon_id LEFT JOIN produkte pr ON pr.key=p.produkt_key
        WHERE p.art='artikel' AND b.datum>=? {lf} GROUP BY b.datum, gruppe""", (erster, *lp)):
        if r["gruppe"] not in top:
            continue
        d = date.fromisoformat(r["datum"])
        k = (d - timedelta(days=d.weekday())).isoformat() if art == "woche" else r["datum"][:7]
        if k in buckets:
            g = buckets[k].setdefault("gruppen", {})
            g[r["gruppe"]] = g.get(r["gruppe"], 0) + (r["s"] or 0)
    reihe = []
    for v in buckets.values():
        g = {k: round(x, 2) for k, x in v.get("gruppen", {}).items()}
        rest = round(v["summe"] - sum(g.values()), 2)  # andere Gruppen, Pfand, Rabatte
        reihe.append({**v, "summe": round(v["summe"], 2), "gruppen": g, "uebrige": max(0, rest)})

    monat = heute.replace(day=1)
    vormonat_ende = monat - timedelta(days=1)
    vormonat = vormonat_ende.replace(day=1)
    tag_im_monat = heute.day
    # Fair vergleichen: Vormonat bis zum gleichen Tag
    vergleich_ende = vormonat.replace(day=min(tag_im_monat, vormonat_ende.day))

    def summe(von, bis):
        r = store.one(f"SELECT COALESCE(SUM(b.summe),0) s, COUNT(*) n FROM bons b WHERE b.datum>=? AND b.datum<=? {lf}",
                      (von.isoformat(), bis.isoformat(), *lp))
        return round(r["s"], 2), r["n"]

    akt, n_akt = summe(monat, heute)
    vor_bis_heute, _ = summe(vormonat, vergleich_ende)
    vor_ganz, n_vor = summe(vormonat, vormonat_ende)
    schnitt = store.one(f"SELECT AVG(b.summe) a FROM bons b WHERE b.datum>=? {lf}",
                        ((heute - timedelta(days=90)).isoformat(), *lp))["a"]
    return jsonify({
        "reihe": reihe, "top": top,
        "monat": {"summe": akt, "einkaeufe": n_akt, "vormonat_bis_heute": vor_bis_heute,
                  "vormonat": vor_ganz, "einkaeufe_vormonat": n_vor},
        "schnitt_einkauf": round(schnitt or 0, 2),
    })


# --- Warengruppen --------------------------------------------------------------------
def gruppen_ausdruck() -> str:
    """?ebene=ober fasst Warengruppen zu Oberkategorien (Lebensmittel, Tanken & Auto …) zusammen."""
    g = "COALESCE(pr.warengruppe, 'Sonstiges')"
    return f"ober({g})" if request.args.get("ebene") == "ober" else g


@app.get("/api/warengruppen")
def warengruppen():
    von, bis = zeitraum()
    lf, lp = laden_filter()
    gx = gruppen_ausdruck()
    rows = store.q(f"""
        SELECT {gx} gruppe, SUM(p.preis) summe, COUNT(*) anzahl
        FROM positionen p JOIN bons b ON b.id=p.bon_id LEFT JOIN produkte pr ON pr.key=p.produkt_key
        WHERE p.art='artikel' AND b.datum>=? AND b.datum<=? {lf}
        GROUP BY gruppe ORDER BY summe DESC""", (von, bis, *lp))
    extra = store.q(f"""SELECT p.art, SUM(p.preis) summe FROM positionen p JOIN bons b ON b.id=p.bon_id
        WHERE p.art<>'artikel' AND b.datum>=? AND b.datum<=? {lf} GROUP BY p.art""", (von, bis, *lp))
    return jsonify({"von": von, "bis": bis,
                    "gruppen": [{**r, "summe": round(r["summe"] or 0, 2)} for r in rows],
                    "extra": {r["art"]: round(r["summe"] or 0, 2) for r in extra}})


# --- Produkte ---------------------------------------------------------------------------
@app.get("/api/produkte")
def produkte():
    von, bis = zeitraum()
    lf, lp = laden_filter()
    where, params = "", []
    if request.args.get("gruppe"):
        where += " AND COALESCE(pr.warengruppe,'Sonstiges')=?"
        params.append(request.args["gruppe"])
    if request.args.get("q"):
        where += " AND (p.produkt LIKE ? OR p.name LIKE ?)"
        params += [f"%{request.args['q']}%"] * 2
    rows = store.q(f"""
        SELECT p.produkt_key key, COALESCE(pr.name, MAX(p.produkt)) name,
               COALESCE(pr.warengruppe,'Sonstiges') gruppe, COALESCE(pr.von_dir,0) von_dir,
               COUNT(DISTINCT p.bon_id) kaeufe, SUM(p.menge) menge, MAX(p.einheit) einheit, SUM(p.preis) summe, MAX(b.datum) zuletzt
        FROM positionen p JOIN bons b ON b.id=p.bon_id LEFT JOIN produkte pr ON pr.key=p.produkt_key
        WHERE p.art='artikel' AND b.datum>=? AND b.datum<=? {lf} {where}
        GROUP BY p.produkt_key""", (von, bis, *lp, *params))
    # Preisentwicklung über die ganze Zeit (Einzelpreis: erster und letzter Kauf)
    preise = {}
    for r in store.q("""SELECT p.produkt_key key, p.einzelpreis ep, b.datum FROM positionen p JOIN bons b ON b.id=p.bon_id
                        WHERE p.art='artikel' AND p.einzelpreis IS NOT NULL ORDER BY b.datum"""):
        e = preise.setdefault(r["key"], {"erster": r["ep"], "erster_datum": r["datum"]})
        e["letzter"], e["letzter_datum"] = r["ep"], r["datum"]
    out = []
    for r in rows:
        p = preise.get(r["key"], {})
        aend = None
        if p.get("erster") and p.get("letzter") and p["erster_datum"] != p["letzter_datum"]:
            aend = round((p["letzter"] - p["erster"]) / p["erster"] * 100, 1)
        out.append({**r, "summe": round(r["summe"] or 0, 2), "menge": round(r["menge"] or 0, 3),
                    "preis_aktuell": p.get("letzter"), "preis_erster": p.get("erster"),
                    "preis_seit": p.get("erster_datum"), "preis_aenderung": aend})
    sort = request.args.get("sort", "summe")
    key = {"summe": lambda x: -x["summe"], "kaeufe": lambda x: -x["kaeufe"],
           "preis": lambda x: -(x["preis_aenderung"] if x["preis_aenderung"] is not None else -999),
           "name": lambda x: x["name"].lower()}.get(sort, lambda x: -x["summe"])
    out.sort(key=key)
    return jsonify(out[:500])


@app.get("/api/produkt")
def produkt():
    key = request.args.get("key", "")
    info = store.one("SELECT * FROM produkte WHERE key=?", (key,)) or {"key": key, "name": key, "warengruppe": "Sonstiges"}
    kaeufe = store.q("""SELECT b.id bon_id, p.id pos_id, b.datum, b.laden, b.filiale, p.name, p.menge, p.einheit, p.einzelpreis, p.preis
                        FROM positionen p JOIN bons b ON b.id=p.bon_id
                        WHERE p.produkt_key=? AND p.art='artikel' ORDER BY b.datum""", (key,))
    von, bis = zeitraum()
    im = [k for k in kaeufe if von <= k["datum"] <= bis]
    for k in kaeufe:
        k["im_zeitraum"] = von <= k["datum"] <= bis
    zusammen = lambda ks: {"kaeufe": len({k["bon_id"] for k in ks}), "menge": round(sum(k["menge"] or 0 for k in ks), 3),
                           "summe": round(sum(k["preis"] or 0 for k in ks), 2)}
    return jsonify({"info": info, "kaeufe": kaeufe, "zeitraum": {"von": von, "bis": bis, **zusammen(im)},
                    "gesamt": {**zusammen(kaeufe), "seit": kaeufe[0]["datum"] if kaeufe else None}})


@app.post("/api/produkt")
def produkt_aendern():
    _sensor_wecken()
    body = request.get_json(force=True) or {}
    key = produkt_key(body.get("key", ""))
    if "produktgruppe" in body:
        pg = str(body.get("produktgruppe") or "").strip()[:40]
        with store.tx() as c:
            c.execute("INSERT INTO produkte(key,name,warengruppe,produktgruppe,pg_von_dir) VALUES(?,?,'Sonstiges',?,1) "
                      "ON CONFLICT(key) DO UPDATE SET produktgruppe=excluded.produktgruppe, pg_von_dir=1",
                      (key, body.get("name") or key, pg))
        return jsonify({"ok": True})
    gruppe = body.get("warengruppe")
    if gruppe not in WARENGRUPPEN:
        return jsonify({"error": "Unbekannte Warengruppe"}), 400
    with store.tx() as c:
        c.execute("INSERT INTO produkte(key,name,warengruppe,von_dir) VALUES(?,?,?,1) "
                  "ON CONFLICT(key) DO UPDATE SET warengruppe=excluded.warengruppe, von_dir=1",
                  (key, body.get("name") or key, gruppe))
    return jsonify({"ok": True})


# --- Bons -----------------------------------------------------------------------------
@app.get("/api/bons")
def bons():
    von, bis = zeitraum()
    lf, lp = laden_filter()
    where, params = f"b.datum>=? AND b.datum<=? {lf}", [von, bis, *lp]
    if request.args.get("reise"):
        where, params = "b.reise_id=?", [int(request.args["reise"])]
    woerter = [w for w in (request.args.get("q") or "").split() if w][:6]
    if woerter:
        # Suche über alle Zeit: jedes Wort muss irgendwo passen – Laden, Adresse, Ort, Land, Reise, Artikel, Produktgruppe
        where, params = ("1=1" if not request.args.get("reise") else where), (params if request.args.get("reise") else [])
        for w in woerter:
            like = f"%{w}%"
            where += """ AND (b.laden LIKE ? OR b.filiale LIKE ? OR b.ort LIKE ? OR b.land LIKE ?
                         OR EXISTS (SELECT 1 FROM reisen r WHERE r.id=b.reise_id AND r.name LIKE ?)
                         OR EXISTS (SELECT 1 FROM positionen p LEFT JOIN produkte pr ON pr.key=p.produkt_key
                                    WHERE p.bon_id=b.id AND (p.produkt LIKE ? OR p.name LIKE ? OR pr.produktgruppe LIKE ?)))"""
            params += [like] * 8
    rows = store.q(f"""SELECT b.*, (SELECT COUNT(*) FROM positionen p WHERE p.bon_id=b.id AND p.art='artikel') artikel,
                       (SELECT name FROM reisen r WHERE r.id=b.reise_id) reise
                       FROM bons b WHERE {where} ORDER BY b.datum DESC, b.uhrzeit DESC LIMIT 500""", tuple(params))
    if woerter:
        for b in rows:
            b["treffer"] = [dict(x) for x in store.q(
                f"""SELECT p.produkt, p.preis FROM positionen p LEFT JOIN produkte pr ON pr.key=p.produkt_key
                    WHERE p.bon_id=? AND ({" OR ".join(["p.produkt LIKE ? OR p.name LIKE ? OR pr.produktgruppe LIKE ?"] * len(woerter))})
                    LIMIT 5""", (b["id"], *[f"%{w}%" for w in woerter for _ in range(3)]))]
    return jsonify(rows)


@app.get("/api/bons/<int:bon_id>")
def bon(bon_id):
    b = store.one("SELECT * FROM bons WHERE id=?", (bon_id,))
    if not b:
        return jsonify({"error": "Nicht gefunden"}), 404
    b["positionen"] = store.q("""SELECT p.*, COALESCE(pr.warengruppe,'Sonstiges') gruppe FROM positionen p
                                 LEFT JOIN produkte pr ON pr.key=p.produkt_key WHERE p.bon_id=? ORDER BY p.id""", (bon_id,))
    b["zahlung"] = zahlungen.zu_bon(bon_id)
    return jsonify(b)


# --- Bon per Foto ------------------------------------------------------------------
@app.post("/api/eingang")
def eingang_neu():
    try:
        vorschau = request.files.get("vorschau")
        entwurf = fotos.einreichen([f.read() for f in request.files.getlist("bild")],
                                   [f.read() for f in request.files.getlist("teil")],
                                   vorschau.read() if vorschau else None)
    except ValueError as err:
        return jsonify({"error": str(err)}), 400
    _sensor_wecken()
    return jsonify({"ok": True, "id": entwurf})


@app.get("/api/eingang")
def eingang_liste():
    liste = fotos.liste()
    for z in zahlungen.liste():
        liste.append({**z, "typ": "zahlung", "zid": z["id"], "id": f"z{z['id']}", "eingang": z["zeit"],
                      "status": "wartet_mail" if z["status"] == "wartet_mail" else "zahlung"})
    return jsonify(sorted(liste, key=lambda x: x["eingang"] or "", reverse=True))


# --- Apple-Pay-Zahlungen --------------------------------------------------------------
@app.post("/api/zahlungen/<int:zid>/ok")
def zahlung_ok(zid):
    body = request.get_json(silent=True) or {}
    try:
        bon_id = zahlungen.ok(zid, body.get("laden"), body.get("warengruppe"))
    except ValueError as err:
        return jsonify({"error": str(err)}), 400
    _sensor_wecken()
    return jsonify({"ok": True, "id": bon_id})


@app.post("/api/zahlungen/<int:zid>/verwerfen")
def zahlung_verwerfen(zid):
    try:
        zahlungen.verwerfen(zid)
    except ValueError as err:
        return jsonify({"error": str(err)}), 400
    _sensor_wecken()
    return jsonify({"ok": True})


@app.get("/api/eingang/<entwurf>")
def eingang_eintrag(entwurf):
    try:
        return jsonify(fotos.entwurf(entwurf))
    except ValueError as err:
        return jsonify({"error": str(err)}), 400


@app.get("/api/eingang/<entwurf>/bild/<name>.jpg")
def eingang_bild(entwurf, name):
    try:
        return send_file(fotos.bild(entwurf, name), mimetype="image/jpeg")
    except ValueError:
        abort(404)


@app.post("/api/eingang/<entwurf>/ok")
def eingang_ok(entwurf):
    try:
        bon_id = fotos.ok(entwurf)
    except ValueError as err:
        return jsonify({"error": str(err)}), 400
    _sicher(zahlungen.abgleich)
    _sensor_wecken()
    produktgruppen_im_hintergrund()
    return jsonify({"ok": True, "id": bon_id})


@app.post("/api/eingang/<entwurf>/nochmal")
def eingang_nochmal(entwurf):
    try:
        fotos.nochmal(entwurf)
    except ValueError as err:
        return jsonify({"error": str(err)}), 400
    return jsonify({"ok": True})


@app.post("/api/foto/<entwurf>/speichern")
def foto_speichern(entwurf):
    try:
        bon_id = fotos.speichern(entwurf, (request.get_json(silent=True) or {}).get("bon") or {})
    except ValueError as err:
        return jsonify({"error": str(err)}), 400
    _sicher(zahlungen.abgleich)
    _sensor_wecken()
    produktgruppen_im_hintergrund()
    return jsonify({"ok": True, "id": bon_id})


@app.post("/api/foto/<entwurf>/verwerfen")
def foto_verwerfen(entwurf):
    try:
        fotos.verwerfen(entwurf)
    except ValueError:
        pass
    _sensor_wecken()
    return jsonify({"ok": True})


@app.delete("/api/bons/<int:bon_id>")
def bon_loeschen(bon_id):
    try:
        b = store.one("SELECT message_id FROM bons WHERE id=?", (bon_id,))
        if b and str(b["message_id"]).startswith("applepay:"):
            with store.tx() as c:
                c.execute("DELETE FROM positionen WHERE bon_id=?", (bon_id,))
                c.execute("DELETE FROM bons WHERE id=?", (bon_id,))
                c.execute("UPDATE zahlungen SET status='verworfen', bon_id=NULL WHERE bon_id=? AND status='uebernommen'", (bon_id,))
        else:
            fotos.loeschen(bon_id)
    except ValueError as err:
        return jsonify({"error": str(err)}), 400
    _sensor_wecken()
    return jsonify({"ok": True})


# --- Original-Beleg -----------------------------------------------------------------
@app.get("/api/bons/<int:bon_id>/original")
def original_info(bon_id):
    try:
        pfad = erfasser.original(bon_id)
        seiten = len(PdfReader(str(pfad)).pages)
    except Exception as err:
        return jsonify({"error": str(err)}), 400
    return jsonify({"seiten": seiten})


@app.get("/api/bons/<int:bon_id>/markierung")
def markierung(bon_id):
    """Wo steht eine Position auf dem Original? Rahmen als Anteil der Seite."""
    try:
        pos_id = int(request.args.get("pos", "0"))
        b = store.one("SELECT message_id FROM bons WHERE id=?", (bon_id,))
        if not b or str(b["message_id"]).startswith("foto:"):
            return jsonify([])  # Fotos haben keine Textpositionen
        positionen = store.q("SELECT id, name, preis, menge FROM positionen WHERE bon_id=? ORDER BY id", (bon_id,))
        return jsonify(finden(zeilen(erfasser.original(bon_id)), positionen, pos_id))
    except Exception as err:
        logging.warning("Markierung Bon %s: %s", bon_id, err)
        return jsonify([])


@app.get("/api/bons/<int:bon_id>/original.pdf")
def original_pdf(bon_id):
    try:
        pfad = erfasser.original(bon_id)
    except Exception as err:
        return jsonify({"error": str(err)}), 400
    return send_file(pfad, mimetype="application/pdf", download_name=f"Kassenbon_{bon_id}.pdf")


@app.get("/api/bons/<int:bon_id>/seite/<int:nr>.png")
def original_bild(bon_id, nr):
    try:
        pfad = erfasser.original(bon_id)
    except Exception as err:
        return jsonify({"error": str(err)}), 400
    bild = pfad.with_name(f"{bon_id}-{nr}-s.png")  # -s: mit Schrift erzeugt
    if not bild.exists():
        ziel = str(bild.with_suffix(""))
        subprocess.run(["pdftoppm", "-png", "-r", "150", "-f", str(nr), "-l", str(nr), "-singlefile", str(pfad), ziel],
                       check=True, timeout=60)
    resp = send_file(bild, mimetype="image/png")
    resp.headers["Cache-Control"] = "no-cache"
    return resp


if __name__ == "__main__":
    from sensor import Sensor
    sensor = Sensor(app)

    def nach_lauf():
        try:
            doppelte_ergaenzen()
        except Exception:
            logging.exception("Ergänzen fehlgeschlagen")
        try:
            sonstiges_einsortieren(einmalig="einsortiert_0_7_1")  # neue Warengruppen seit 0.7.0
        except Exception:
            logging.exception("Einsortieren fehlgeschlagen")
        _sicher(produktgruppen_zuordnen)
        _sicher(zahlungen.abgleich)
        orte_und_reisen()
        sensor.wake.set()
    erfasser.nach_lauf = nach_lauf
    SENSOR_WECKEN.append(sensor.wake.set)
    fotos.nach_lesen = sensor.wake.set
    zahlungen.nach_aenderung = sensor.wake.set
    sensor.start()
    zahlungen.start()
    erfasser.start()
    fotos.start()
    serve(app, host="0.0.0.0", port=8099, threads=6)
