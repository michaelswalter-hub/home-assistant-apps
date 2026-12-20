"use strict";

const api = (path) => `api/${path}`;
const $ = (id) => document.getElementById(id);
const state = { meta: null, category: "", mails: [], counts: {} };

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

function catBadge(cat) {
  const label = state.meta.categories[cat] || cat;
  return `<span class="badge cat" style="background:var(--c-${esc(cat)})">${esc(label)}</span>`;
}

// --- Liste -----------------------------------------------------------------
function renderChips() {
  const total = Object.values(state.counts).reduce((a, b) => a + b, 0);
  const chips = [["", "Alle", total], ...Object.entries(state.meta.categories).map(([k, v]) => [k, v, state.counts[k] || 0])];
  $("categoryChips").innerHTML = chips.map(([key, label, n]) =>
    `<button class="chip${state.category === key ? " active" : ""}" data-cat="${esc(key)}">${esc(label)}${n ? `<span class="n">${n}</span>` : ""}</button>`
  ).join("");
}

function renderList() {
  const list = $("mailList");
  if (!state.mails.length) {
    list.innerHTML = `<div class="empty">Keine Mails in dieser Ansicht.</div>`;
    return;
  }
  list.innerHTML = state.mails.map((m) => {
    const imp = m.importance >= 75 ? "imp-high" : m.importance >= 55 ? "imp-mid" : "";
    const badges = [catBadge(m.category)];
    if (m.deadline) badges.push(`<span class="badge deadline">bis ${fmtDeadline(m.deadline)}</span>`);
    if (state.meta.accounts.length > 1) badges.push(`<span class="badge">${esc(m.account)}</span>`);
    if (m.attachments.length) badges.push(`<span class="badge">📎 ${m.attachments.length}</span>`);
    return `<div class="mail ${m.seen ? "" : "unread"} ${imp}" data-id="${m.id}">
      <div class="bar"></div>
      <div>
        <div class="mail-head"><span class="from">${esc(m.from_name || m.from_addr)}</span><span class="date">${fmtDate(m.date)}</span></div>
        <div class="subject">${esc(m.subject)}</div>
        <div class="preview">${esc(m.summary || m.snippet)}</div>
        <div class="badges">${badges.join("")}</div>
      </div>
    </div>`;
  }).join("");
}

let loadTimer = null;
async function loadMails() {
  const params = new URLSearchParams();
  if (state.category) params.set("category", state.category);
  if ($("accountSelect").value) params.set("account", $("accountSelect").value);
  if ($("unreadToggle").checked) params.set("unread", "1");
  if ($("searchInput").value.trim()) params.set("q", $("searchInput").value.trim());
  params.set("sort", $("sortSelect").value);
  try {
    const data = await getJSON(`mails?${params}`);
    state.mails = data.mails;
    state.counts = data.unread_by_category;
    renderChips();
    renderList();
  } catch (err) {
    notice(err.message, true);
  }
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
  if (s.ignored) parts.push(`${s.ignored}× ungelesen weggeräumt`);
  let flag = "";
  if (s.important === 1) flag = " · ⭐ von dir als wichtig markiert";
  else if (s.important === 0) flag = " · von dir als unwichtig markiert";
  else if (s.auto_important) flag = " · ⭐ automatisch als wichtig erkannt";
  return "Gelernt über diesen Absender: " + parts.join(", ") + flag;
}

async function openMail(id) {
  let m;
  try { m = await getJSON(`mails/${id}`); } catch (err) { notice(err.message, true); return; }
  if (!m.seen) { act(m.id, "read", null, false, true); m.seen = true; }
  const cats = Object.entries(state.meta.categories).map(([k, v]) =>
    `<option value="${esc(k)}"${k === m.category ? " selected" : ""}>${esc(v)}</option>`).join("");
  const hasPdf = m.attachments.some((a) => a.type === "application/pdf" || a.name.toLowerCase().endsWith(".pdf"));
  const important = m.sender.important === 1 || (m.sender.important === null && m.sender.auto_important);
  openSheet(`<div class="detail" data-id="${m.id}">
    <div class="badges">${catBadge(m.category)}${m.deadline ? `<span class="badge deadline">bis ${fmtDeadline(m.deadline)}</span>` : ""}<span class="badge">Wichtigkeit ${m.importance}</span><span class="badge">${esc(m.account)}</span></div>
    <h2>${esc(m.subject)}</h2>
    <div class="meta">${esc(m.from_name)} &lt;${esc(m.from_addr)}&gt; · ${new Date(m.date).toLocaleString("de-DE")}</div>
    ${m.summary ? `<div class="summary-box">${esc(m.summary)}</div>` : ""}
    <div class="actions">
      <button class="btn" data-act="${m.seen ? "unread" : "read"}">${m.seen ? "Als ungelesen" : "Als gelesen"}</button>
      <button class="btn primary" data-act="archive">Archivieren</button>
      <button class="btn danger" data-act="trash">Papierkorb</button>
      <button class="btn" data-act="folders">Verschieben …</button>
      ${hasPdf ? `<button class="btn" data-act="paperless"${m.paperless_sent ? " disabled" : ""}>${m.paperless_sent ? "In Paperless ✓" : "An Paperless"}</button>` : ""}
    </div>
    <div id="moveRow" class="row" hidden></div>
    <div class="row">
      <label>Kategorie <select id="catSelect">${cats}</select></label>
      <button class="btn" data-act="important" data-value="${important ? "nein" : "ja"}">${important ? "⭐ Wichtiger Kontakt" : "☆ Als wichtig merken"}</button>
    </div>
    <div class="learn">${esc(learnText(m.sender))}</div>
    ${m.attachments.length ? `<div class="learn">📎 ${m.attachments.map((a) => esc(a.name)).join(", ")}</div>` : ""}
    <div class="body">${esc(m.body || m.snippet)}</div>
  </div>`);
  $("catSelect").addEventListener("change", (e) => act(m.id, "category", e.target.value, false));
}

