"use strict";

const $ = (id) => document.getElementById(id);
const api = (p) => `api/${p}`;
const state = { auswahl: null, tab: "uebersicht", zeitraum: "monat", raster: "monat", laden: "", sort: "summe", q: "", gruppe: "", status: null };
const ZEITRAEUME = [["monat", "Dieser Monat"], ["vormonat", "Letzter Monat"], ["3monate", "3 Monate"], ["jahr", "12 Monate"], ["alles", "Alles"]];

function esc(t) {
  return String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
const eur = (v) => (v ?? 0).toLocaleString("de-DE", { style: "currency", currency: "EUR" });
const eur0 = (v) => (v ?? 0).toLocaleString("de-DE", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const datum = (iso) => iso ? new Date(iso + "T12:00").toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit" }) : "";
const pct = (v) => (v > 0 ? "+" : "") + v.toLocaleString("de-DE", { maximumFractionDigits: 1 }) + " %";

async function get(path) {
  const r = await fetch(api(path));
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `Fehler ${r.status}`);
  return d;
}
async function post(path, body) {
  const r = await fetch(api(path), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `Fehler ${r.status}`);
  return d;
}
function params(extra = {}) {
  const vb = state.tab === "produkte" && state.zeitraumVonBis && !extra.von ? state.zeitraumVonBis : {};
  const p = new URLSearchParams({ zeitraum: state.zeitraum, ...vb, ...extra });
  if (state.laden) p.set("laden", state.laden);
  return p.toString();
}

// --- Tooltip -----------------------------------------------------------------
function showTip(html, x, y) {
  const t = $("tooltip");
  t.innerHTML = html;
  t.hidden = false;
  const r = t.getBoundingClientRect();
  t.style.left = Math.max(8, Math.min(window.innerWidth - r.width - 8, x - r.width / 2)) + "px";
  t.style.top = Math.max(8, y - r.height - 12) + "px";
}
function hideTip() { $("tooltip").hidden = true; }

// --- Diagramme (eine Farbe, eine Größe) ----------------------------------------
function niceScale(v, ticks = 4) {
  if (v <= 0) return { max: 10, step: 2.5 };
  const raw = v / ticks, e = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * e).find((m) => m >= raw);
  return { max: Math.ceil(v / step) * step, step };
}

function barChart(el, data, onClick) {
  el._redraw = () => barChart(el, data, onClick);
  const W = Math.max(280, el.clientWidth || 640), H = 200, L = 44, R = 18, T = 10, B = 24;
  const { max, step } = niceScale(Math.max(...data.map((d) => d.value), 1));
  const pw = (W - L - R) / data.length, bw = Math.min(36, pw * 0.62);
  const y = (v) => T + (H - T - B) * (1 - v / max);
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" style="height:${H}px">`;
  for (let v = 0; v <= max + 1e-9; v += step) {
    s += `<line class="gridline" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`;
    s += `<text class="axis" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${eur0(v)}</text>`;
  }
  data.forEach((d, i) => {
    const cx = L + pw * i + pw / 2, h = Math.max(0, y(0) - y(d.value)), r = Math.min(4, bw / 2, h);
    const x0 = cx - bw / 2, top = y(d.value);
    if (h > 0) {
      s += `<path class="mark${d.dim ? " dim" : ""}" d="M${x0},${y(0)} V${top + r} Q${x0},${top} ${x0 + r},${top} H${x0 + bw - r} Q${x0 + bw},${top} ${x0 + bw},${top + r} V${y(0)} Z"/>`;
    }
    const every = Math.ceil(data.length / Math.max(1, Math.floor((W - L) / 46)));
    if ((data.length - 1 - i) % every === 0) {
      s += `<text class="axis" x="${cx}" y="${H - 6}" text-anchor="middle">${esc(d.label)}</text>`;
    }
    s += `<rect class="hit" data-i="${i}" x="${L + pw * i}" y="${T}" width="${pw}" height="${H - T - B}"/>`;
  });
  el.innerHTML = s + "</svg>";
  const svg = el.querySelector("svg");
  svg.addEventListener("pointermove", (e) => {
    const hit = e.target.closest(".hit");
    if (!hit) { hideTip(); return; }
    const d = data[hit.dataset.i];
    showTip(d.tip, e.clientX, e.clientY);
  });
  svg.addEventListener("pointerleave", hideTip);
  if (onClick) svg.addEventListener("click", (e) => { const h = e.target.closest(".hit"); if (h) onClick(data[h.dataset.i]); });
}

