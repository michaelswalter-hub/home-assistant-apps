"""Wo steht eine Position auf dem Bon? Zeilen mit Koordinaten aus dem PDF (pdftotext -bbox) und Abgleich mit der Position."""
from __future__ import annotations

import html
import re
import subprocess
from pathlib import Path

WORT = re.compile(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*?)</word>')
SEITE = re.compile(r'<page width="([\d.]+)" height="([\d.]+)">')
MENGE = re.compile(r"^\s*-?\d+([,.]\d+)?\s*(x|kg|stk|st)\b", re.I)


def zeilen(pdf: Path) -> list[dict]:
    """Alle Textzeilen mit Seite (1…) und Rahmen als Anteil der Seite (0…1)."""
    out = subprocess.run(["pdftotext", "-bbox", str(pdf), "-"], capture_output=True, text=True, timeout=30).stdout
    ergebnis = []
    for nr, teil in enumerate(out.split("<page ")[1:], start=1):
        m = SEITE.search("<page " + teil)
        if not m:
            continue
        w, h = float(m.group(1)), float(m.group(2))
        woerter = sorted(((float(a), float(b), float(c), float(d), html.unescape(t)) for a, b, c, d, t in WORT.findall(teil)),
                         key=lambda x: (round(x[1]), x[0]))
        reihe: list = []
        for wort in woerter:
            if reihe and abs(wort[1] - reihe[-1][1]) > 2.0:
                ergebnis.append(_zeile(nr, reihe, w, h))
                reihe = []
            reihe.append(wort)
        if reihe:
            ergebnis.append(_zeile(nr, reihe, w, h))
    return ergebnis


def _zeile(seite, woerter, w, h) -> dict:
    woerter = sorted(woerter, key=lambda x: x[0])
    return {"seite": seite, "text": " ".join(x[4] for x in woerter),
            "x0": min(x[0] for x in woerter) / w, "y0": min(x[1] for x in woerter) / h,
            "x1": max(x[2] for x in woerter) / w, "y1": max(x[3] for x in woerter) / h}


def _norm(t: str) -> str:
    return re.sub(r"[^0-9A-ZÄÖÜ]", "", (t or "").upper())


def _preis_text(v) -> set[str]:
    if v is None:
        return set()
    a = f"{abs(float(v)):.2f}"
    return {a, a.replace(".", ",")}


def finden(alle: list[dict], positionen: list[dict], pos_id: int) -> list[dict]:
    """Rahmen der Zeile(n) einer Position. Gleiche Artikel auf einem Bon werden der Reihe nach zugeordnet."""
    ziel = next((p for p in positionen if p["id"] == pos_id), None)
    if not ziel or not alle:
        return []
    name = _norm(ziel.get("name"))[:18]
    preise = _preis_text(ziel.get("preis"))
    if not name:
        return []

    def punkte(z):
        t = _norm(z["text"])
        p = 0
        if name and name in t:
            p += 3 if t.startswith(name) else 2
        elif name[:8] and name[:8] in t:
            p += 1
        betraege = re.findall(r"-?\d+[,.]\d{2}", z["text"])
        if betraege and betraege[-1].lstrip("-") in preise:  # Zeilenbetrag steht hinten
            p += 2
        return p

    # Zuerst Zeilen mit passendem Namen UND Preis; bei gleichen Artikeln zum gleichen Preis das n-te Vorkommen
    gleich_preis = [p for p in positionen if _norm(p.get("name"))[:18] == name and _preis_text(p.get("preis")) == preise]
    nr = next(i for i, p in enumerate(gleich_preis) if p["id"] == pos_id)
    kandidaten = [i for i, z in enumerate(alle) if punkte(z) >= 4]
    if kandidaten:
        return _mit_menge(alle, kandidaten[min(nr, len(kandidaten) - 1)], ziel)
    gleiche = [p for p in positionen if _norm(p.get("name"))[:18] == name]
    nr = next(i for i, p in enumerate(gleiche) if p["id"] == pos_id)
    kandidaten = [i for i, z in enumerate(alle) if punkte(z) >= 3]
    if not kandidaten:
        kandidaten = [i for i, z in enumerate(alle) if punkte(z) >= 2]
    if not kandidaten:
        return []
    return _mit_menge(alle, kandidaten[min(nr, len(kandidaten) - 1)], ziel)


def _mit_menge(alle: list[dict], i: int, ziel: dict) -> list[dict]:
    treffer = [alle[i]]
    # Mengenzeile („2 x 0,89“, „0,512 kg x …“) direkt darüber oder darunter mit markieren
    if (ziel.get("menge") or 1) != 1:
        for j in (i - 1, i + 1):
            if 0 <= j < len(alle) and alle[j]["seite"] == alle[i]["seite"] and MENGE.match(alle[j]["text"]) \
                    and abs(alle[j]["y0"] - alle[i]["y0"]) < 0.03:
                treffer.append(alle[j])
                break
    return [{k: round(v, 4) if isinstance(v, float) else v for k, v in z.items()} for z in treffer]


def fehlende_doppelte(alle: list[dict], positionen: list[dict], summe: float | None) -> list[dict]:
    """Steht ein Artikel öfter auf dem Bon als erfasst (z. B. zwei gleiche Zeilen „… x 4  11,96“)
    und gleicht genau das die Differenz zur Summe aus, liefert dies die fehlenden Positionen."""
    if summe is None:
        return []
    diff = round(float(summe) - sum(float(p.get("preis") or 0) for p in positionen), 2)
    if diff <= 0.009:
        return []
    fehlend = []
    gesehen = set()
    for p in positionen:
        name, preise = _norm(p.get("name"))[:18], _preis_text(p.get("preis"))
        if not name or not preise or (name, frozenset(preise)) in gesehen:
            continue
        gesehen.add((name, frozenset(preise)))
        auf_bon = 0
        for z in alle:
            betraege = re.findall(r"-?\d+[,.]\d{2}", z["text"])
            if name in _norm(z["text"]) and betraege and betraege[-1].lstrip("-") in preise:
                auf_bon += 1
        erfasst = sum(1 for q in positionen if _norm(q.get("name"))[:18] == name and _preis_text(q.get("preis")) == preise)
        fehlend += [p] * max(0, auf_bon - erfasst)
    if fehlend and abs(round(sum(float(p["preis"]) for p in fehlend), 2) - diff) <= 0.01:
        return fehlend
    return []
