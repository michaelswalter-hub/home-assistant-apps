"use strict";

const api = (path) => `api/${path}`;
const $ = (id) => document.getElementById(id);
const state = { meta: null, category: "_auswahl", mails: [], counts: {}, selecting: false, selected: new Set() };

function esc(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
}

async function getJSON(path, options) {
  const res = await fetch(api(path), options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Fehler ${res.status}`);
  return data;
}

function post(path, body) {
  return getJSON(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
}

function notice(text, isError) {
  const el = $("notice");
  if (!text) { el.hidden = true; return; }
  el.hidden = false;
  el.className = "notice" + (isError ? " error" : "");
  el.textContent = text;
}

// --- Kurzmeldung mit Rückgängig ---------------------------------------------
let toastTimer = null;
function toast(text, undo) {
  const el = $("toast");
  el.innerHTML = `<span>${esc(text)}</span>${undo ? `<button id="undoButton">Rückgängig</button>` : ""}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, undo ? 7000 : 3000);
  if (undo) {
    $("undoButton").addEventListener("click", async () => {
      el.hidden = true;
      try { await undo(); toast("Rückgängig gemacht"); } catch (err) { notice(err.message, true); }
      loadMails();
    });
  }
}

function fmtDate(iso) {
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) {
    return d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
}

function fmtDeadline(iso) {
  const d = new Date(iso + "T12:00:00");
  return d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit" });
}

const catLabel = (cat) => state.meta.categories[cat] || cat;
const catBadge = (cat) => `<span class="badge cat" style="background:var(--c-${esc(cat)})">${esc(catLabel(cat))}</span>`;

// --- Liste -----------------------------------------------------------------
function hasAuswahl() { return state.meta.category_list.some((c) => c.auswahl); }

function renderChips() {
  const c = state.counts;
  const total = Object.entries(c).filter(([k]) => !k.startsWith("_")).reduce((a, [, n]) => a + n, 0);
  const chips = [];
  if (hasAuswahl()) chips.push(["_auswahl", "Meine Auswahl", c._auswahl || 0]);
  chips.push(["", "Alle", total], ["_starred", "★ Wichtig", c._starred || 0]);
  state.meta.category_list.forEach((k) => chips.push([k.key, k.label, c[k.key] || 0]));
  const color = (key) => key === "" || key === "_auswahl" ? "var(--accent)" : key === "_starred" ? "#f5a524" : `var(--c-${key})`;
  $("categoryChips").innerHTML = chips.map(([key, label, n]) =>
    `<button class="chip${state.category === key ? " active" : ""}" data-cat="${esc(key)}" style="--c:${color(key)}">${esc(label)}${n ? `<span class="n">${n}</span>` : ""}</button>`
  ).join("") + `<button class="chip edit" data-edit="1" title="Kategorien anpassen">✎ Anpassen</button>`;
}

function applyColors() {
  const root = document.documentElement;
  state.meta.category_list.forEach((c) => root.style.setProperty(`--c-${c.key}`, c.color));
}

async function reloadMeta() {
  state.meta = await getJSON("meta");
  applyColors();
  if (state.category === "_auswahl" && !hasAuswahl()) state.category = "";
  if (state.category && !state.category.startsWith("_") && !state.meta.categories[state.category]) state.category = "";
}

function quickBar(m) {
  return `<div class="quick">
    <button class="q${m.flagged ? " on" : ""}" data-q="star" title="Wichtig">${m.flagged ? "★" : "☆"}<span>Wichtig</span></button>
    <button class="q${m.category === "werbung" ? " on" : ""}" data-q="werbung" title="Werbung">⊘<span>Werbung</span></button>
    <button class="q" data-q="sort" title="Kategorie">▦<span>Kategorie</span></button>
    <button class="q" data-q="${m.seen ? "unread" : "read"}" title="${m.seen ? "Ungelesen" : "Gelesen"}">${m.seen ? "●" : "✓"}<span>${m.seen ? "Ungelesen" : "Gelesen"}</span></button>
    <button class="q" data-q="archive" title="Archivieren">⇩<span>Archiv</span></button>
  </div>`;
}