const SLOTS = 7;
function stackedChart(el, reihe, top, gewaehlt, onPick) {
  el._redraw = () => stackedChart(el, reihe, top, gewaehlt, onPick);
  const W = Math.max(280, el.clientWidth || 640), H = 220, L = 50, R = 18, T = 10, B = 24, GAP = 2;
  const { max, step } = niceScale(Math.max(...reihe.map((d) => d.summe), 1));
  const pw = (W - L - R) / reihe.length, bw = Math.min(36, pw * 0.62);
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const farbe = (i) => i < 0 ? "var(--s-rest)" : `var(--s${i + 1})`;
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" style="height:${H}px">`;
  for (let v = 0; v <= max + 1e-9; v += step) {
    s += `<line class="gridline" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${eur0(v)}</text>`;
  }
  const every = Math.ceil(reihe.length / Math.max(1, Math.floor((W - L) / 46)));
  reihe.forEach((d, i) => {
    const cx = L + pw * i + pw / 2, x0 = cx - bw / 2;
    const segs = top.map((g, k) => ({ v: d.gruppen[g] || 0, f: farbe(k) })).concat([{ v: d.uebrige || 0, f: farbe(-1) }]).filter((x) => x.v > 0);
    let base = 0;
    segs.forEach((seg, k) => {
      const y1 = y(base), y2 = y(base + seg.v), last = k === segs.length - 1;
      const h = Math.max(0, y1 - y2 - (k ? GAP : 0));  // 2px Lücke zwischen den Segmenten
      const yb = y1 - (k ? GAP : 0), yt = yb - h, r = last ? Math.min(4, bw / 2, h) : 0;
      if (h > 0.5) {
        const blass = gewaehlt !== null && gewaehlt !== undefined ? i !== gewaehlt : d.laeuft;
        s += `<path style="fill:${seg.f}${blass ? ";opacity:.4" : ""}" d="M${x0},${yb} V${yt + r} Q${x0},${yt} ${x0 + r},${yt} H${x0 + bw - r} Q${x0 + bw},${yt} ${x0 + bw},${yt + r} V${yb} Z"/>`;
      }
      base += seg.v;
    });
    if ((reihe.length - 1 - i) % every === 0) s += `<text class="axis" x="${cx}" y="${H - 6}" text-anchor="middle">${esc(d.label)}</text>`;
    s += `<rect class="hit" data-i="${i}" x="${L + pw * i}" y="${T}" width="${pw}" height="${H - T - B}"/>`;
  });
  el.innerHTML = `<div class="legend">${top.map((g, k) => `<span><i style="background:${farbe(k)}"></i>${esc(g)}</span>`).join("")}<span><i style="background:${farbe(-1)}"></i>Übrige, Pfand & Rabatte</span></div>` + s + "</svg>";
  const svg = el.querySelector("svg");
  svg.addEventListener("pointermove", (e) => {
    const h = e.target.closest(".hit");
    svg.querySelectorAll(".hl").forEach((x) => x.remove());
    if (!h) { hideTip(); return; }
    const d = reihe[h.dataset.i];
    const zeilen = top.map((g, k) => [g, d.gruppen[g] || 0, farbe(k)]).concat([["Übrige", d.uebrige || 0, farbe(-1)]])
      .filter((z) => z[1] > 0).sort((a, b) => (a[0] === "Übrige") - (b[0] === "Übrige") || b[1] - a[1]);
    showTip(`<b>${esc(d.label)}${d.laeuft ? " (läuft)" : ""}: ${eur(d.summe)}</b> · ${d.anzahl} Einkäufe
      <div class="tip-rows">${zeilen.map((z) => `<div><i style="background:${z[2]}"></i><span>${esc(z[0])}</span><b>${eur(z[1])}</b></div>`).join("")}</div>`, e.clientX, e.clientY);
  });
  svg.addEventListener("pointerleave", hideTip);
  if (onPick) svg.addEventListener("click", (e) => { const h = e.target.closest(".hit"); if (h) { hideTip(); onPick(Number(h.dataset.i)); } });
}

