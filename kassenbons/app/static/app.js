"use strict";

const $ = (id) => document.getElementById(id);
const api = (p) => `api/${p}`;
let gespeicherteEbene = "ober";
try { gespeicherteEbene = localStorage.getItem("kb_ebene") || "ober"; } catch (e) { /* egal */ }
let gespeichertePansicht = "produkte";
try { gespeichertePansicht = localStorage.getItem("kb_pansicht") || "produkte"; } catch (e) { /* egal */ }
const state = { bonQ: "", reise: "", pansicht: gespeichertePansicht, ebene: gespeicherteEbene, ober: "", auswahl: null, tab: "uebersicht", zeitraum: "monat", raster: "monat", laden: "", sort: "summe", q: "", gruppe: "", status: null };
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
  const vb = (state.tab === "produkte" || state.tab === "gruppen") && state.zeitraumVonBis && !extra.von ? state.zeitraumVonBis : {};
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

function lineChart(el, pts, fmt = eur) {
  el._redraw = () => lineChart(el, pts, fmt);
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
    s += `<line class="gridline" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${fmt(v)}</text>`;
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
    showTip(`${p.label || datum(p.d)}<br><b>${fmt(p.v)}</b>${p.extra ? `<br>${esc(p.extra)}` : ""}`, e.clientX, e.clientY);
  });
  svg.addEventListener("pointerleave", hideTip);
}

// --- Status ------------------------------------------------------------------------
let statusTimer = null;
async function loadStatus() {
  try { state.status = await get("status"); } catch (err) { return; }
  const s = state.status, e = s.erfasser, el = $("statusBar");
  eingangBar();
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
  const vb = (state.tab === "produkte" || state.tab === "gruppen") && state.zeitraumVonBis;
  z.innerHTML = (vb ? `<button class="chip active" data-z="${state.zeitraum}">${datum(vb.von)} – ${datum(vb.bis)} ✕</button>` : "") +
    ZEITRAEUME.map(([k, l]) => `<button class="chip${!vb && state.zeitraum === k ? " active" : ""}" data-z="${k}">${l}</button>`).join("");
}