function renderList() {
  const list = $("mailList");
  document.body.classList.toggle("selecting", state.selecting);
  if (!state.mails.length) {
    list.innerHTML = `<div class="empty">${$("readToggle").checked ? "Keine Mails in dieser Ansicht." : "Keine ungelesenen Mails 🎉<br><small>Schalte „Gelesene anzeigen“ ein, um alle zu sehen.</small>"}</div>`;
    renderSelectBar();
    return;
  }
  list.innerHTML = state.mails.map((m) => {
    const imp = m.flagged ? "flagged" : m.importance >= 75 ? "imp-high" : m.importance >= 55 ? "imp-mid" : "";
    const badges = [catBadge(m.category)];
    if (m.deadline) badges.push(`<span class="badge deadline">bis ${fmtDeadline(m.deadline)}</span>`);
    if (state.meta.accounts.length > 1) badges.push(`<span class="badge">${esc(m.account)}</span>`);
    if (m.attachments.length) badges.push(`<span class="badge">📎 ${m.attachments.length}</span>`);
    const sel = state.selected.has(m.id);
    return `<div class="mail ${m.seen ? "" : "unread"} ${imp}${sel ? " selected" : ""}" data-id="${m.id}">
      <div class="bar"></div>
      <div class="mail-main">
        <div class="mail-head">
          ${state.selecting ? `<span class="check">${sel ? "✔" : ""}</span>` : ""}
          <span class="from">${m.flagged ? "★ " : ""}${esc(m.from_name || m.from_addr)}</span><span class="date">${fmtDate(m.date)}</span>
        </div>
        <div class="subject">${esc(m.subject)}</div>
        <div class="preview">${esc(m.summary || m.snippet)}</div>
        <div class="badges">${badges.join("")}</div>
        ${state.selecting ? "" : quickBar(m)}
      </div>
    </div>`;
  }).join("");
  renderSelectBar();
}

function renderSelectBar() {
  const bar = $("selectBar");
  bar.hidden = !state.selecting;
  if (!state.selecting) return;
  const n = state.selected.size;
  bar.innerHTML = `<div class="sel-top"><b>${n} ausgewählt</b>
      <button class="link" data-b="all">Alle</button><button class="link" data-b="done">Fertig</button></div>
    <div class="quick big">
      <button class="q" data-b="star"${n ? "" : " disabled"}>★<span>Wichtig</span></button>
      <button class="q" data-b="werbung"${n ? "" : " disabled"}>⊘<span>Werbung</span></button>
      <button class="q" data-b="sort"${n ? "" : " disabled"}>▦<span>Kategorie</span></button>
      <button class="q" data-b="read"${n ? "" : " disabled"}>✓<span>Gelesen</span></button>
      <button class="q" data-b="archive"${n ? "" : " disabled"}>⇩<span>Archiv</span></button>
      <button class="q danger" data-b="trash"${n ? "" : " disabled"}>🗑<span>Löschen</span></button>
    </div>`;
}

let loadTimer = null;
async function loadMails() {
  const params = new URLSearchParams();
  if (state.category === "_starred") params.set("starred", "1");
  else if (state.category === "_auswahl") params.set("auswahl", "1");
  else if (state.category) params.set("category", state.category);
  if ($("accountSelect").value) params.set("account", $("accountSelect").value);
  if (!$("readToggle").checked) params.set("unread", "1");
  if ($("searchInput").value.trim()) params.set("q", $("searchInput").value.trim());
  params.set("sort", $("sortSelect").value);
  try {
    const data = await getJSON(`mails?${params}`);
    state.mails = data.mails;
    state.counts = data.unread_by_category;
    const ids = new Set(state.mails.map((m) => m.id));
    state.selected = new Set([...state.selected].filter((id) => ids.has(id)));
    renderChips();
    renderList();
  } catch (err) {
    notice(err.message, true);
  }
}

// --- Aktionen ----------------------------------------------------------------
const DONE_TEXT = {
  star: "Wichtig-Markierung geändert", werbung: "Als Werbung markiert (auch künftig)",
  category: "Kategorie gemerkt (auch künftig)", read: "Als gelesen markiert",
  unread: "Als ungelesen markiert", archive: "Archiviert", trash: "In den Papierkorb gelegt",
  important: "Gemerkt", paperless: "An Paperless übergeben",
};