function lineChart(el, pts) {
  el._redraw = () => lineChart(el, pts);
  const W = Math.max(280, el.clientWidth || 640), H = 180, L = 48, R = 10, T = 12, B = 24;
  const vals = pts.map((p) => p.v);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (lo === hi) { lo = lo * 0.9; hi = hi * 1.1 || 1; }
  const pad = (hi - lo) * 0.15; lo = Math.max(0, lo - pad); hi += pad;
  const t0 = new Date(pts[0].d).getTime(), t1 = new Date(pts[pts.length - 1].d).getTime() || t0 + 1;
  const x = (d) => L + (W - L - R) * (t1 === t0 ? 0.5 : (new Date(d).getTime() - t0) / (t1 - t0));
  const y = (v) => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" style="height:${H}px">`;
  for (let i = 0; i <= 3; i++) {
    const v = lo + ((hi - lo) / 3) * i;
    s += `<line class="gridline" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${eur(v)}</text>`;
  }
  s += `<text class="axis" x="${L}" y="${H - 6}">${datum(pts[0].d)}</text><text class="axis" x="${W - R}" y="${H - 6}" text-anchor="end">${datum(pts[pts.length - 1].d)}</text>`;
  s += `<path class="line" d="${pts.map((p, i) => `${i ? "L" : "M"}${x(p.d)},${y(p.v)}`).join(" ")}"/>`;
  pts.forEach((p, i) => { s += `<circle class="dot" cx="${x(p.d)}" cy="${y(p.v)}" r="4"/><circle class="hit" data-i="${i}" cx="${x(p.d)}" cy="${y(p.v)}" r="14"/>`; });
  el.innerHTML = s + "</svg>";
  const svg = el.querySelector("svg");
  svg.addEventListener("pointermove", (e) => {
    const h = e.target.closest(".hit");
    if (!h) { hideTip(); return; }
    const p = pts[h.dataset.i];
    showTip(`${datum(p.d)}<br><b>${eur(p.v)}</b>${p.extra ? `<br>${esc(p.extra)}` : ""}`, e.clientX, e.clientY);
  });
  svg.addEventListener("pointerleave", hideTip);
}

// --- Status ------------------------------------------------------------------------
let statusTimer = null;
async function loadStatus() {
  try { state.status = await get("status"); } catch (err) { return; }
  const s = state.status, e = s.erfasser, el = $("statusBar");
  const sel = $("ladenSelect");
  if (s.laeden.length > 1 && sel.options.length === 1) {
    sel.innerHTML += s.laeden.map((l) => `<option>${esc(l)}</option>`).join("");
    sel.hidden = false;
  }
  el.className = "status";
  if (!s.ki) {
    el.hidden = false; el.classList.add("error");
    el.textContent = "Kein Claude-API-Schlüssel eingetragen – bitte in Home Assistant unter Einstellungen → Apps → Kassenbons → Konfiguration.";
  } else if (e.zustand === "liest" || e.zustand === "sucht") {
    el.hidden = false;
    const p = e.gesamt ? Math.round((e.fertig / e.gesamt) * 100) : 0;
    el.innerHTML = e.zustand === "sucht" ? "Suche Kassenbons im Postfach …"
      : `Lese Kassenbons … ${e.fertig} von ${e.gesamt}${e.fehler ? ` (${e.fehler} Fehler)` : ""}<div class="bar"><span style="width:${p}%"></span></div>`;
    $("syncButton").classList.add("spin");
  } else if (e.zustand === "fehler") {
    el.hidden = false; el.classList.add("error");
    el.textContent = "⚠ " + e.fehler_text;
    $("syncButton").classList.remove("spin");
  } else {
    el.hidden = s.bons > 0 || e.zustand === "wartet";
    if (!el.hidden) el.textContent = "Noch keine Kassenbons gefunden.";
    $("syncButton").classList.remove("spin");
  }
  clearTimeout(statusTimer);
  const laeuft = e.zustand === "liest" || e.zustand === "sucht" || e.zustand === "wartet";
  statusTimer = setTimeout(async () => { await loadStatus(); if (laeuft) render(); }, laeuft ? 5000 : 60000);
}