async function act(id, action, value, close = true, quiet = false) {
  try {
    await post(`mails/${id}/action`, { action, value });
    if (!quiet) notice(action === "category" ? "Kategorie gemerkt – gilt ab jetzt für diesen Absender." : "");
    if (close) closeSheet();
    else if (!quiet && ["important", "read", "unread", "paperless"].includes(action)) openMail(id);
    loadMails();
  } catch (err) {
    notice(err.message, true);
  }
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
    $("moveGo").addEventListener("click", () => act(id, "move", $("folderSelect").value));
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
      <div class="stat"><b>${st.mqtt ? "an" : "aus"}</b>Dashboard-Sensoren</div>
    </div>
    ${(by.fehler || by["ohne KI"]) ? `<div class="actions"><button class="btn" id="reclassify">Unsortierte Mails nochmal sortieren</button></div>` : ""}
    <h3>Absender</h3>
    <p class="learn">⭐ = wichtiger Kontakt (Push, oben in der Liste). Die Kategorie hier gilt fest für alle Mails dieses Absenders.</p>
    ${rows || `<p class="learn">Noch nichts gelernt.</p>`}
  </div>`);
  const re = $("reclassify");
  if (re) re.addEventListener("click", async () => { re.disabled = true; await post("reclassify"); closeSheet(); loadMails(); });
}

async function updateSender(addr, body) {
  try { await post("senders", { addr, ...body }); } catch (err) { notice(err.message, true); }
}

// --- Ereignisse ------------------------------------------------------------
function bind() {
  $("categoryChips").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    state.category = chip.dataset.cat;
    loadMails();
  });
  $("mailList").addEventListener("click", (e) => {
    const card = e.target.closest(".mail");
    if (card) openMail(card.dataset.id);
  });
  $("searchInput").addEventListener("input", () => { clearTimeout(loadTimer); loadTimer = setTimeout(loadMails, 300); });
  ["accountSelect", "unreadToggle", "sortSelect"].forEach((id) => $(id).addEventListener("change", loadMails));
  $("sheet").addEventListener("click", (e) => {
    if (e.target.closest("[data-close]")) { closeSheet(); return; }
    const btn = e.target.closest("[data-act]");
    const detail = e.target.closest(".detail");
    if (btn && detail) {
      const id = detail.dataset.id;
      const action = btn.dataset.act;
      if (action === "folders") {
        const m = state.mails.find((x) => String(x.id) === id);
        showFolders(id, m ? m.account : state.meta.accounts[0]);
        return;
      }
      if (action === "trash" && !confirm("In den Papierkorb legen?")) return;
      btn.disabled = true;
      act(id, action, btn.dataset.value || null, ["archive", "trash"].includes(action));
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
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheet(); });
  $("settingsButton").addEventListener("click", openSettings);
  $("syncButton").addEventListener("click", async () => {
    const b = $("syncButton");
    b.classList.add("spin");
    await post("sync").catch(() => {});
    setTimeout(async () => { await loadMails(); b.classList.remove("spin"); }, 8000);
  });
}

async function init() {
  bind();
  try {
    state.meta = await getJSON("meta");
  } catch (err) {
    notice(err.message, true);
    return;
  }
  $("accountSelect").innerHTML += state.meta.accounts.map((a) => `<option>${esc(a)}</option>`).join("");
  if (!state.meta.accounts.length) notice("Noch kein Postfach eingetragen. Trage deine Konten in Home Assistant unter Einstellungen → Apps → Mail-Sortierer → Konfiguration ein.");
  else if (!state.meta.ai) notice("Kein Claude-API-Schlüssel eingetragen – Mails werden nur nach gelernten Regeln sortiert.");
  await loadMails();
  setInterval(loadMails, 60000);
}

init();