async function act(id, action, value) {
  const res = await post(`mails/${id}/action`, { action, value });
  const undo = res.undo ? () => post(`mails/${id}/action`, res.undo) : null;
  const text = action === "star" ? (res.flagged ? "Als wichtig markiert" : "Nicht mehr als wichtig markiert")
    : action === "paperless" ? (res.pdfs ? `${res.pdfs === 1 ? "PDF" : res.pdfs + " PDFs"} an Paperless übergeben` : res.mail ? "Mail an Paperless übergeben – wird dort zum PDF" : "Nichts übergeben")
    : DONE_TEXT[action] || "Erledigt";
  toast(text, undo);
  return res;
}

async function quick(id, action, value) {
  const card = document.querySelector(`.mail[data-id="${id}"]`);
  if (card && ["archive", "trash"].includes(action)) card.classList.add("leaving");
  try { await act(id, action, value); } catch (err) { notice(err.message, true); }
  loadMails();
}

async function bulk(action, value) {
  const ids = [...state.selected];
  if (!ids.length) return;
  if (action === "trash" && !confirm(`${ids.length} Mails in den Papierkorb legen?`)) return;
  try {
    const res = await post("bulk", { ids, action, value });
    toast(`${res.done} Mails: ${DONE_TEXT[action] || "erledigt"}`.replace(" (auch künftig)", ""));
    if (res.errors.length) notice(res.errors.join(" · "), true);
  } catch (err) { notice(err.message, true); }
  state.selected.clear();
  state.selecting = false;
  loadMails();
}

function categoryPicker(current, onPick) {
  const el = $("picker");
  el.innerHTML = `<div class="picker-backdrop" data-pclose></div>
    <div class="picker-panel"><div class="picker-title">Kategorie wählen<button class="link" data-pclose>Abbrechen</button></div>
      <div class="picker-grid">${Object.entries(state.meta.categories).map(([k, v]) =>
        `<button class="pick${k === current ? " current" : ""}" data-pick="${esc(k)}" style="--c:var(--c-${esc(k)})">${esc(v)}</button>`).join("")}</div>
      <p class="learn">Gilt für alle Mails dieses Absenders und wird gelernt.</p>
    </div>`;
  el.hidden = false;
  el.onclick = (e) => {
    if (e.target.closest("[data-pclose]")) { el.hidden = true; return; }
    const b = e.target.closest("[data-pick]");
    if (b) { el.hidden = true; onPick(b.dataset.pick); }
  };
}

// --- Detail ----------------------------------------------------------------
function openSheet(html) {
  $("sheetContent").innerHTML = html;
  $("sheet").hidden = false;
  $("sheet").querySelector(".sheet-panel").scrollTop = 0;
}
function closeSheet() { $("sheet").hidden = true; }

function learnText(s) {
  const parts = [`${s.received} Mails erhalten`, `${s.opened} gelesen`];
  if (s.replied) parts.push(`${s.replied}× geantwortet`);
  if (s.sent_to) parts.push(`${s.sent_to}× angeschrieben`);
  if (s.starred) parts.push(`${s.starred}× als wichtig markiert`);
  if (s.ignored) parts.push(`${s.ignored}× ungelesen weggeräumt`);
  let flag = "";
  if (s.important === 1) flag = " · ⭐ wichtiger Kontakt (von dir)";
  else if (s.important === 0) flag = " · von dir als unwichtig markiert";
  else if (s.auto_important) flag = " · ⭐ automatisch als wichtiger Kontakt erkannt";
  return "Gelernt über diesen Absender: " + parts.join(", ") + flag;
}