// --- Ansichten ---------------------------------------------------------------------
function renderFilters() {
  const z = $("zeitraum");
  z.hidden = state.tab === "uebersicht";
  const vb = state.tab === "produkte" && state.zeitraumVonBis;
  z.innerHTML = (vb ? `<button class="chip active" data-z="${state.zeitraum}">${datum(vb.von)} – ${datum(vb.bis)} ✕</button>` : "") +
    ZEITRAEUME.map(([k, l]) => `<button class="chip${!vb && state.zeitraum === k ? " active" : ""}" data-z="${k}">${l}</button>`).join("");
}

async function renderUebersicht() {
  const u = await get(`uebersicht?raster=${state.raster}${state.laden ? "&laden=" + encodeURIComponent(state.laden) : ""}`);
  let idx = state.auswahl ? u.reihe.findIndex((r) => r.von === state.auswahl.von) : -1;
  if (idx < 0) idx = u.reihe.length - 1;
  let sel = u.reihe[idx];
  if (!state.auswahl && sel.summe === 0 && idx > 0) { idx -= 1; sel = u.reihe[idx]; }  // laufender Zeitraum noch leer
  state.auswahl = { von: sel.von, bis: sel.bis };
  const g = await get(`warengruppen?${params({ von: sel.von, bis: sel.bis })}`);
  const m = u.monat;
  const diff = m.vormonat_bis_heute ? ((m.summe - m.vormonat_bis_heute) / m.vormonat_bis_heute) * 100 : null;
  const farbeVon = (gruppe) => { const k = u.top.indexOf(gruppe); return k < 0 ? "var(--s-rest)" : `var(--s${k + 1})`; };
  const gsum = g.gruppen.reduce((a, x) => a + x.summe, 0), gmax = Math.max(...g.gruppen.map((x) => x.summe), 1);
  const titel = state.raster === "woche" ? `${sel.label} (${datum(sel.von)} – ${datum(sel.bis)})` : (sel.langname || sel.label);
  $("view").innerHTML = `
    <div class="kpis">
      <div class="kpi"><span>Dieser Monat</span><b>${eur(m.summe)}</b>
        ${diff === null ? "" : `<small class="${diff > 0 ? "up" : "down"}">${diff > 0 ? "▲" : "▼"} ${pct(diff)} ggü. Vormonat</small>`}</div>
      <div class="kpi"><span>Einkäufe</span><b>${m.einkaeufe}</b><small>Vormonat: ${m.einkaeufe_vormonat}</small></div>
      <div class="kpi"><span>Ø pro Einkauf</span><b>${eur(u.schnitt_einkauf)}</b><small>letzte 90 Tage</small></div>
    </div>
    <div class="card">
      <div class="card-head"><h2>Ausgaben pro ${state.raster === "woche" ? "Woche" : "Monat"} nach Warengruppen</h2>
        <div class="chips"><button class="chip${state.raster === "monat" ? " active" : ""}" data-r="monat">Monate</button><button class="chip${state.raster === "woche" ? " active" : ""}" data-r="woche">Wochen</button></div></div>
      <div id="verlauf"></div>
      <p class="note">Vormonat gesamt: ${eur(m.vormonat)}</p>
    </div>
    <div class="card" id="auswahlKarte">
      <div class="card-head"><h2>${esc(titel)}</h2><b>${eur(sel.summe)}</b></div>
      <p class="note" style="margin:-4px 0 12px">${sel.anzahl} Einkäufe · tippe im Diagramm auf einen anderen Balken</p>
      ${g.gruppen.length ? `<div class="hbars">${g.gruppen.map((x) => `<div class="hbar" data-gruppe="${esc(x.gruppe)}">
        <div class="hbar-top"><span><i class="swatch" style="background:${farbeVon(x.gruppe)}"></i>${esc(x.gruppe)}</span><b>${eur(x.summe)}<span class="p">${Math.round((x.summe / (gsum || 1)) * 100)} %</span></b></div>
        <div class="hbar-track"><div class="hbar-fill" style="width:${(x.summe / gmax) * 100}%;background:${farbeVon(x.gruppe)}"></div></div></div>`).join("")}</div>
        ${g.extra.rabatt || g.extra.pfand || g.extra.pfandrueckgabe ? `<p class="note">${g.extra.rabatt ? `Rabatte ${eur(g.extra.rabatt)}. ` : ""}${g.extra.pfand || g.extra.pfandrueckgabe ? `Pfand netto ${eur((g.extra.pfand || 0) + (g.extra.pfandrueckgabe || 0))}.` : ""}</p>` : ""}`
        : `<div class="empty">Keine Bons in diesem Zeitraum.</div>`}
    </div>`;
  u.reihe[u.reihe.length - 1].laeuft = true;
  stackedChart($("verlauf"), u.reihe, u.top, idx, (i) => {
    state.auswahl = { von: u.reihe[i].von, bis: u.reihe[i].bis };
    renderUebersicht().then(() => {
      const k = $("auswahlKarte");
      if (k && k.getBoundingClientRect().top > window.innerHeight - 120) k.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
}

async function renderGruppen() {
  const g = await get(`warengruppen?${params()}`);
  const sum = g.gruppen.reduce((a, x) => a + x.summe, 0), max = Math.max(...g.gruppen.map((x) => x.summe), 1);
  const ex = g.extra;
  $("view").innerHTML = `<div class="card">
    <div class="card-head"><h2>Warengruppen</h2><b>${eur(sum)}</b></div>
    ${g.gruppen.length ? `<div class="hbars">${g.gruppen.map((x) => `<div class="hbar" data-gruppe="${esc(x.gruppe)}">
      <div class="hbar-top"><span>${esc(x.gruppe)}</span><b>${eur(x.summe)}<span class="p">${Math.round((x.summe / sum) * 100)} %</span></b></div>
      <div class="hbar-track"><div class="hbar-fill" style="width:${(x.summe / max) * 100}%"></div></div></div>`).join("")}</div>
      <p class="note">Artikel ohne Rabatte und Pfand.${ex.rabatt ? ` Rabatte: ${eur(ex.rabatt)}.` : ""}${ex.pfand || ex.pfandrueckgabe ? ` Pfand: ${eur((ex.pfand || 0) + (ex.pfandrueckgabe || 0))} (netto).` : ""} Tippe auf eine Gruppe für ihre Produkte.</p>`
      : `<div class="empty">Keine Bons in diesem Zeitraum.</div>`}
  </div>`;
}

async function renderProdukte() {
  const extra = { sort: state.sort };
  if (state.q) extra.q = state.q;
  if (state.gruppe) extra.gruppe = state.gruppe;
  const rows = await get(`produkte?${params(extra)}`);
  const view = $("view");
  if (!view.querySelector("#produktSuche")) {
    view.innerHTML = `<label class="search"><span>⌕</span><input id="produktSuche" type="search" placeholder="Produkt suchen …"></label>
      <div class="filters"><select id="sortSelect"><option value="summe">Meiste Ausgaben</option><option value="kaeufe">Am häufigsten</option><option value="preis">Stärkste Preiserhöhung</option><option value="name">Name</option></select>
      <span id="gruppeFilter"></span></div><div id="produktListe" class="rows"></div>`;
    $("produktSuche").value = state.q;
    $("sortSelect").value = state.sort;
    let t = null;
    $("produktSuche").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value.trim(); renderProdukte(); }, 250); });
    $("sortSelect").addEventListener("change", (e) => { state.sort = e.target.value; renderProdukte(); });
  }
  $("gruppeFilter").innerHTML = state.gruppe ? `<button class="chip active" data-cleargruppe>${esc(state.gruppe)} ✕</button>` : "";
  renderFilters();
  $("produktListe").innerHTML = rows.length ? rows.map((p) => {
    const a = p.preis_aenderung;
    const trend = a === null || a === undefined ? "" : `<span class="${a > 0 ? "up" : a < 0 ? "down" : ""}">${a > 0 ? "▲" : a < 0 ? "▼" : "="} ${pct(a)}</span>`;
    return `<div class="row" data-key="${esc(p.key)}">
      <span class="name">${esc(p.name)}</span><span class="val">${eur(p.summe)}</span>
      <span class="sub"><button class="pill" data-gruppe-edit="${esc(p.key)}" data-name="${esc(p.name)}" data-current="${esc(p.gruppe)}">${esc(p.gruppe)}</button> · ${p.kaeufe}× gekauft${p.menge && Math.abs(p.menge - p.kaeufe) > 0.001 ? ` · ${p.menge.toLocaleString("de-DE")} ${p.einheit === "kg" ? "kg" : "Stück"}` : ""}</span>
      <span class="sub2">${p.preis_aktuell ? eur(p.preis_aktuell) : ""} ${trend}</span></div>`;
  }).join("") : `<div class="empty">Keine Produkte gefunden.</div>`;
}