async function renderUebersicht() {
  const ob = state.ebene === "ober";
  const u = await get(`uebersicht?raster=${state.raster}${ob ? "&ebene=ober" : ""}${state.laden ? "&laden=" + encodeURIComponent(state.laden) : ""}`);
  let idx = state.auswahl ? u.reihe.findIndex((r) => r.von === state.auswahl.von) : -1;
  if (idx < 0) idx = u.reihe.length - 1;
  let sel = u.reihe[idx];
  if (!state.auswahl && sel.summe === 0 && idx > 0) { idx -= 1; sel = u.reihe[idx]; }  // laufender Zeitraum noch leer
  state.auswahl = { von: sel.von, bis: sel.bis };
  const g = await get(`warengruppen?${params({ von: sel.von, bis: sel.bis })}${ob ? "&ebene=ober" : ""}`);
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
      <div class="card-head"><h2>Ausgaben pro ${state.raster === "woche" ? "Woche" : "Monat"}</h2>
        <div class="chips"><button class="chip${state.raster === "monat" ? " active" : ""}" data-r="monat">Monate</button><button class="chip${state.raster === "woche" ? " active" : ""}" data-r="woche">Wochen</button></div></div>
      <div class="chips ebene"><button class="chip${ob ? " active" : ""}" data-ebene="ober">Kategorien</button><button class="chip${ob ? "" : " active"}" data-ebene="waren">Warengruppen</button></div>
      <div id="verlauf"></div>
      <p class="note">Vormonat gesamt: ${eur(m.vormonat)}</p>
    </div>
    <div class="card" id="auswahlKarte">
      <div class="card-head"><h2>${esc(titel)}</h2><b>${eur(sel.summe)}</b></div>
      <p class="note" style="margin:-4px 0 12px">${sel.anzahl} Einkäufe · tippe im Diagramm auf einen anderen Balken</p>
      ${g.gruppen.length ? `<div class="hbars">${g.gruppen.map((x) => `<div class="hbar" ${ob ? `data-ober="${esc(x.gruppe)}"` : `data-gruppe="${esc(x.gruppe)}"`}>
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
  const sum = g.gruppen.reduce((a, x) => a + x.summe, 0);
  const ex = g.extra, kat = state.status.kategorien || {};
  const jeGruppe = Object.fromEntries(g.gruppen.map((x) => [x.gruppe, x]));
  const bloecke = Object.entries(kat).map(([name, gruppen]) => {
    const teile = gruppen.map((n) => jeGruppe[n]).filter(Boolean).sort((a, b) => b.summe - a.summe);
    return { name, teile, summe: teile.reduce((a, x) => a + x.summe, 0) };
  }).filter((k) => k.teile.length).sort((a, b) => b.summe - a.summe);
  const max = Math.max(...g.gruppen.map((x) => x.summe), 1);
  $("view").innerHTML = `<div class="card">
    <div class="card-head"><h2>Kategorien &amp; Warengruppen</h2><b>${eur(sum)}</b></div>
    ${bloecke.length ? bloecke.map((k) => `<div class="kategorie${state.ober === k.name ? " gewaehlt" : ""}" data-kat="${esc(k.name)}">
      <div class="kategorie-kopf"><b>${esc(k.name)}</b><b>${eur(k.summe)}<span class="p">${Math.round((k.summe / (sum || 1)) * 100)} %</span></b></div>
      <div class="hbars">${k.teile.map((x) => `<div class="hbar" data-gruppe="${esc(x.gruppe)}">
        <div class="hbar-top"><span>${esc(x.gruppe)}</span><b>${eur(x.summe)}<span class="p">${Math.round((x.summe / (sum || 1)) * 100)} %</span></b></div>
        <div class="hbar-track"><div class="hbar-fill" style="width:${(x.summe / max) * 100}%"></div></div></div>`).join("")}</div></div>`).join("")
      + `<p class="note">Artikel ohne Rabatte und Pfand.${ex.rabatt ? ` Rabatte: ${eur(ex.rabatt)}.` : ""}${ex.pfand || ex.pfandrueckgabe ? ` Pfand: ${eur((ex.pfand || 0) + (ex.pfandrueckgabe || 0))} (netto).` : ""} Tippe auf eine Warengruppe für ihre Produkte.</p>`
      : `<div class="empty">Keine Bons in diesem Zeitraum.</div>`}
  </div>`;
  if (state.ober) {
    const el = document.querySelector(`.kategorie[data-kat="${CSS.escape(state.ober)}"]`);
    if (el) el.scrollIntoView({ block: "start", behavior: "smooth" });
    state.ober = "";
  }
}

async function renderProdukte() {
  const extra = { sort: state.sort };
  if (state.q) extra.q = state.q;
  if (state.gruppe) extra.gruppe = state.gruppe;
  const gm = state.pansicht === "gruppen";
  const daten = gm ? await get(`produktgruppen?${params(extra)}`) : null;
  const rows = gm ? daten.gruppen : await get(`produkte?${params(extra)}`);
  const view = $("view");
  if (!view.querySelector("#produktSuche") || view.dataset.liste !== state.pansicht) {
    view.dataset.liste = state.pansicht;
    view.innerHTML = `<div class="chips pansicht"><button class="chip${gm ? "" : " active"}" data-pansicht="produkte">Produkte</button><button class="chip${gm ? " active" : ""}" data-pansicht="gruppen">Produktgruppen</button></div>
      <label class="search"><span>⌕</span><input id="produktSuche" type="search" placeholder="${gm ? "Produktgruppe suchen …" : "Produkt suchen …"}"></label>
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
  if (gm) {
    const trendG = (a, zus = "") => a === null || a === undefined ? "" : `<span class="${a > 0 ? "up" : a < 0 ? "down" : ""}">${a > 0 ? "▲" : a < 0 ? "▼" : "="} ${pct(a)}${zus}</span>`;
    $("produktListe").innerHTML = (daten.offen ? `<p class="note">${daten.offen} Produkte werden gerade noch Gruppen zugeordnet …</p>` : "") +
      (rows.length ? rows.map((g) => `<div class="row" data-pgruppe="${esc(g.name)}">
        <span class="name">${esc(g.name)}</span><span class="val">${eur(g.summe)}</span>
        <span class="sub">${esc(g.warengruppe || "")} · ${g.produkte} ${g.produkte === 1 ? "Produkt" : "Produkte"} · ${g.kaeufe}× gekauft</span>
        <span class="sub2">${g.aenderung_12m !== null && g.aenderung_12m !== undefined ? trendG(g.aenderung_12m, " in 12 Mon.") : trendG(g.aenderung, " gesamt")}</span></div>`).join("")
        : `<div class="empty">Keine Produktgruppen gefunden.</div>`);
    if (daten.offen) setTimeout(() => { if (state.tab === "produkte" && state.pansicht === "gruppen" && $("sheet").hidden) renderProdukte(); }, 8000);
    return;
  }
  $("produktListe").innerHTML = rows.length ? rows.map((p) => {
    const a = p.preis_aenderung;
    const trend = a === null || a === undefined ? "" : `<span class="${a > 0 ? "up" : a < 0 ? "down" : ""}">${a > 0 ? "▲" : a < 0 ? "▼" : "="} ${pct(a)}</span>`;
    return `<div class="row" data-key="${esc(p.key)}">
      <span class="name">${esc(p.name)}</span><span class="val">${eur(p.summe)}</span>
      <span class="sub"><button class="pill" data-gruppe-edit="${esc(p.key)}" data-name="${esc(p.name)}" data-current="${esc(p.gruppe)}">${esc(p.gruppe)}</button> · ${p.kaeufe}× gekauft${p.menge && Math.abs(p.menge - p.kaeufe) > 0.001 ? ` · ${p.menge.toLocaleString("de-DE")} ${p.einheit === "kg" ? "kg" : p.einheit === "l" ? "l" : "Stück"}` : ""}</span>
      <span class="sub2">${p.preis_aktuell ? `${eur(p.preis_aktuell)}<small class="note" style="margin:0">/${p.einheit === "kg" ? "kg" : p.einheit === "l" ? "l" : "Stk"}</small>` : ""} ${trend}</span></div>`;
  }).join("") : `<div class="empty">Keine Produkte gefunden.</div>`;
}

const FLAGGEN = { Deutschland: "", Italien: "🇮🇹", Österreich: "🇦🇹", Schweiz: "🇨🇭", Frankreich: "🇫🇷", Spanien: "🇪🇸",
  Niederlande: "🇳🇱", Belgien: "🇧🇪", Dänemark: "🇩🇰", Polen: "🇵🇱", Tschechien: "🇨🇿", Kroatien: "🇭🇷", Griechenland: "🇬🇷",
  Portugal: "🇵🇹", Luxemburg: "🇱🇺", Slowenien: "🇸🇮", Ungarn: "🇭🇺", Schweden: "🇸🇪", Norwegen: "🇳🇴", "Vereinigtes Königreich": "🇬🇧" };
const flagge = (land) => (land && FLAGGEN[land] !== undefined ? FLAGGEN[land] : land ? "🌍" : "");
let bonSucheTimer = null;
function zeitspanne(von, bis) {
  const v = new Date(von + "T12:00"), b = new Date(bis + "T12:00");
  const f = (d, mitJahr) => d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", ...(mitJahr ? { year: "2-digit" } : {}) });
  return von === bis ? f(v, true) : `${f(v, false)} – ${f(b, true)}`;
}
function bonZeile(b) {
  const ort = b.ort ? ` · ${esc(b.ort)}` : b.filiale ? ` · ${esc(b.filiale)}` : "";
  const treffer = (b.treffer || []).map((t) => `${esc(t.produkt)} ${eur(t.preis)}`).join(" · ");
  return `<div class="row" data-bon="${b.id}">
    <span class="name">${flagge(b.land)} ${esc(b.laden)}${ort}</span><span class="val">${eur(b.summe)}</span>
    <span class="sub">${datum(b.datum)}${b.uhrzeit ? ", " + esc(b.uhrzeit) : ""} · ${b.artikel} Artikel${b.reise && !state.reise ? ` · ✈ ${esc(b.reise)}` : ""}</span>
    <span class="sub2">${b.pruefen ? `<span class="warn" title="Summe der Positionen weicht ab">⚠ prüfen</span>` : ""}</span>
    ${treffer ? `<span class="treffer">${treffer}</span>` : ""}</div>`;
}
async function renderBons() {
  const view = $("view");
  if (!view.querySelector("#bonSuche")) {
    view.innerHTML = `<label class="search"><span>⌕</span><input id="bonSuche" type="search" placeholder="Suchen: Ort, Laden, Artikel …"></label>
      <div id="reiseKopf"></div><div id="bonListe"></div>`;
    $("bonSuche").value = state.bonQ || "";
    $("bonSuche").addEventListener("input", (e) => {
      clearTimeout(bonSucheTimer);
      bonSucheTimer = setTimeout(() => { state.bonQ = e.target.value.trim(); renderBons(); }, 300);
    });
  }
  const q = state.bonQ || "";
  const filter = state.reise ? `reise=${state.reise}` : params();
  const [rows, reisen, reise] = await Promise.all([
    get(`bons?${filter}${q ? "&q=" + encodeURIComponent(q) : ""}`),
    !state.reise && !q ? get("reisen").catch(() => []) : Promise.resolve([]),
    state.reise ? get(`reisen/${state.reise}`).catch(() => null) : Promise.resolve(null),
  ]);
  document.querySelector(".filters").hidden = !!(state.reise || q);
  const sum = rows.reduce((a, b) => a + (b.summe || 0), 0);
  if (reise) {
    $("reiseKopf").innerHTML = `<div class="card reise-kopf">
      <div class="card-head"><h2>✈ ${esc(reise.name)}</h2><button class="btn" data-reiseweg>✕</button></div>
      <p class="meta">${zeitspanne(reise.von, reise.bis)} · ${rows.length} Belege · <b>${eur(reise.summe)}</b></p>
      <div class="reise-teile"><div><h3>Orte</h3>${reise.orte.map((o) => `<div class="mini"><span>${flagge(o.land)} ${esc(o.ort)}</span><b>${eur(o.summe)}</b></div>`).join("")}</div>
      <div><h3>Wofür</h3>${reise.kategorien.map((k) => `<div class="mini"><span>${esc(k.gruppe)}</span><b>${eur(k.summe)}</b></div>`).join("")}</div></div>
      <div id="reiseKarte"></div>
      <details class="pg-edit"><summary>Reise umbenennen (z. B. Urlaubsort)</summary>
        <div class="pg-zeile"><input id="reiseName" value="${esc(reise.name)}"><button class="btn primary" data-reisename="${reise.id}">Speichern</button></div>
        <p class="note">Der Name wird bei der Suche mitgefunden – z. B. „Ziano“ findet dann alle Belege dieser Reise.</p></details></div>`;
  } else if (reisen.length) {
    $("reiseKopf").innerHTML = `<div class="reisen-leiste">${reisen.map((r) => `<button class="reise-karte" data-reise="${r.id}">
      <span>✈ ${esc(r.name)} ${r.laender.map(flagge).join("")}</span><small>${zeitspanne(r.von, r.bis)} · ${eur(r.summe)}</small></button>`).join("")}</div>`;
  } else {
    $("reiseKopf").innerHTML = "";
  }
  if (reise) miniKarte($("reiseKarte"), rows.map((b) => ({ lat: b.lat, lon: b.lon, titel: b.laden })), 200);
  $("bonListe").innerHTML = `<div class="card-head" style="margin:4px 2px 8px"><span class="note" style="margin:0">${q ? `${rows.length} Treffer für „${esc(q)}“ (alle Zeiträume)` : `${rows.length} Einkäufe`}</span><b>${eur(sum)}</b></div>
    <div class="rows">${rows.length ? rows.map(bonZeile).join("") : `<div class="empty">${q ? "Nichts gefunden." : "Keine Bons in diesem Zeitraum."}</div>`}</div>`;
}

async function render() {
  renderFilters();
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === state.tab));
  const aktiv = document.querySelector(".tab.active");
  if (aktiv && aktiv.scrollIntoView) aktiv.scrollIntoView({ block: "nearest", inline: "nearest" });
  try {
    if (state.tab !== "produkte") $("view").innerHTML = "";
    document.querySelector(".filters").hidden = state.tab === "eingang";
    if (state.status) eingangBar();
    await ({ uebersicht: renderUebersicht, gruppen: renderGruppen, produkte: renderProdukte, bons: renderBons, eingang: renderEingang })[state.tab]();
  } catch (err) {
    $("view").innerHTML = `<div class="status error">${esc(err.message)}</div>`;
  }
}

// --- Detailansichten --------------------------------------------------------------
function openSheet(html) { $("sheetContent").innerHTML = html; $("sheet").hidden = false; $("sheet").querySelector(".sheet-panel").scrollTop = 0; }
function closeSheet() {
  $("sheet").hidden = true; hideTip();
  if (typeof foto !== "undefined") foto.entwurf = null;
}

async function openProdukt(key) {
  const p = await get(`produkt?${params({ key })}`);
  const k = p.kaeufe, pts = k.filter((x) => x.einzelpreis).map((x) => ({ d: x.datum, v: x.einzelpreis, extra: `${x.laden}${x.menge !== 1 ? `, ${x.menge.toLocaleString("de-DE")} ${x.einheit}` : ""}` }));
  const z = p.zeitraum, g = p.gesamt;
  const stueck = (x) => (x.menge && Math.abs(x.menge - x.kaeufe) > 0.001) ? ` · ${x.menge.toLocaleString("de-DE")} ${k[0] && k[0].einheit === "kg" ? "kg" : k[0] && k[0].einheit === "l" ? "l" : "Stück"}` : "";
  const je = k[0] && k[0].einheit === "kg" ? "kg" : k[0] && k[0].einheit === "l" ? "l" : "Stück";
  const schnitt = (x) => x.menge > 0 ? `<br>Ø ${eur(x.summe / x.menge)} je ${je}` : "";
  const zname = state.zeitraumVonBis ? `${datum(z.von)} – ${datum(z.bis)}` : (ZEITRAEUME.find((x) => x[0] === state.zeitraum) || ["", "Zeitraum"])[1];
  openSheet(`<h2>${esc(p.info.name)}</h2>
    <div class="meta"><button class="pill" data-gruppe-edit="${esc(key)}" data-name="${esc(p.info.name)}" data-current="${esc(p.info.warengruppe)}">${esc(p.info.warengruppe)}</button>
    ${p.info.produktgruppe ? `<button class="pill pg" data-pgruppe="${esc(p.info.produktgruppe)}">Produktgruppe: ${esc(p.info.produktgruppe)} ›</button>` : ""}</div>
    <details class="pg-edit"><summary>Produktgruppe ändern</summary>
      <div class="pg-zeile"><input id="pgInput" list="pgListe" value="${esc(p.info.produktgruppe || "")}" placeholder="z. B. Milch"><button class="btn primary" data-pgspeichern="${esc(key)}" data-name="${esc(p.info.name)}">Speichern</button></div>
      <datalist id="pgListe"></datalist><p class="note">Leer lassen = keine Produktgruppe.</p></details>
    <div class="kpis two">
      <div class="kpi"><span>${esc(zname)}</span><b>${eur(z.summe)}</b><small>${z.kaeufe}× gekauft${stueck(z)}${schnitt(z)}</small></div>
      <div class="kpi"><span>Seit ${g.seit ? datum(g.seit) : "–"}</span><b>${eur(g.summe)}</b><small>${g.kaeufe}× gekauft${stueck(g)}${schnitt(g)}</small></div>
    </div>
    <div class="card"><h2>Preis je ${je}</h2>${pts.length > 1 ? `<div id="preisChart"></div>` : `<p class="note">Erst ein Kauf – Verlauf folgt.</p>`}</div>
    <div class="card"><h2>Käufe</h2><p class="note" style="margin:-4px 0 8px">Blass: außerhalb des gewählten Zeitraums. Tippe auf einen Kauf: Der Original-Beleg öffnet sich, der Artikel ist gelb markiert.</p><table><tr><th>Datum</th><th class="n">Menge</th><th class="n">Je ${je}</th><th class="n">Gesamt</th></tr>
    ${k.slice().reverse().map((x) => `<tr class="klickbar${x.im_zeitraum ? "" : " alt"}" data-beleg="${x.bon_id}" data-pos="${x.pos_id}" data-titel="${esc(x.laden)} · ${datum(x.datum)}" title="Original-Beleg anzeigen"><td>${datum(x.datum)} <span class="beleg-icon">🧾</span><br><small class="note" style="margin:0">${esc(x.laden)}</small></td><td class="n">${x.menge.toLocaleString("de-DE")} ${x.einheit === "stk" ? "Stk" : esc(x.einheit)}</td><td class="n"><b>${eur(x.einzelpreis ?? (x.menge ? x.preis / x.menge : x.preis))}</b></td><td class="n note">${eur(x.preis)}</td></tr>`).join("")}</table></div>`);
  if (pts.length > 1) lineChart($("preisChart"), pts);
  const det = document.querySelector(".pg-edit");
  if (det) det.addEventListener("toggle", async () => {
    if (!det.open || $("pgListe").options.length) return;
    const alle = (await get("produktgruppen?zeitraum=alles&sort=name")).gruppen.map((x) => x.name);
    $("pgListe").innerHTML = alle.map((n) => `<option value="${esc(n)}">`).join("");
  });
}

async function openProduktgruppe(name) {
  const g = await get(`produktgruppe?${params({ name })}`);
  const trend = (a) => a === null || a === undefined ? "–" : `<span class="${a > 0 ? "up" : a < 0 ? "down" : ""}">${a > 0 ? "▲" : a < 0 ? "▼" : "="} ${pct(a)}</span>`;
  const pts = g.index.map((x) => ({ d: x.d, v: x.v, label: new Date(x.d).toLocaleDateString("de-DE", { month: "long", year: "numeric" }), extra: `${x.n} Kauf${x.n === 1 ? "" : "e"}` }));
  const einheit = (x) => x.einheit === "kg" ? "kg" : x.einheit === "l" ? "l" : "Stk";
  openSheet(`<h2>${esc(g.name)}</h2>
    <p class="meta">Produktgruppe · ${g.produkte.length} ${g.produkte.length === 1 ? "Produkt" : "Produkte"}</p>
    <div class="kpis two">
      <div class="kpi"><span>Preis in 12 Monaten</span><b>${trend(g.aenderung_12m)}</b><small>Seit Beginn: ${trend(g.aenderung)}</small></div>
      <div class="kpi"><span>Ausgaben gesamt</span><b>${eur(g.summe)}</b><small>Im Zeitraum: ${eur(g.summe_zeitraum)}</small></div>
    </div>
    <div class="card"><h2>Preisentwicklung</h2>${pts.length > 1 ? `<div id="pgChart"></div><p class="note">Preisniveau je Monat, 100 = üblicher Preis. Jeder Kauf wird mit dem üblichen Preis desselben Produkts verglichen, so stören verschiedene Marken und Packungsgrößen nicht. „In 12 Monaten“ vergleicht die letzten 4 Monate mit denselben Monaten ein Jahr davor.</p>` : `<p class="note">Noch zu wenige Käufe für einen Verlauf.</p>`}</div>
    <div class="card"><h2>Produkte</h2><div class="rows">${g.produkte.map((x) => `<div class="row" data-key="${esc(x.key)}">
      <span class="name">${esc(x.name)}</span><span class="val">${eur(x.summe)}</span>
      <span class="sub">${x.kaeufe}× gekauft · zuletzt ${datum(x.zuletzt)}</span>
      <span class="sub2">${x.preis_aktuell ? `${eur(x.preis_aktuell)}<small class="note" style="margin:0">/${einheit(x)}</small>` : ""}</span></div>`).join("")}</div></div>`);
  if (pts.length > 1) lineChart($("pgChart"), pts, (v) => Math.round(v).toLocaleString("de-DE"));
}
async function pgSpeichern(key, name) {
  await post("produkt", { key, name, produktgruppe: $("pgInput").value.trim() });
  openProdukt(key);
}

// --- Kleine Karte aus OpenStreetMap-Kacheln (ohne Bibliothek) ------------------------------
function kachelXY(lat, lon, z) {
  const n = 2 ** z, r = (lat * Math.PI) / 180;
  return [((lon + 180) / 360) * n * 256, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n * 256];
}
function miniKarte(el, punkte, hoehe = 190) {
  punkte = punkte.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
  if (!el || !punkte.length) return;
  const W = Math.max(260, el.clientWidth || 340), H = hoehe;
  let z = 15;
  for (; z > 3; z--) {
    const xy = punkte.map((p) => kachelXY(p.lat, p.lon, z));
    const bx = Math.max(...xy.map((q) => q[0])) - Math.min(...xy.map((q) => q[0]));
    const by = Math.max(...xy.map((q) => q[1])) - Math.min(...xy.map((q) => q[1]));
    if (bx < W - 60 && by < H - 50) break;
  }
  if (punkte.length === 1) z = 13;
  const xy = punkte.map((p) => kachelXY(p.lat, p.lon, z));
  const cx = (Math.max(...xy.map((q) => q[0])) + Math.min(...xy.map((q) => q[0]))) / 2;
  const cy = (Math.max(...xy.map((q) => q[1])) + Math.min(...xy.map((q) => q[1]))) / 2;
  const x0 = cx - W / 2, y0 = cy - H / 2, n = 2 ** z;
  let h = "";
  for (let tx = Math.floor(x0 / 256); tx <= Math.floor((x0 + W) / 256); tx++) {
    for (let ty = Math.floor(y0 / 256); ty <= Math.floor((y0 + H) / 256); ty++) {
      if (ty < 0 || ty >= n) continue;
      const wx = ((tx % n) + n) % n;
      h += `<img src="https://tile.openstreetmap.org/${z}/${wx}/${ty}.png" alt="" loading="lazy" onerror="this.style.visibility='hidden'" style="left:${Math.round(tx * 256 - x0)}px;top:${Math.round(ty * 256 - y0)}px">`;
    }
  }
  h += xy.map((q, i) => `<span class="pin" style="left:${Math.round(q[0] - x0)}px;top:${Math.round(q[1] - y0)}px" title="${esc(punkte[i].titel || "")}"></span>`).join("");
  el.innerHTML = `<div class="karte" style="height:${H}px">${h}<span class="osm">© OpenStreetMap</span></div>`;
}
function kartenLink(b) {
  const q = [b.laden, b.filiale || b.ort, b.land].filter(Boolean).join(", ");
  const ll = Number.isFinite(b.lat) ? `&sll=${b.lat},${b.lon}` : "";
  return `https://maps.apple.com/?q=${encodeURIComponent(q)}${ll}`;
}

async function openBon(id) {
  const b = await get(`bons/${id}`);
  openSheet(`<h2>${esc(b.laden)} · ${eur(b.summe)}</h2>
    <div class="meta">${[datum(b.datum) + (b.uhrzeit ? ", " + esc(b.uhrzeit) + " Uhr" : ""), b.filiale ? esc(b.filiale) : "", esc(b.pdf_name || "")].filter(Boolean).join(" · ")}</div>
    ${String(b.message_id || "").startsWith("applepay:")
      ? `<div class="actions"><button class="btn" data-fotoneu>📷 Bon dazu fotografieren</button><button class="btn danger" data-bonloeschen="${b.id}">Löschen</button></div>
         <p class="note">Aus einer Apple-Pay-Zahlung („${esc((b.zahlung && b.zahlung.haendler_roh) || b.positionen[0]?.name || "")}“). Fotografierst du den Bon noch, ersetzt er diesen Eintrag.</p>`
      : `<div class="actions"><button class="btn" data-beleg="${b.id}" data-titel="${esc(b.laden)} · ${datum(b.datum)}">🧾 ${String(b.message_id || "").startsWith("foto:") ? "Foto anzeigen" : "Original-Beleg anzeigen"}</button>${String(b.message_id || "").startsWith("foto:") ? `<button class="btn danger" data-bonloeschen="${b.id}">Bon löschen</button>` : ""}</div>
         ${b.zahlung ? `<p class="note">💳 Mit Apple Pay bezahlt${b.zahlung.karte ? " (" + esc(b.zahlung.karte) + ")" : ""}</p>` : ""}`}
    ${b.ort || b.filiale || Number.isFinite(b.lat) ? `<div class="card ort-karte">
      <div class="card-head"><h2>📍 ${esc([b.ort, b.land].filter(Boolean).join(", ") || b.filiale)}</h2><a class="btn" href="${kartenLink(b)}" target="_blank" rel="noopener">In Karten öffnen</a></div>
      ${b.filiale && b.filiale !== b.ort ? `<p class="meta" style="margin:0 0 8px">${esc(b.filiale)}</p>` : ""}
      ${Number.isFinite(b.lat) ? `<div id="bonKarte"></div><p class="note">Ungefähre Lage des Ortes. „In Karten öffnen“ sucht den Laden genau.</p>` : ""}</div>` : ""}
    ${b.pruefen ? `<div class="status error">Die Positionen ergeben ${eur(b.positionen_summe)}, der Bon sagt ${eur(b.summe)}. Vermutlich wurde eine Zeile nicht richtig gelesen.</div>` : ""}
    <div class="card"><table><tr><th>Artikel</th><th>Gruppe</th><th class="n">Preis</th></tr>
    ${b.positionen.map((p) => `<tr class="klickbar${p.preis < 0 ? " neg" : ""}" data-beleg="${b.id}" data-pos="${p.id}" data-titel="${esc(b.laden)} · ${datum(b.datum)}"><td>${esc(p.produkt || p.name)}${p.menge !== 1 ? `<br><small class="note">${p.menge.toLocaleString("de-DE")} ${esc(p.einheit)} × ${eur(p.einzelpreis)}</small>` : ""}</td>
      <td>${p.art === "artikel" ? `<button class="pill" data-gruppe-edit="${esc(p.produkt_key)}" data-name="${esc(p.produkt)}" data-current="${esc(p.gruppe)}">${esc(p.gruppe)}</button>` : `<span class="pill">${{ rabatt: "Rabatt", pfand: "Pfand", pfandrueckgabe: "Pfandrückgabe" }[p.art] || p.art}</span>`}</td>
      <td class="n">${eur(p.preis)}</td></tr>`).join("")}
    <tr><th colspan="2">Summe</th><th class="n">${eur(b.summe)}</th></tr></table></div>`);
  if (Number.isFinite(b.lat)) miniKarte($("bonKarte"), [{ lat: b.lat, lon: b.lon, titel: b.laden }]);
}

function gruppePicker(key, name, current) {
  const el = $("picker");
  el.innerHTML = `<div class="picker-backdrop" data-pclose></div><div class="picker-panel">
    <div class="picker-title">Warengruppe für „${esc(name)}“<button class="link" data-pclose>Abbrechen</button></div>
    ${Object.entries(state.status.kategorien || { Warengruppen: state.status.warengruppen }).map(([kat, gruppen]) => `<div class="picker-kat">${esc(kat)}</div>
    <div class="picker-grid">${gruppen.map((g) => `<button class="pick${g === current ? " current" : ""}" data-pick="${esc(g)}">${esc(g)}</button>`).join("")}</div>`).join("")}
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
async function openBeleg(id, titel, pos) {
  $("belegTitel").textContent = titel || "Original-Beleg";
  $("belegPdf").href = api(`bons/${id}/original.pdf`);
  $("belegInhalt").innerHTML = `<div class="empty">Beleg wird geladen …</div>`;
  $("beleg").hidden = false;
  try {
    const [info, marken] = await Promise.all([get(`bons/${id}/original`), pos ? get(`bons/${id}/markierung?pos=${pos}`).catch(() => []) : []]);
    $("belegInhalt").innerHTML = Array.from({ length: info.seiten }, (_, i) =>
      `<div class="seite"><img src="${api(`bons/${id}/seite/${i + 1}.png?v=5`)}" alt="Seite ${i + 1}">${marken.filter((m) => m.seite === i + 1).map((m) =>
        `<span class="marke" style="left:${(m.x0 * 100 - 1.2).toFixed(2)}%;top:${(m.y0 * 100 - 0.35).toFixed(2)}%;width:${((m.x1 - m.x0) * 100 + 2.4).toFixed(2)}%;height:${((m.y1 - m.y0) * 100 + 0.7).toFixed(2)}%"></span>`).join("")}</div>`).join("");
    const erste = $("belegInhalt").querySelector(".marke");
    if (erste) {
      const img = erste.parentElement.querySelector("img");
      const zeigen = () => erste.scrollIntoView({ block: "center" });
      img.complete ? zeigen() : img.addEventListener("load", zeigen, { once: true });
    }
  } catch (err) {
    $("belegInhalt").innerHTML = `<div class="status error">${esc(err.message)}</div>`;
  }
}
function closeBeleg() { $("beleg").hidden = true; }

// --- Ereignisse ----------------------------------------------------------------------
document.addEventListener("click", (e) => {
  if (e.target.closest("[data-belegclose]")) { closeBeleg(); return; }
  const ge = e.target.closest("[data-gruppe-edit]");
  if (ge) { e.stopPropagation(); gruppePicker(ge.dataset.gruppeEdit, ge.dataset.name, ge.dataset.current); return; }
  const bl = e.target.closest("[data-beleg]");
  if (bl) { openBeleg(bl.dataset.beleg, bl.dataset.titel, bl.dataset.pos); return; }
  const tab = e.target.closest(".tab");
  if (tab) { state.tab = tab.dataset.tab; state.gruppe = ""; state.zeitraumVonBis = null; render(); return; }
  const z = e.target.closest("[data-z]");
  if (z) { state.zeitraum = z.dataset.z; state.zeitraumVonBis = null; render(); return; }
  const r = e.target.closest("[data-r]");
  if (r) { state.raster = r.dataset.r; state.auswahl = null; render(); return; }
  const rk = e.target.closest("[data-reise]");
  if (rk) { state.reise = rk.dataset.reise; renderBons(); window.scrollTo(0, 0); return; }
  if (e.target.closest("[data-reiseweg]")) { state.reise = ""; renderBons(); return; }
  const rn = e.target.closest("[data-reisename]");
  if (rn) { post(`reisen/${rn.dataset.reisename}`, { name: $("reiseName").value }).then(renderBons).catch((err) => alert(err.message)); return; }
  const pa = e.target.closest("[data-pansicht]");
  if (pa) { state.pansicht = pa.dataset.pansicht; try { localStorage.setItem("kb_pansicht", state.pansicht); } catch (err) { /* egal */ } renderProdukte(); return; }
  const pgs = e.target.closest("[data-pgspeichern]");
  if (pgs) { pgSpeichern(pgs.dataset.pgspeichern, pgs.dataset.name); return; }
  const pgr = e.target.closest("[data-pgruppe]");
  if (pgr) { openProduktgruppe(pgr.dataset.pgruppe); return; }
  const eb = e.target.closest("[data-ebene]");
  if (eb) { state.ebene = eb.dataset.ebene; try { localStorage.setItem("kb_ebene", state.ebene); } catch (err) { /* egal */ } render(); return; }
  const ob = e.target.closest("[data-ober]");
  if (ob) { state.ober = ob.dataset.ober; state.zeitraumVonBis = state.auswahl ? { ...state.auswahl } : null; state.tab = "gruppen"; render(); return; }
  const go = e.target.closest("[data-goto]");
  if (go) { state.tab = go.dataset.goto; render(); return; }
  const g = e.target.closest(".hbar");
  if (g) {
    state.zeitraumVonBis = state.tab === "uebersicht" && state.auswahl ? { ...state.auswahl } : state.tab === "gruppen" ? state.zeitraumVonBis : null;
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
    haNavigate(target);
  });
}

// --- Bon per Foto ---------------------------------------------------------------------
const foto = { dateien: [], entwurf: null, bon: null, doppelt: null };
const zahl = (t) => { const v = parseFloat(String(t ?? "").replace(/\s|€/g, "").replace(",", ".")); return Number.isFinite(v) ? v : null; };
const komma = (v) => v == null ? "" : Number(v).toFixed(2).replace(".", ",");

function bildLaden(datei) {
  return new Promise((ok, fehler) => {
    const url = URL.createObjectURL(datei), img = new Image();
    img.onload = () => ok({ img, url });
    img.onerror = () => { URL.revokeObjectURL(url); fehler(new Error("Dieses Bild kann ich nicht öffnen")); };
    img.src = url;
  });
}
function jpeg(canvas, q = 0.85) { return new Promise((ok) => canvas.toBlob(ok, "image/jpeg", q)); }
function zeichnen(img, sx, sy, sw, sh, max) {
  const f = Math.min(1, max / Math.max(sw, sh)), c = document.createElement("canvas");
  c.width = Math.round(sw * f); c.height = Math.round(sh * f);
  c.getContext("2d").drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}
// Original fürs Archiv; lange Bons zusätzlich in überlappende Teile, damit die KI die Schrift groß genug sieht
async function fotoVorbereiten(datei) {
  const { img, url } = await bildLaden(datei);
  try {
    const w = img.naturalWidth, h = img.naturalHeight;
    const original = await jpeg(zeichnen(img, 0, 0, w, h, 2400), 0.82);
    const klein = await jpeg(zeichnen(img, 0, 0, w, h, 360), 0.7);
    const teile = [];
    const n = h > w * 2 ? Math.min(4, Math.ceil(h / (w * 1.5))) : 1;
    if (n > 1) {
      const hoch = h / n, ueber = hoch * 0.12;
      for (let i = 0; i < n; i++) {
        const y0 = Math.max(0, i * hoch - ueber), y1 = Math.min(h, (i + 1) * hoch + ueber);
        teile.push(await jpeg(zeichnen(img, 0, y0, w, y1 - y0, 1568)));
      }
    } else {
      teile.push(await jpeg(zeichnen(img, 0, 0, w, h, 1568)));
    }
    return { original, teile, klein, vorschau: URL.createObjectURL(klein) };
  } finally { URL.revokeObjectURL(url); }
}

function fotoStart() {
  foto.dateien = []; foto.entwurf = null; foto.bon = null;
  $("fotoInput").value = "";
  $("fotoInput").click();
}
async function fotosGewaehlt(liste) {
  const neu = Array.from(liste || []).slice(0, 6 - foto.dateien.length);
  if (!neu.length) return;
  openSheet(`<h2>Bon fotografieren</h2><div class="laedt"><div class="kreis"></div>Foto wird vorbereitet …</div>`);
  try {
    for (const d of neu) foto.dateien.push(await fotoVorbereiten(d));
  } catch (err) {
    openSheet(`<h2>Bon fotografieren</h2><div class="status error">${esc(err.message)}</div>`);
    return;
  }
  fotoAuswahl();
}
function fotoAuswahl() {
  openSheet(`<h2>Bon fotografieren</h2>
    <p class="meta">Ganzer Bon gut lesbar im Bild? Bei einem langen Bon kannst du ihn in mehreren Fotos von oben nach unten aufnehmen.</p>
    <div class="foto-vorschau">${foto.dateien.map((f, i) => `<figure><img src="${f.vorschau}" alt="Foto ${i + 1}"><button data-fotoweg="${i}" aria-label="Foto entfernen">✕</button></figure>`).join("")}</div>
    <div class="actions">${foto.dateien.length < 6 ? `<button class="btn" data-fotomehr>＋ Weiteres Foto</button>` : ""}</div>
    ${foto.dateien.length ? `<button class="btn primary gross" data-fotosenden>Senden</button>` : ""}
    <p class="note">Der Bon kommt in den Eingang und wird dort im Hintergrund gelesen. Prüfen und mit OK übernehmen kannst du ihn später.</p>`);
}
async function fotoSenden() {
  openSheet(`<h2>Bon fotografieren</h2><div class="laedt"><div class="kreis"></div>Wird gesendet …</div>`);
  const fd = new FormData();
  foto.dateien.forEach((f, i) => {
    fd.append("bild", f.original, `foto${i}.jpg`);
    f.teile.forEach((t, k) => fd.append("teil", t, `teil${i}_${k}.jpg`));
  });
  if (foto.dateien[0]) fd.append("vorschau", foto.dateien[0].klein, "vorschau.jpg");
  try {
    const r = await fetch(api("eingang"), { method: "POST", body: fd });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `Fehler ${r.status}`);
  } catch (err) {
    openSheet(`<h2>Bon fotografieren</h2><div class="status error">Nicht gesendet: ${esc(err.message)}</div>
      <div class="actions"><button class="btn primary" data-fotosenden>Noch einmal senden</button><button class="btn" data-fotoneu>Neues Foto</button></div>`);
    return;
  }
  foto.dateien = [];
  loadStatus();
  openSheet(`<div class="gesendet"><div class="haken">✓</div><h2>Gesendet</h2>
    <p class="meta">Der Bon wird jetzt gelesen und wartet im Eingang auf dein OK.</p></div>
    <button class="btn primary gross" data-fotoneu>📷 Noch ein Bon</button>
    <div class="actions" style="justify-content:center"><button class="btn" data-fertig>Fertig</button><button class="btn" data-eingang>📥 Eingang ansehen</button></div>`);
}

// --- Eingang: gesendete Fotos prüfen und übernehmen ----------------------------------
let eingangTimer = null;
function eingangBar() {
  const n = (state.status && state.status.eingang) || 0, b = $("eingangBar");
  b.hidden = !n || state.tab === "eingang";
  $("eingangZahl").hidden = !n; $("eingangZahl").textContent = n;
  b.innerHTML = `📥 <b>Eingang:</b> ${n} ${n === 1 ? "Beleg wartet" : "Belege warten"} auf dein OK <span>›</span>`;
}
function eingangAnzeigen() {
  closeSheet();
  state.tab = "eingang";
  render();
}
async function renderEingang() {
  clearTimeout(eingangTimer);
  const liste = await get("eingang");
  if (state.tab !== "eingang") return;
  const zeile = (e) => {
    if (e.typ === "zahlung") return zahlungZeile(e);
    const bild = `<img src="${api(`eingang/${e.id}/bild/vorschau.jpg`)}" alt="Foto ansehen" loading="lazy" data-fotozeigen="${e.id}" data-n="${e.bilder}">`;
    if (e.status === "wartet" || e.status === "liest") {
      return `<div class="eingang-zeile">${bild}<div class="info"><b>Wird gelesen …</b><small>gesendet ${zeitpunkt(e.eingang)}</small></div><div class="kreis klein"></div></div>`;
    }
    if (e.status === "fehler") {
      return `<div class="eingang-zeile">${bild}<div class="info"><b>Nicht gelesen</b><small class="warn">${esc(e.fehler || "")}</small><small>gesendet ${zeitpunkt(e.eingang)}</small></div>
        <div class="knoepfe senkrecht"><button class="btn" data-nochmal="${e.id}">Nochmal lesen</button><button class="btn danger" data-eingangweg="${e.id}">Verwerfen</button></div></div>`;
    }
    const pruef = e.passt ? `<span class="ok">✓ Summe passt</span>` : `<span class="warn">⚠ ${eur((e.positionen_summe || 0) - (e.summe || 0))} Abweichung</span>`;
    return `<div class="eingang-zeile klickbar" data-eingangoeffnen="${e.id}">${bild}
      <div class="info"><b>${esc(e.laden || "?")} · ${e.datum ? datum(e.datum) : "?"} · ${eur(e.summe)}</b>
        <small>${e.artikel} Artikel · ${pruef}${e.doppelt ? ` · <span class="warn">schon vorhanden?</span>` : ""}</small></div>
      <div class="knoepfe">${e.passt && !e.doppelt ? `<button class="btn primary" data-eingangok="${e.id}">OK</button>` : `<button class="btn" data-eingangoeffnen="${e.id}">Prüfen</button>`}</div></div>`;
  };
  $("view").innerHTML = `<section class="card">
    <div class="card-head"><h2>📥 Eingang</h2><button class="btn primary" data-fotoneu>📷 Bon fotografieren</button></div>
    ${liste.length ? `<p class="note" style="margin:0 0 6px">Tippe auf einen Beleg, um ihn zu prüfen und zu korrigieren. „OK“ übernimmt ihn so, wie er gelesen wurde. Antippen des Fotos zeigt es groß.</p>${liste.map(zeile).join("")}`
      : `<p class="meta">Keine Belege im Eingang. Fotografierte Bons und Apple-Pay-Zahlungen landen hier, bis du sie mit OK übernimmst.</p>`}
  </section>
  ${applePayKarte()}`;
  if (liste.some((e) => e.status === "wartet" || e.status === "liest")) {
    eingangTimer = setTimeout(() => { if (state.tab === "eingang" && $("sheet").hidden) { loadStatus(); renderEingang(); } }, 4000);
  }
}
function fotoZeigen(id, n) {
  openSheet(`<h2>Foto</h2>${Array.from({ length: Math.max(1, n) }, (_, i) =>
    `<img src="${api(`eingang/${id}/bild/${i}.jpg`)}" alt="Foto ${i + 1}" style="width:100%;border-radius:10px;margin-bottom:8px">`).join("")}`);
}
function zeitpunkt(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? `heute ${d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}`
    : d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
}
async function eingangOeffnen(id) {
  try {
    const d = await get(`eingang/${id}`);
    foto.entwurf = d.entwurf; foto.bon = d.bon; foto.doppelt = d.doppelt; foto.bilder = d.bilder;
    fotoPruefen();
  } catch (err) { alert(err.message); }
}
async function eingangOk(id, knopf) {
  if (knopf) { knopf.disabled = true; knopf.textContent = "…"; }
  try { await post(`eingang/${id}/ok`); } catch (err) { alert(err.message); }
  await loadStatus();
  render();
}

// --- Apple Pay: Zahlungen aus der Wallet-Automation -------------------------------------
const zahlungen = {};
function zahlungBetrag(z) {
  return z.waehrung && z.waehrung !== "EUR" ? `${Number(z.betrag).toLocaleString("de-DE", { minimumFractionDigits: 2 })} ${esc(z.waehrung)}` : eur(z.betrag);
}
function zahlungZeile(z) {
  zahlungen[z.zid] = z;
  const wann = `${datum(z.datum)}${z.uhrzeit ? ", " + esc(z.uhrzeit) : ""}`;
  if (z.status === "wartet_mail") {
    return `<div class="eingang-zeile klickbar leise" data-zahlung="${z.zid}"><div class="zicon">💳</div>
      <div class="info"><b>${esc(z.laden || z.haendler_roh)} · ${wann} · ${zahlungBetrag(z)}</b>
        <small>Apple Pay · wartet auf den Bon per Mail</small></div></div>`;
  }
  return `<div class="eingang-zeile klickbar" data-zahlung="${z.zid}"><div class="zicon">💳</div>
    <div class="info"><b>${esc(z.laden || z.haendler_roh)} · ${wann} · ${zahlungBetrag(z)}</b>
      <small>Apple Pay${z.karte ? " · " + esc(z.karte) : ""} · ${esc(z.warengruppe || "Kategorie wird ermittelt …")}</small>
      ${z.waehrung !== "EUR" ? `<small class="warn">Betrag in ${esc(z.waehrung)} – wird ohne Umrechnung gezählt</small>` : ""}</div>
    <div class="knoepfe"><button class="btn primary" data-zahlungok="${z.zid}">OK</button></div></div>`;
}
function zahlungOeffnen(zid) {
  const z = zahlungen[zid];
  if (!z) return;
  const gruppen = state.status.warengruppen;
  openSheet(`<h2>💳 Apple-Pay-Zahlung</h2>
    <div class="meta">${datum(z.datum)}${z.uhrzeit ? ", " + esc(z.uhrzeit) + " Uhr" : ""} · ${zahlungBetrag(z)}${z.karte ? " · " + esc(z.karte) : ""}</div>
    <p class="note">Von Apple gemeldet: „${esc(z.haendler_roh)}“</p>
    ${z.status === "wartet_mail" ? `<div class="status">Von diesem Laden kommen Bons per Mail. Die Zahlung wartet bis zu 2 Tage auf den Mail-Bon und wird dann automatisch mit ihm verbunden. Du kannst sie aber auch jetzt übernehmen.</div>` : ""}
    <div class="felder">
      <label class="breit">Laden<input id="zLaden" value="${esc(z.laden || "")}" autocomplete="off"></label>
      <label class="breit">Warengruppe<select id="zGruppe">${gruppen.map((g) => `<option${g === (z.warengruppe || "Sonstiges") ? " selected" : ""}>${esc(g)}</option>`).join("")}</select></label>
    </div>
    <div class="actions">
      <button class="btn primary" data-zahlungspeichern="${z.zid}">OK, als Ausgabe übernehmen</button>
      <button class="btn" data-fotoneu>📷 Bon dazu fotografieren</button>
      <button class="btn danger" data-zahlungweg="${z.zid}">Verwerfen</button>
    </div>
    <p class="note">Mit Foto bekommst du die einzelnen Artikel. Die Zahlung wird dann automatisch mit dem Bon verbunden und nur einmal gezählt. Das gilt auch, wenn später ein Bon per Mail kommt.</p>`);
}
async function zahlungOk(zid, knopf, felder) {
  if (knopf) { knopf.disabled = true; knopf.textContent = "…"; }
  try { await post(`zahlungen/${zid}/ok`, felder || {}); } catch (err) { alert(err.message); }
  closeSheet(); await loadStatus(); render();
}
async function zahlungWeg(zid) {
  if (!confirm("Diese Zahlung verwerfen? Sie wird nicht gezählt.")) return;
  try { await post(`zahlungen/${zid}/verwerfen`); } catch (err) { alert(err.message); }
  closeSheet(); await loadStatus(); render();
}
function applePayKarte() {
  const a = (state.status && state.status.applepay) || {};
  if (a.anzahl) {
    return `<section class="card"><div class="card-head"><h2>💳 Apple Pay</h2><button class="btn" data-applepayhilfe>Anleitung</button></div>
      <p class="meta" style="margin:0">${a.empfang ? "✓ Empfang aktiv" : "⚠ Keine Verbindung zu Home Assistant"} · ${a.anzahl} ${a.anzahl === 1 ? "Zahlung" : "Zahlungen"} erhalten${a.letzte ? `, zuletzt ${zeitpunkt(a.letzte)}` : ""}</p></section>`;
  }
  return `<section class="card"><div class="card-head"><h2>💳 Apple Pay</h2></div>
    <p class="meta" style="margin:0 0 10px">Zahlungen mit Apple Pay können automatisch hier landen. Dafür brauchst du einmal eine Automation in der Kurzbefehle-App.</p>
    <button class="btn primary" data-applepayhilfe>Einrichten</button>
    ${a.empfang === false ? `<p class="note warn">Die App ist gerade nicht mit Home Assistant verbunden.</p>` : ""}</section>`;
}
function applePayHilfe() {
  openSheet(`<h2>💳 Apple Pay einrichten</h2>
    <p class="meta">Einmalig auf dem iPhone in der App <b>Kurzbefehle</b>:</p>
    <ol class="anleitung">
      <li>Unten <b>Automation</b> → <b>+</b> (oben rechts) → <b>Transaktion</b>.</li>
      <li>Bei <b>Karte</b> deine Karten in Wallet auswählen. Bei <b>Kategorie</b> und <b>Händler</b> nichts einschränken. <b>Sofort ausführen</b> wählen, <b>Bei Ausführung mitteilen</b> aus. → <b>Weiter</b>.</li>
      <li><b>Neuer leerer Kurzbefehl</b> → Aktion suchen: <b>Ereignis auslösen</b> (englisch „Fire Event“) von der App <b>Home Assistant</b>.</li>
      <li>Bei <b>Ereignis</b> eintragen: <code>kassenbons_zahlung</code></li>
      <li>Bei <b>Ereignisdaten</b> diesen Text eintragen und die drei Platzhalter durch die blauen Variablen der <b>Kurzbefehleingabe</b> ersetzen (antippen → <b>Kurzbefehleingabe</b> → Eigenschaft <b>Händler</b>, <b>Betrag</b>, <b>Karte</b>):
        <pre>{"haendler": "HÄNDLER",
 "betrag": "BETRAG",
 "karte": "KARTE"}</pre></li>
      <li><b>Fertig</b>. Bei der ersten Zahlung fragt das iPhone evtl. einmal, ob der Kurzbefehl Home Assistant nutzen darf – erlauben.</li>
    </ol>
    <p class="note">Ab dann landet jede Apple-Pay-Zahlung nach ein paar Sekunden hier im Eingang. Zahlungen bei Läden, die Bons per Mail schicken (${esc(((state.status && state.status.laeden_mail) || []).join(", ") || "EDEKA, REWE")}), warten auf den Mail-Bon und werden mit ihm verbunden.</p>
    <p class="note">Es kommen nur Zahlungen mit Apple Pay am iPhone oder an der Watch an, nicht mit der echten Karte.</p>`);
}

function posZeile(p, i) {
  const gruppen = state.status.warengruppen;
  const art = p.art || "artikel";
  return `<div class="pos" data-i="${i}">
    <input class="produkt" value="${esc(p.produkt || p.name || "")}" placeholder="Artikel" aria-label="Artikel">
    <input class="preis" inputmode="decimal" value="${komma(p.preis)}" aria-label="Preis">
    <button class="weg" data-posweg="${i}" aria-label="Position entfernen">✕</button>
    ${art === "artikel"
      ? `<select class="gruppe" aria-label="Warengruppe">${Object.entries(state.status.kategorien || { "": gruppen }).map(([kat, gs]) => `<optgroup label="${esc(kat)}">${gs.map((g) => `<option${g === p.warengruppe ? " selected" : ""}>${esc(g)}</option>`).join("")}</optgroup>`).join("")}</select>`
      : `<span class="art">${{ rabatt: "Rabatt", pfand: "Pfand", pfandrueckgabe: "Pfandrückgabe" }[art] || art}</span>`}
    ${p.menge && p.menge !== 1 ? `<span class="menge">${Number(p.menge).toLocaleString("de-DE")} ${esc(p.einheit || "")}${p.einzelpreis ? " × " + eur(p.einzelpreis) : ""}</span>` : ""}
  </div>`;
}
function fotoPruefen() {
  const b = foto.bon, vorschlaege = [...new Set([...(state.status.laeden_vorschlag || []), ...(state.status.laeden || [])])];
  openSheet(`<h2>Bon prüfen</h2>
    <div class="foto-vorschau">${Array.from({ length: foto.bilder || 0 }, (_, i) => `<a href="${api(`eingang/${foto.entwurf}/bild/${i}.jpg`)}" target="_blank" rel="noopener"><img src="${api(`eingang/${foto.entwurf}/bild/${i}.jpg`)}" alt="Foto ${i + 1}"></a>`).join("")}</div>
    ${foto.doppelt ? `<div class="status error">Am ${datum(foto.doppelt.datum)} gibt es schon einen Bon von ${esc(foto.doppelt.laden)} über ${eur(foto.doppelt.summe)}. Ist das derselbe Einkauf?</div>` : ""}
    <div class="felder">
      <label>Laden<input id="fLaden" list="ladenListe" value="${esc(b.laden || "")}" autocapitalize="characters"></label>
      <label>Summe laut Bon<input id="fSumme" inputmode="decimal" value="${komma(b.summe)}"></label>
      <label>Datum<input id="fDatum" type="date" value="${esc(b.datum || "")}"></label>
      <label>Uhrzeit<input id="fZeit" type="time" value="${esc(b.uhrzeit || "")}"></label>
      <label class="breit">Filiale / Ort<input id="fFiliale" value="${esc(b.filiale || "")}"></label>
    </div>
    <datalist id="ladenListe">${vorschlaege.map((l) => `<option value="${esc(l)}">`).join("")}</datalist>
    <div class="card"><div class="card-head"><h2>Positionen</h2><button class="btn" data-posneu>＋ Position</button></div>
      <div id="posListe">${(b.positionen || []).map(posZeile).join("")}</div></div>
    <div class="abgleich"><div class="zeile" id="fAbgleich"></div>
      <div class="actions" style="margin:0"><button class="btn primary" data-fotospeichern style="flex:1">OK, übernehmen</button><button class="btn" data-fotozurueck>Später</button><button class="btn danger" data-fotoverwerfen>Verwerfen</button></div></div>`);
  fotoAbgleich();
}
function fotoEinsammeln() {
  const b = foto.bon;
  b.laden = $("fLaden").value.trim().toUpperCase();
  b.summe = zahl($("fSumme").value);
  b.datum = $("fDatum").value; b.uhrzeit = $("fZeit").value; b.filiale = $("fFiliale").value.trim();
  document.querySelectorAll("#posListe .pos").forEach((el) => {
    const p = b.positionen[Number(el.dataset.i)];
    p.produkt = el.querySelector(".produkt").value.trim();
    p.preis = zahl(el.querySelector(".preis").value);
    const g = el.querySelector(".gruppe");
    if (g) p.warengruppe = g.value;
  });
  return b;
}
function fotoAbgleich() {
  if (!$("fAbgleich")) return;
  const b = fotoEinsammeln();
  const pos = Math.round(b.positionen.reduce((a, p) => a + (p.preis || 0), 0) * 100) / 100;
  const ok = b.summe == null || Math.abs(pos - b.summe) <= 0.05;
  $("fAbgleich").innerHTML = `<span>Positionen: <b>${eur(pos)}</b></span>` + (b.summe == null ? "" : ok
    ? `<span class="ok">✓ passt zur Summe</span>`
    : `<span class="warn">⚠ ${eur(pos - b.summe)} Abweichung</span>`);
}
async function fotoSpeichern() {
  const b = fotoEinsammeln();
  if (!b.laden) { alert("Bitte den Laden angeben."); return; }
  try {
    await post(`foto/${foto.entwurf}/speichern`, { bon: b });
  } catch (err) { alert(err.message); return; }
  foto.entwurf = null;
  await loadStatus();
  eingangAnzeigen();
}
async function fotoVerwerfen(id) {
  if (!confirm("Diesen Beleg verwerfen? Das Foto wird gelöscht.")) return false;
  await post(`foto/${id || foto.entwurf}/verwerfen`).catch(() => {});
  foto.entwurf = null;
  await loadStatus();
  eingangAnzeigen();
  return true;
}
async function bonLoeschen(id) {
  if (!confirm("Diesen Eintrag löschen? Er wird dann nicht mehr gezählt.")) return;
  const r = await fetch(api(`bons/${id}`), { method: "DELETE" });
  if (!r.ok) { alert((await r.json().catch(() => ({}))).error || "Löschen fehlgeschlagen"); return; }
  closeSheet(); await loadStatus(); render();
}

$("fotoButton").addEventListener("click", fotoStart);
$("eingangBar").addEventListener("click", eingangAnzeigen);
$("fotoInput").addEventListener("change", (e) => fotosGewaehlt(e.target.files));
document.addEventListener("input", (e) => { if (e.target.closest("#sheetContent .pos, #fSumme")) fotoAbgleich(); });
document.addEventListener("click", (e) => {
  const t = e.target;
  if (t.closest("[data-fotomehr]")) { $("fotoInput").value = ""; $("fotoInput").click(); return; }
  if (t.closest("[data-fotoneu]")) { fotoStart(); return; }
  const weg = t.closest("[data-fotoweg]");
  if (weg) { foto.dateien.splice(Number(weg.dataset.fotoweg), 1); fotoAuswahl(); return; }
  if (t.closest("[data-fotosenden]")) { fotoSenden(); return; }
  if (t.closest("[data-eingang]")) { eingangAnzeigen(); return; }
  if (t.closest("[data-fotozurueck]")) { eingangAnzeigen(); return; }
  const fz = t.closest("[data-fotozeigen]");
  if (fz) { e.stopPropagation(); fotoZeigen(fz.dataset.fotozeigen, Number(fz.dataset.n || 1)); return; }
  if (t.closest("[data-fertig]")) { if (!fertigZurueck()) { closeSheet(); render(); } return; }
  const eo = t.closest("[data-eingangok]");
  if (eo) { e.stopPropagation(); eingangOk(eo.dataset.eingangok, eo); return; }
  const nm = t.closest("[data-nochmal]");
  if (nm) { post(`eingang/${nm.dataset.nochmal}/nochmal`).then(() => { loadStatus(); render(); }); return; }
  const ew = t.closest("[data-eingangweg]");
  if (ew) { fotoVerwerfen(ew.dataset.eingangweg); return; }
  const zo = t.closest("[data-zahlungok]");
  if (zo) { e.stopPropagation(); zahlungOk(zo.dataset.zahlungok, zo); return; }
  const zs = t.closest("[data-zahlungspeichern]");
  if (zs) { zahlungOk(zs.dataset.zahlungspeichern, zs, { laden: $("zLaden").value.trim(), warengruppe: $("zGruppe").value }); return; }
  const zw = t.closest("[data-zahlungweg]");
  if (zw) { zahlungWeg(zw.dataset.zahlungweg); return; }
  if (t.closest("[data-applepayhilfe]")) { applePayHilfe(); return; }
  const zz = t.closest("[data-zahlung]");
  if (zz) { zahlungOeffnen(zz.dataset.zahlung); return; }
  const eof = t.closest("[data-eingangoeffnen]");
  if (eof) { eingangOeffnen(eof.dataset.eingangoeffnen); return; }
  const pw = t.closest("[data-posweg]");
  if (pw) { fotoEinsammeln(); foto.bon.positionen.splice(Number(pw.dataset.posweg), 1); $("posListe").innerHTML = foto.bon.positionen.map(posZeile).join(""); fotoAbgleich(); return; }
  if (t.closest("[data-posneu]")) {
    fotoEinsammeln();
    foto.bon.positionen.push({ produkt: "", preis: null, art: "artikel", warengruppe: "Sonstiges", menge: 1, einheit: "stk" });
    $("posListe").innerHTML = foto.bon.positionen.map(posZeile).join(""); fotoAbgleich();
    const l = $("posListe").querySelectorAll(".produkt"); l[l.length - 1].focus(); return;
  }
  if (t.closest("[data-fotospeichern]")) { fotoSpeichern(); return; }
  if (t.closest("[data-fotoverwerfen]")) { fotoVerwerfen(foto.entwurf); return; }
  const lb = t.closest("[data-bonloeschen]");
  if (lb) { bonLoeschen(lb.dataset.bonloeschen); return; }
}, true);

// „Fertig“ nach dem Senden: kam der Aufruf über die Schnellaufnahme (?foto=1) mit Rücksprung, dorthin zurück
function fertigZurueck() {
  try {
    const q = new URLSearchParams(window.parent.location.search);
    const z = q.get("zurueck");
    if (q.get("foto") === "1" && z && /^\/[A-Za-z0-9_\-/]*$/.test(z)) {
      haNavigate(z);
      return true;
    }
  } catch (e) { /* kein Zugriff */ }
  return false;
}

// Aus dem Dashboard mit ?foto=1 geöffnet: Aufnahme-Knopf gleich anbieten
function setupFotoLink() {
  let ja = false;
  try { ja = new URLSearchParams(window.parent.location.search).get("foto") === "1"; } catch (e) { /* kein Zugriff */ }
  if (!ja) return;
  openSheet(`<h2>Bon fotografieren</h2>
    <p class="meta">Leg den Bon flach hin, sorge für gutes Licht und nimm ihn ganz ins Bild.</p>
    <button class="btn primary gross" data-fotoneu>📷 Foto aufnehmen</button>
    ${(state.status && state.status.eingang) ? `<div class="actions" style="justify-content:center"><button class="btn" data-eingang>📥 Eingang (${state.status.eingang})</button></div>` : ""}`);
}

// --- Home Assistant: Kiosk-Modus und Navigation über die offizielle Nachrichten-Schnittstelle ---
// Geöffnet aus Dashboard oder iPhone-Kurzbefehl (?zurueck=…, ?foto=1 oder ?kiosk=1): ohne HA-Kopfzeile und Seitenleiste.
function haParams() {
  try { return new URLSearchParams(window.parent.location.search); } catch (e) { return new URLSearchParams(); }
}
function haKiosk() {
  const q = haParams();
  const an = q.get("kiosk") === "1" || q.has("zurueck") || q.get("foto") === "1" || q.get("eingang") === "1" || q.has("bon");
  if (an && window.parent !== window) {
    window.parent.postMessage({ type: "home-assistant/subscribe-properties", kioskMode: true }, "*");
  }
}
function haNavigate(pfad) {
  if (window.parent === window) { location.href = pfad; return; }
  // Kiosk-Modus beenden, dann wechseln (HA schaltet ihn beim Verlassen der Seite ohnehin ab)
  window.parent.postMessage({ type: "home-assistant/unsubscribe-properties" }, "*");
  window.parent.postMessage({ type: "home-assistant/navigate", path: pfad }, "*");
  // Ältere HA-Versionen ohne Nachrichten-Schnittstelle
  setTimeout(() => {
    try {
      if (window.parent.location.pathname.startsWith("/1a52d194_")) {
        window.parent.history.pushState(null, "", pfad);
        window.parent.dispatchEvent(new CustomEvent("location-changed", { detail: { replace: false } }));
      }
    } catch (e) { /* egal */ }
  }, 400);
}
haKiosk();

setupBack();
if (haParams().get("eingang") === "1") state.tab = "eingang";
if (["uebersicht", "gruppen", "produkte", "bons", "eingang"].includes(haParams().get("tab"))) state.tab = haParams().get("tab");
(async () => {
  await loadStatus(); render(); setupFotoLink();
  const bon = haParams().get("bon");
  if (bon && /^\d+$/.test(bon)) openBon(Number(bon));
})();
setInterval(() => { if (document.visibilityState === "visible") loadStatus(); }, 30000);