async function openMail(id) {
  let m;
  try { m = await getJSON(`mails/${id}`); } catch (err) { notice(err.message, true); return; }
  if (!m.seen) { post(`mails/${id}/action`, { action: "read" }).then(loadMails).catch(() => {}); m.seen = true; }
  const hasPdf = m.attachments.some((a) => a.type === "application/pdf" || a.name.toLowerCase().endsWith(".pdf"));
  const important = m.sender.important === 1 || (m.sender.important === null && m.sender.auto_important);
  openSheet(`<div class="detail" data-id="${m.id}">
    <div class="badges">${catBadge(m.category)}${m.deadline ? `<span class="badge deadline">bis ${fmtDeadline(m.deadline)}</span>` : ""}<span class="badge">Wichtigkeit ${m.importance}</span><span class="badge">${esc(m.account)}</span></div>
    <h2>${esc(m.subject)}</h2>
    <div class="meta">${esc(m.from_name)} &lt;${esc(m.from_addr)}&gt; · ${new Date(m.date).toLocaleString("de-DE")}</div>
    ${m.summary ? `<div class="summary-box">${esc(m.summary)}</div>` : ""}
    <div class="quick big">
      <button class="q${m.flagged ? " on" : ""}" data-d="star">${m.flagged ? "★" : "☆"}<span>Wichtig</span></button>
      <button class="q${m.category === "werbung" ? " on" : ""}" data-d="werbung">⊘<span>Werbung</span></button>
      <button class="q" data-d="sort">▦<span>Kategorie</span></button>
      <button class="q" data-d="unread">●<span>Ungelesen</span></button>
      <button class="q" data-d="archive">⇩<span>Archiv</span></button>
      <button class="q danger" data-d="trash">🗑<span>Löschen</span></button>
    </div>
    <div class="actions">
      <button class="btn" data-d="important" data-value="${important ? "nein" : "ja"}">${important ? "⭐ Wichtiger Kontakt" : "☆ Absender als wichtigen Kontakt merken"}</button>
      <button class="btn" data-d="folders">Verschieben …</button>
      <button class="btn" data-d="paperless"${m.paperless_sent ? " disabled" : ""}>${m.paperless_sent ? "In Paperless ✓" : hasPdf ? "📄 An Paperless" : "📄 Mail an Paperless"}</button>
    </div>
    <div id="moveRow" class="row" hidden></div>
    <div class="learn">${esc(learnText(m.sender))}</div>
    ${m.attachments.length ? `<div class="learn">📎 ${m.attachments.map((a) => esc(a.name)).join(", ")}</div>` : ""}
    <div class="body">${esc(m.body || m.snippet)}</div>
  </div>`);
  $("sheetContent").dataset.account = m.account;
  $("sheetContent").dataset.category = m.category;
}

async function detailAction(id, action, value) {
  if (action === "sort") {
    categoryPicker($("sheetContent").dataset.category, async (cat) => {
      try { await act(id, "category", cat); } catch (err) { notice(err.message, true); }
      loadMails(); openMail(id);
    });
    return;
  }
  if (action === "folders") { showFolders(id, $("sheetContent").dataset.account); return; }
  if (action === "trash" && !confirm("In den Papierkorb legen?")) return;
  try { await act(id, action, value); } catch (err) { notice(err.message, true); return; }
  loadMails();
  if (["archive", "trash", "move", "unread"].includes(action)) closeSheet(); else openMail(id);
}

async function showFolders(id, account) {
  const row = $("moveRow");
  row.hidden = false;
  row.textContent = "Ordner werden geladen …";
  try {
    const folders = await getJSON(`folders/${encodeURIComponent(account)}`);
    row.innerHTML = `<select id="folderSelect">${folders.map((f) =>
      `<option value="${esc(f.raw)}">${esc(f.name)}</option>`).join("")}</select>
      <button class="btn primary" id="moveGo">Verschieben</button>`;
    $("moveGo").addEventListener("click", () => detailAction(id, "move", $("folderSelect").value));
  } catch (err) {
    row.textContent = err.message;
  }
}