async function renderBons() {
  const rows = await get(`bons?${params()}`);
  const sum = rows.reduce((a, b) => a + (b.summe || 0), 0);
  $("view").innerHTML = `<div class="card-head" style="margin:0 2px 8px"><span class="note" style="margin:0">${rows.length} Einkäufe</span><b>${eur(sum)}</b></div>
    <div class="rows">${rows.length ? rows.map((b) => `<div class="row" data-bon="${b.id}">
      <span class="name">${esc(b.laden)}${b.filiale ? ` · ${esc(b.filiale)}` : ""}</span><span class="val">${eur(b.summe)}</span>
      <span class="sub">${datum(b.datum)}${b.uhrzeit ? ", " + esc(b.uhrzeit) : ""} · ${b.artikel} Artikel</span>
      <span class="sub2">${b.pruefen ? `<span class="warn" title="Summe der Positionen weicht ab">⚠ prüfen</span>` : ""}</span></div>`).join("")
      : `<div class="empty">Keine Bons in diesem Zeitraum.</div>`}</div>`;
}

async function render() {
  renderFilters();
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === state.tab));
  try {
    if (state.tab !== "produkte") $("view").innerHTML = "";
    await ({ uebersicht: renderUebersicht, gruppen: renderGruppen, produkte: renderProdukte, bons: renderBons })[state.tab]();
  } catch (err) {
    $("view").innerHTML = `<div class="status error">${esc(err.message)}</div>`;
  }
}