// --- Status & Gelerntes ----------------------------------------------------
async function openSettings() {
  let st, senders;
  try {
    [st, senders] = await Promise.all([getJSON("status"), getJSON("senders")]);
  } catch (err) { notice(err.message, true); return; }
  const acc = Object.entries(st.accounts).map(([name, s]) => {
    const txt = s.state === "fehler" ? `⚠ ${esc(s.error)}` : s.state === "ok"
      ? `✓ ${s.im_fenster} Mails im Zeitraum, zuletzt ${new Date(s.at).toLocaleTimeString("de-DE")}` : esc(s.state);
    return `<div class="stat"><b>${esc(name)}</b>${txt}</div>`;
  }).join("") || `<div class="stat">Noch kein Konto eingetragen – bitte in den Einstellungen der App in Home Assistant.</div>`;
  const by = st.classified_by;
  const cats = (sel) => `<option value="">automatisch</option>` + Object.entries(state.meta.categories)
    .map(([k, v]) => `<option value="${esc(k)}"${k === sel ? " selected" : ""}>${esc(v)}</option>`).join("");
  const rows = senders.map((s) => {
    const star = s.important === 1 || (s.important === null && s.auto_important);
    const rate = s.read_rate === null ? "" : ` · ${Math.round(s.read_rate * 100)} % gelesen`;
    return `<div class="sender" data-addr="${esc(s.addr)}">
      <div class="who"><button class="star" data-star="${star ? "0" : "1"}" title="Wichtiger Kontakt">${star ? "⭐" : "☆"}</button>
        ${esc(s.name || s.addr)}<small>${esc(s.addr)} · ${s.received} erhalten${rate}${s.replied ? ` · ${s.replied}× geantwortet` : ""}</small></div>
      <select data-cat>${cats(s.user_category)}</select>
    </div>`;
  }).join("");
  openSheet(`<div class="panel">
    <h2>Status &amp; Gelerntes</h2>
    <div class="stat-grid">${acc}</div>
    <h3>Claude diesen Monat</h3>
    <div class="stat-grid">
      <div class="stat"><b>${st.cost_usd.toFixed(2)} $</b>Kosten (geschätzt)</div>
      <div class="stat"><b>${st.usage.calls}</b>Anfragen</div>
      <div class="stat"><b>${by.claude || 0}</b>von Claude sortiert</div>
      <div class="stat"><b>${(by.gelernt || 0) + (by.du || 0)}</b>ohne KI (gelernt)</div>
      <div class="stat"><b>${st.learned_senders}</b>Absender mit eigener Regel</div>
      <div class="stat"><b>${st.sensors ? "an" : "aus"}</b>Dashboard-Sensoren</div>
    </div>
    ${(by.fehler || by["ohne KI"]) ? `<div class="actions"><button class="btn" id="reclassify">${(by.fehler || 0) + (by["ohne KI"] || 0)} unsortierte Mails nochmal sortieren</button></div>` : ""}
    <h3>Benachrichtigungen</h3>
    <p class="learn">${st.notify.enabled ? `Push an <b>${esc(st.notify.service)}</b> bei neuen Mails aus Kategorien mit „Push-Nachricht“, von wichtigen Kontakten und bei sehr dringenden Mails. Zusammenfassung um ${esc(st.notify.times.join(" und ") || "–")} Uhr.` : "Aus – trag in der App-Konfiguration bei <code>notify_service</code> dein Handy ein."}${st.notify.error ? `<br>⚠ Letzter Fehler: ${esc(st.notify.error)}` : ""}</p>
    ${st.notify.enabled ? `<div class="actions"><button class="btn" data-notify="test">Test-Nachricht senden</button><button class="btn" data-notify="summary">Zusammenfassung jetzt senden</button></div>` : ""}
    <div class="actions"><button class="btn" id="openCats">Kategorien anpassen …</button></div>
    <h3>Absender</h3>
    <p class="learn">⭐ = wichtiger Kontakt (oben in der Liste). Die Kategorie hier gilt fest für alle Mails dieses Absenders.</p>
    ${rows || `<p class="learn">Noch nichts gelernt.</p>`}
  </div>`);
  $("openCats").addEventListener("click", openCategories);
  document.querySelectorAll("[data-notify]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try { await post(`notify/${b.dataset.notify}`); toast("Gesendet – schau aufs Handy"); }
    catch (err) { notice(err.message, true); }
    b.disabled = false;
  }));
  const re = $("reclassify");
  if (re) re.addEventListener("click", async () => { re.disabled = true; re.textContent = "Wird sortiert …"; await post("reclassify"); closeSheet(); loadMails(); });
}

async function updateSender(addr, body) {
  try { await post("senders", { addr, ...body }); toast("Gemerkt"); } catch (err) { notice(err.message, true); }
}

// --- Kategorien anpassen ----------------------------------------------------
const IMP = [[10, "niedrig"], [40, "normal"], [70, "hoch"]];
function impSelect(v) {
  const near = IMP.reduce((a, b) => Math.abs(b[0] - v) < Math.abs(a[0] - v) ? b : a)[0];
  return `<select data-f="importance">${IMP.map(([n, l]) => `<option value="${n}"${n === near ? " selected" : ""}>${l}</option>`).join("")}</select>`;
}

async function openCategories() {
  let cats, st;
  try { [cats, st] = await Promise.all([getJSON("categories"), getJSON("status")]); } catch (err) { notice(err.message, true); return; }
  const rows = cats.map((c, i) => `<div class="cat-row" data-key="${esc(c.key)}" style="--c:${esc(c.color)}">
      <div class="cat-top">
        <input type="color" data-f="color" value="${esc(c.color)}" title="Farbe">
        <input type="text" data-f="label" value="${esc(c.label)}" maxlength="40">
        <button class="mini" data-move="up"${i === 0 ? " disabled" : ""} title="Nach oben">↑</button>
        <button class="mini" data-move="down"${i === cats.length - 1 ? " disabled" : ""} title="Nach unten">↓</button>
        ${c.key === "sonstiges" ? "" : `<button class="mini danger" data-del title="Löschen">🗑</button>`}
      </div>
      <div class="cat-opts">
        <label class="switch small"><input type="checkbox" data-f="auswahl"${c.auswahl ? " checked" : ""}><span class="slider"></span>In „Meine Auswahl“</label>
        <label class="switch small"><input type="checkbox" data-f="auto_read"${c.auto_read ? " checked" : ""}><span class="slider"></span>Automatisch gelesen</label>
        <label class="switch small"><input type="checkbox" data-f="fristen"${c.fristen ? " checked" : ""}><span class="slider"></span>Fristen beachten</label>
        <label class="switch small"><input type="checkbox" data-f="push"${c.push ? " checked" : ""}><span class="slider"></span>Push-Nachricht</label>
        <label class="imp">Wichtigkeit ${impSelect(c.importance)}</label>
      </div>
      <details${c.builtin ? "" : " open"}><summary>Beschreibung für Claude</summary>
        <textarea data-f="desc" rows="2" maxlength="400" placeholder="Welche Mails gehören hierher? z. B. „Mails von Schule und Kindergarten“">${esc(c.desc || "")}</textarea>
      </details>
    </div>`).join("");
  const cost = Math.max(0.01, (st.pending + 1200) * 0.00012).toFixed(2);
  openSheet(`<div class="panel cats">
    <h2>Kategorien</h2>
    <p class="learn">Änderungen werden sofort gespeichert. Die Beschreibung sagt Claude, welche Mails in die Kategorie gehören.</p>
    ${rows}
    <div class="cat-new">
      <input type="text" id="newCatName" placeholder="Neue Kategorie, z. B. Schule" maxlength="40">
      <button class="btn primary" id="newCatAdd">＋ Anlegen</button>
    </div>
    <h3>Neu einsortieren</h3>
    <p class="learn">Nach neuen oder geänderten Kategorien kann Claude alle Mails im Zeitraum neu einordnen. Deine eigenen Festlegungen bleiben. Kosten etwa ${cost} $.${st.pending ? ` Gerade warten ${st.pending} Mails aufs Sortieren.` : ""}</p>
    <div class="actions"><button class="btn" id="resortAll">Alle Mails neu einsortieren</button></div>
  </div>`);
}

async function saveCategory(key, field, value) {
  try {
    await post("categories", { key, [field]: value });
    await reloadMeta();
    renderChips(); renderList();
    toast(field === "auto_read" && value ? "Gespeichert – passende Mails werden als gelesen markiert" : "Gespeichert");
    if (field === "auto_read" || field === "importance") setTimeout(loadMails, 2500);
    if (field === "fristen") loadMails();
  } catch (err) { notice(err.message, true); }
}

function bindCategories() {
  const sheet = $("sheet");
  sheet.addEventListener("change", (e) => {
    const row = e.target.closest(".cat-row");
    if (!row || !e.target.dataset.f) return;
    const f = e.target.dataset.f;
    const v = e.target.type === "checkbox" ? e.target.checked : f === "importance" ? Number(e.target.value) : e.target.value;
    if (f === "label" && !String(v).trim()) return;
    if (f === "color") row.style.setProperty("--c", v);
    saveCategory(row.dataset.key, f, v);
  });
  sheet.addEventListener("click", async (e) => {
    const row = e.target.closest(".cat-row");
    const mv = e.target.closest("[data-move]");
    if (row && mv) {
      await post(`categories/${encodeURIComponent(row.dataset.key)}/move`, { dir: mv.dataset.move });
      await reloadMeta(); renderChips(); openCategories(); return;
    }
    if (row && e.target.closest("[data-del]")) {
      const name = row.querySelector('[data-f="label"]').value;
      if (!confirm(`Kategorie „${name}“ löschen? Ihre Mails werden von Claude neu einsortiert.`)) return;
      try {
        await getJSON(`categories/${encodeURIComponent(row.dataset.key)}`, { method: "DELETE" });
        await reloadMeta(); renderChips(); openCategories(); loadMails(); toast("Kategorie gelöscht");
      } catch (err) { notice(err.message, true); }
      return;
    }
    if (e.target.id === "newCatAdd") {
      const name = $("newCatName").value.trim();
      if (!name) { $("newCatName").focus(); return; }
      try {
        await post("categories", { label: name });
        await reloadMeta(); renderChips(); openCategories();
        toast("Angelegt – trag eine Beschreibung ein und sortiere dann neu ein");
      } catch (err) { notice(err.message, true); }
      return;
    }
    if (e.target.id === "resortAll") {
      if (!confirm("Alle Mails im Zeitraum von Claude neu einsortieren lassen?")) return;
      e.target.disabled = true;
      try { const r = await post("resort"); toast(`${r.neu_zu_sortieren} Mails werden neu einsortiert – dauert ein paar Minuten`); closeSheet(); }
      catch (err) { notice(err.message, true); }
    }
  });
  sheet.addEventListener("keydown", (e) => { if (e.target.id === "newCatName" && e.key === "Enter") $("newCatAdd").click(); });
}