// --- Detailansichten --------------------------------------------------------------
function openSheet(html) { $("sheetContent").innerHTML = html; $("sheet").hidden = false; $("sheet").querySelector(".sheet-panel").scrollTop = 0; }
function closeSheet() { $("sheet").hidden = true; hideTip(); }

async function openProdukt(key) {
  const p = await get(`produkt?${params({ key })}`);
  const k = p.kaeufe, pts = k.filter((x) => x.einzelpreis).map((x) => ({ d: x.datum, v: x.einzelpreis, extra: `${x.laden}${x.menge !== 1 ? `, ${x.menge.toLocaleString("de-DE")} ${x.einheit}` : ""}` }));
  const z = p.zeitraum, g = p.gesamt;
  const stueck = (x) => (x.menge && Math.abs(x.menge - x.kaeufe) > 0.001) ? ` · ${x.menge.toLocaleString("de-DE")} ${k[0] && k[0].einheit === "kg" ? "kg" : "Stück"}` : "";
  const zname = state.zeitraumVonBis ? `${datum(z.von)} – ${datum(z.bis)}` : (ZEITRAEUME.find((x) => x[0] === state.zeitraum) || ["", "Zeitraum"])[1];
  openSheet(`<h2>${esc(p.info.name)}</h2>
    <div class="meta"><button class="pill" data-gruppe-edit="${esc(key)}" data-name="${esc(p.info.name)}" data-current="${esc(p.info.warengruppe)}">${esc(p.info.warengruppe)}</button>
</div>
    <div class="kpis two">
      <div class="kpi"><span>${esc(zname)}</span><b>${eur(z.summe)}</b><small>${z.kaeufe}× gekauft${stueck(z)}</small></div>
      <div class="kpi"><span>Seit ${g.seit ? datum(g.seit) : "–"}</span><b>${eur(g.summe)}</b><small>${g.kaeufe}× gekauft${stueck(g)}</small></div>
    </div>
    <div class="card"><h2>Preis pro ${k[0] && k[0].einheit === "kg" ? "kg" : "Stück"}</h2>${pts.length > 1 ? `<div id="preisChart"></div>` : `<p class="note">Erst ein Kauf – Verlauf folgt.</p>`}</div>
    <div class="card"><h2>Käufe</h2><p class="note" style="margin:-4px 0 8px">Blass: außerhalb des gewählten Zeitraums. Tippe auf einen Kauf für den Original-Beleg.</p><table><tr><th>Datum</th><th>Laden</th><th class="n">Menge</th><th class="n">Preis</th></tr>
    ${k.slice().reverse().map((x) => `<tr class="klickbar${x.im_zeitraum ? "" : " alt"}" data-beleg="${x.bon_id}" data-titel="${esc(x.laden)} · ${datum(x.datum)}" title="Original-Beleg anzeigen"><td>${datum(x.datum)} <span class="beleg-icon">🧾</span></td><td>${esc(x.laden)}</td><td class="n">${x.menge.toLocaleString("de-DE")} ${esc(x.einheit)}</td><td class="n">${eur(x.preis)}</td></tr>`).join("")}</table></div>`);
  if (pts.length > 1) lineChart($("preisChart"), pts);
}

async function openBon(id) {
  const b = await get(`bons/${id}`);
  openSheet(`<h2>${esc(b.laden)} · ${eur(b.summe)}</h2>
    <div class="meta">${datum(b.datum)}${b.uhrzeit ? ", " + esc(b.uhrzeit) + " Uhr" : ""}${b.filiale ? " · " + esc(b.filiale) : ""} · ${esc(b.pdf_name || "")}</div>
    <div class="actions"><button class="btn" data-beleg="${b.id}" data-titel="${esc(b.laden)} · ${datum(b.datum)}">🧾 Original-Beleg anzeigen</button></div>
    ${b.pruefen ? `<div class="status error">Die Positionen ergeben ${eur(b.positionen_summe)}, der Bon sagt ${eur(b.summe)}. Vermutlich wurde eine Zeile nicht richtig gelesen.</div>` : ""}
    <div class="card"><table><tr><th>Artikel</th><th>Gruppe</th><th class="n">Preis</th></tr>
    ${b.positionen.map((p) => `<tr class="${p.preis < 0 ? "neg" : ""}"><td>${esc(p.produkt || p.name)}${p.menge !== 1 ? `<br><small class="note">${p.menge.toLocaleString("de-DE")} ${esc(p.einheit)} × ${eur(p.einzelpreis)}</small>` : ""}</td>
      <td>${p.art === "artikel" ? `<button class="pill" data-gruppe-edit="${esc(p.produkt_key)}" data-name="${esc(p.produkt)}" data-current="${esc(p.gruppe)}">${esc(p.gruppe)}</button>` : `<span class="pill">${{ rabatt: "Rabatt", pfand: "Pfand", pfandrueckgabe: "Pfandrückgabe" }[p.art] || p.art}</span>`}</td>
      <td class="n">${eur(p.preis)}</td></tr>`).join("")}
    <tr><th colspan="2">Summe</th><th class="n">${eur(b.summe)}</th></tr></table></div>`);
}

function gruppePicker(key, name, current) {
  const el = $("picker");
  el.innerHTML = `<div class="picker-backdrop" data-pclose></div><div class="picker-panel">
    <div class="picker-title">Warengruppe für „${esc(name)}“<button class="link" data-pclose>Abbrechen</button></div>
    <div class="picker-grid">${state.status.warengruppen.map((g) => `<button class="pick${g === current ? " current" : ""}" data-pick="${esc(g)}">${esc(g)}</button>`).join("")}</div>
    <p class="note">Gilt für alle Käufe dieses Produkts.</p></div>`;
  el.hidden = false;
  el.onclick = async (e) => {
    if (e.target.closest("[data-pclose]")) { el.hidden = true; return; }
    const b = e.target.closest("[data-pick]");
    if (!b) return;
    el.hidden = true;
    await post("produkt", { key, name, warengruppe: b.dataset.pick });
    closeSheet();
    render();
  };
}