// --- Ereignisse ------------------------------------------------------------
function toggleSelect(id) {
  if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
  renderList();
}

function bind() {
  bindCategories();
  $("categoryChips").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    if (chip.dataset.edit) { openCategories(); return; }
    state.category = chip.dataset.cat;
    try { localStorage.setItem("mail_chip", state.category); } catch (err) { /* egal */ }
    loadMails();
  });

  // Antippen öffnet, langes Drücken startet die Auswahl
  let pressTimer = null, pressed = false;
  const list = $("mailList");
  list.addEventListener("pointerdown", (e) => {
    const card = e.target.closest(".mail");
    if (!card || e.target.closest(".q")) return;
    pressed = false;
    pressTimer = setTimeout(() => {
      pressed = true;
      state.selecting = true;
      state.selected.add(Number(card.dataset.id));
      if (navigator.vibrate) navigator.vibrate(20);
      renderList();
    }, 500);
  });
  ["pointerup", "pointerleave", "pointercancel", "scroll"].forEach((ev) =>
    list.addEventListener(ev, () => clearTimeout(pressTimer), { passive: true }));
  list.addEventListener("contextmenu", (e) => { if (e.target.closest(".mail")) e.preventDefault(); });
  list.addEventListener("click", (e) => {
    if (pressed) { pressed = false; return; }
    const card = e.target.closest(".mail");
    if (!card) return;
    const id = Number(card.dataset.id);
    const q = e.target.closest("[data-q]");
    if (q) {
      const action = q.dataset.q;
      if (action === "sort") {
        const m = state.mails.find((x) => x.id === id);
        categoryPicker(m && m.category, (cat) => quick(id, "category", cat));
      } else {
        quick(id, action);
      }
      return;
    }
    if (state.selecting) toggleSelect(id); else openMail(id);
  });

  $("selectButton").addEventListener("click", () => {
    state.selecting = !state.selecting;
    state.selected.clear();
    renderList();
  });
  $("selectBar").addEventListener("click", (e) => {
    const b = e.target.closest("[data-b]");
    if (!b || b.disabled) return;
    const action = b.dataset.b;
    if (action === "done") { state.selecting = false; state.selected.clear(); renderList(); return; }
    if (action === "all") { state.mails.forEach((m) => state.selected.add(m.id)); renderList(); return; }
    if (action === "sort") { categoryPicker(null, (cat) => bulk("category", cat)); return; }
    if (action === "star") { bulk("star", "1"); return; }
    bulk(action);
  });

  $("searchInput").addEventListener("input", () => { clearTimeout(loadTimer); loadTimer = setTimeout(loadMails, 300); });
  ["accountSelect", "sortSelect"].forEach((id) => $(id).addEventListener("change", () => {
    try { localStorage.setItem(`mail_${id}`, $(id).value); } catch (e) { /* egal */ }
    loadMails();
  }));
  $("readToggle").addEventListener("change", () => {
    try { localStorage.setItem("mail_show_read", $("readToggle").checked ? "1" : "0"); } catch (e) { /* egal */ }
    loadMails();
  });

  $("sheet").addEventListener("click", (e) => {
    if (e.target.closest("[data-close]")) { closeSheet(); return; }
    const btn = e.target.closest("[data-d]");
    const detail = e.target.closest(".detail");
    if (btn && detail) {
      detailAction(Number(detail.dataset.id), btn.dataset.d, btn.dataset.value || null);
      return;
    }
    const star = e.target.closest("[data-star]");
    if (star) {
      const addr = star.closest(".sender").dataset.addr;
      const on = star.dataset.star === "1";
      updateSender(addr, { important: on });
      star.textContent = on ? "⭐" : "☆";
      star.dataset.star = on ? "0" : "1";
    }
  });
  $("sheet").addEventListener("change", (e) => {
    if (e.target.matches("[data-cat]")) {
      updateSender(e.target.closest(".sender").dataset.addr, { user_category: e.target.value || null });
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { closeSheet(); $("picker").hidden = true; }
  });
  $("settingsButton").addEventListener("click", openSettings);
  $("syncButton").addEventListener("click", async () => {
    const b = $("syncButton");
    b.classList.add("spin");
    await post("sync").catch(() => {});
    setTimeout(async () => { await loadMails(); b.classList.remove("spin"); }, 8000);
  });
}

// --- Zurück zum Dashboard -------------------------------------------------
function backTarget() {
  // Das Dashboard öffnet die App mit ?zurueck=/pfad – die Seite läuft im HA-Rahmen (gleiche Herkunft)
  try {
    const p = new URLSearchParams(window.parent.location.search).get("zurueck");
    if (p && /^\/[A-Za-z0-9_\-/]*$/.test(p)) return p;
  } catch (e) { /* kein Zugriff auf den Rahmen */ }
  return null;
}

function goBack(target) {
  haNavigate(target);
}
// --- Home Assistant: Kiosk-Modus und Navigation über die offizielle Nachrichten-Schnittstelle ---
// Geöffnet aus Dashboard oder iPhone-Kurzbefehl (?zurueck=…, ?foto=1 oder ?kiosk=1): ohne HA-Kopfzeile und Seitenleiste.
function haParams() {
  try { return new URLSearchParams(window.parent.location.search); } catch (e) { return new URLSearchParams(); }
}
function haKiosk() {
  const q = haParams();
  const an = q.get("kiosk") === "1" || q.has("zurueck") || q.get("foto") === "1";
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


function setupBack() {
  const target = backTarget();
  if (!target) return;
  const b = $("backButton");
  b.hidden = false;
  document.body.classList.add("has-back");
  b.addEventListener("click", () => goBack(target));
}

async function init() {
  setupBack();
  try {
    const v = localStorage.getItem("mail_show_read"); if (v !== null) $("readToggle").checked = v === "1";
    const c = localStorage.getItem("mail_chip"); if (c !== null) state.category = c;
  } catch (e) { /* egal */ }
  bind();
  try {
    await reloadMeta();
  } catch (err) {
    notice(err.message, true);
    return;
  }
  $("accountSelect").innerHTML += state.meta.accounts.map((a) => `<option>${esc(a)}</option>`).join("");
  try {
    ["accountSelect", "sortSelect"].forEach((id) => {
      const v = localStorage.getItem(`mail_${id}`);
      if (v !== null && [...$(id).options].some((o) => o.value === v)) $(id).value = v;
    });
  } catch (e) { /* egal */ }
  if (!state.meta.accounts.length) notice("Noch kein Postfach eingetragen. Trage deine Konten in Home Assistant unter Einstellungen → Apps → Mail-Sortierer → Konfiguration ein.");
  else if (!state.meta.ai) notice("Kein Claude-API-Schlüssel eingetragen – Mails werden nur nach gelernten Regeln sortiert.");
  await loadMails();
  setInterval(() => { if (!state.selecting && $("sheet").hidden) loadMails(); }, 60000);
  openFromLink();
}

// Aus einer Push-Nachricht mit ?mail=<id> geöffnet: diese Mail gleich anzeigen
function openFromLink() {
  try {
    const url = new URL(window.parent.location.href);
    const id = url.searchParams.get("mail");
    if (!id || !/^\d+$/.test(id)) return;
    url.searchParams.delete("mail");
    window.parent.history.replaceState(window.parent.history.state, "", url.pathname + url.search + url.hash);
    openMail(Number(id));
  } catch (e) { /* kein Zugriff auf den Rahmen */ }
}

init();