// --- Original-Beleg -------------------------------------------------------------------
async function openBeleg(id, titel) {
  $("belegTitel").textContent = titel || "Original-Beleg";
  $("belegPdf").href = api(`bons/${id}/original.pdf`);
  $("belegInhalt").innerHTML = `<div class="empty">Beleg wird geladen …</div>`;
  $("beleg").hidden = false;
  try {
    const info = await get(`bons/${id}/original`);
    $("belegInhalt").innerHTML = Array.from({ length: info.seiten }, (_, i) =>
      `<img src="${api(`bons/${id}/seite/${i + 1}.png?s=1`)}" alt="Seite ${i + 1}" loading="lazy">`).join("");
  } catch (err) {
    $("belegInhalt").innerHTML = `<div class="status error">${esc(err.message)}</div>`;
  }
}
function closeBeleg() { $("beleg").hidden = true; }

// --- Ereignisse ----------------------------------------------------------------------
document.addEventListener("click", (e) => {
  if (e.target.closest("[data-belegclose]")) { closeBeleg(); return; }
  const bl = e.target.closest("[data-beleg]");
  if (bl) { openBeleg(bl.dataset.beleg, bl.dataset.titel); return; }
  const ge = e.target.closest("[data-gruppe-edit]");
  if (ge) { e.stopPropagation(); gruppePicker(ge.dataset.gruppeEdit, ge.dataset.name, ge.dataset.current); return; }
  const tab = e.target.closest(".tab");
  if (tab) { state.tab = tab.dataset.tab; state.gruppe = ""; state.zeitraumVonBis = null; render(); return; }
  const z = e.target.closest("[data-z]");
  if (z) { state.zeitraum = z.dataset.z; state.zeitraumVonBis = null; render(); return; }
  const r = e.target.closest("[data-r]");
  if (r) { state.raster = r.dataset.r; state.auswahl = null; render(); return; }
  const go = e.target.closest("[data-goto]");
  if (go) { state.tab = go.dataset.goto; render(); return; }
  const g = e.target.closest(".hbar");
  if (g) {
    state.zeitraumVonBis = state.tab === "uebersicht" && state.auswahl ? { ...state.auswahl } : null;
    state.gruppe = g.dataset.gruppe; state.tab = "produkte"; render(); return;
  }
  if (e.target.closest("[data-cleargruppe]")) { state.gruppe = ""; renderProdukte(); return; }
  const row = e.target.closest(".row[data-key]");
  if (row) { openProdukt(row.dataset.key); return; }
  const bon = e.target.closest(".row[data-bon]");
  if (bon) { openBon(bon.dataset.bon); return; }
  if (e.target.closest("[data-close]")) closeSheet();
});
$("ladenSelect").addEventListener("change", (e) => { state.laden = e.target.value; render(); });
$("syncButton").addEventListener("click", async () => { $("syncButton").classList.add("spin"); await post("sync").catch(() => {}); setTimeout(loadStatus, 1500); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeSheet(); $("picker").hidden = true; } });
window.addEventListener("scroll", hideTip, { passive: true });
let resizeT = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => document.querySelectorAll("#verlauf, #preisChart").forEach((el) => el._redraw && el._redraw()), 150);
});

// --- Zurück zum Dashboard (Link mit ?zurueck=/pfad) -----------------------------
function setupBack() {
  let target = null;
  try {
    const p = new URLSearchParams(window.parent.location.search).get("zurueck");
    if (p && /^\/[A-Za-z0-9_\-/]*$/.test(p)) target = p;
  } catch (e) { /* kein Zugriff auf den Rahmen */ }
  if (!target) return;
  const b = $("backButton");
  b.hidden = false;
  document.body.classList.add("has-back");
  b.addEventListener("click", () => {
    try {
      window.parent.history.pushState(null, "", target);
      window.parent.dispatchEvent(new CustomEvent("location-changed", { detail: { replace: false } }));
    } catch (e) { window.history.back(); }
  });
}

setupBack();
(async () => { await loadStatus(); render(); })();
