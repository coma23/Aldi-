/* Mis Cartas — registro personal de cartas Topps / Panini.
   Todo se guarda en el dispositivo (IndexedDB). Sin servidor ni cuentas. */
"use strict";

// ---------- Catálogos ----------
const BRANDS = ["Topps", "Panini", "Upper Deck", "Futera", "Leaf", "Otra"];
const SETS = {
  Topps: ["Chrome", "Chrome UEFA Club Competitions", "Finest", "Stadium Club", "Merlin", "Museum Collection",
    "Sapphire", "Inception", "Match Attax", "UEFA Champions League", "Bowman", "Bowman Chrome", "Dynasty",
    "Gold", "Heritage", "NOW", "Living Set", "Chrome NBA", "Gilded Collection"],
  Panini: ["Prizm", "Select", "Mosaic", "Donruss", "Donruss Optic", "Hoops", "Contenders", "Obsidian",
    "National Treasures", "Immaculate", "Flawless", "Spectra", "Revolution", "Chronicles", "Court Kings",
    "Noir", "Origins", "Phoenix", "Adrenalyn XL", "Megacracks", "Score", "Instant"],
};
const PARALLELS = ["Base", "Silver", "Refractor", "Gold", "Orange", "Red", "Blue", "Green", "Purple", "Black",
  "Pink", "Holo", "Mojo", "Wave", "Shimmer", "Cracked Ice", "Hyper", "Disco", "Superfractor", "Gold Vinyl"];
const FLAGS = { rc: "RC", auto: "AUTO", patch: "PATCH", insert: "INSERTO", sp: "SP", oneOfOne: "1/1" };
const STATUS = { coleccion: "En colección", venta: "En venta", vendida: "Vendida", wishlist: "Wishlist" };
const SPORT = { futbol: "⚽ Fútbol", baloncesto: "🏀 Baloncesto" };

// ---------- Base de datos (IndexedDB) ----------
const DB_NAME = "mis-cartas";
const STORE = "cards";
let dbPromise;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const s = t.objectStore(STORE);
    const out = fn(s);
    t.oncomplete = () => resolve(out && "result" in out ? out.result : out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}
const dbAll = () => tx("readonly", (s) => s.getAll());
const dbPut = (card) => tx("readwrite", (s) => s.put(card));
const dbDel = (id) => tx("readwrite", (s) => s.delete(id));
const dbClear = () => tx("readwrite", (s) => s.clear());

// ---------- Estado ----------
let cards = [];
let editing = null;      // carta que se edita (o null si es nueva)
let draftPhotos = {};    // fotos en el formulario
const filters = { q: "", sport: "", brand: "", status: "owned", special: "", sort: "recent" };
const settings = Object.assign({ currency: "EUR", pin: "", autoAI: true }, JSON.parse(localStorage.getItem("mc-settings") || "{}"));

// ---------- Utilidades ----------
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v) => { const n = parseFloat(String(v ?? "").replace(",", ".")); return isFinite(n) ? n : 0; };
const qty = (c) => Math.max(1, parseInt(c.quantity, 10) || 1);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
function money(v) {
  try { return new Intl.NumberFormat("es-ES", { style: "currency", currency: settings.currency, maximumFractionDigits: 2 }).format(v || 0); }
  catch { return (v || 0).toFixed(2); }
}
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add("hidden"), 2200);
}
const owned = (c) => c.status === "coleccion" || c.status === "venta";
const isGraded = (c) => !!c.grader;
const isNumbered = (c) => !!c.serialOf || c.flags?.oneOfOne;
const serialText = (c) => c.flags?.oneOfOne ? "1/1" : c.serialOf ? `${c.serialNo || "?"}/${c.serialOf}` : "";

// ---------- Fotos: reducir tamaño antes de guardar ----------
function compressImage(file, maxSide = 1000, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("No se pudo leer la imagen")); };
    img.src = url;
  });
}

// ---------- Navegación ----------
const TITLES = { list: "Colección", stats: "Resumen", settings: "Ajustes" };
function showView(name) {
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + name));
  $$(".tab[data-view]").forEach((t) => t.classList.toggle("active", t.dataset.view === name));
  $("#viewTitle").textContent = TITLES[name];
  if (name === "stats") renderStats();
  if (name === "settings") renderStorage();
  window.scrollTo(0, 0);
}

// ---------- Lista ----------
function matches(c) {
  const f = filters;
  if (f.sport && c.sport !== f.sport) return false;
  if (f.brand && c.brand !== f.brand) return false;
  if (f.status === "owned" ? !owned(c) : f.status && c.status !== f.status) return false;
  if (f.special) {
    const ok = { rc: c.flags?.rc, auto: c.flags?.auto, patch: c.flags?.patch, numbered: isNumbered(c), graded: isGraded(c), fav: c.favorite }[f.special];
    if (!ok) return false;
  }
  if (f.q) {
    const hay = [c.player, c.team, c.brand, c.set, c.season, c.parallel, c.number, c.notes, c.location, c.grader]
      .join(" ").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    const words = f.q.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(/\s+/).filter(Boolean);
    if (!words.every((w) => hay.includes(w))) return false;
  }
  return true;
}
function sorted(list) {
  const by = {
    recent: (a, b) => (b.createdAt || 0) - (a.createdAt || 0),
    player: (a, b) => (a.player || "").localeCompare(b.player || "", "es"),
    value: (a, b) => num(b.marketValue) - num(a.marketValue),
    season: (a, b) => (b.season || "").localeCompare(a.season || "") || (a.player || "").localeCompare(b.player || "", "es"),
  }[filters.sort];
  return list.sort(by);
}
function badgesHtml(c) {
  const b = [];
  if (c.flags?.rc) b.push('<span class="badge rc">RC</span>');
  if (c.flags?.auto) b.push('<span class="badge auto">AUTO</span>');
  if (c.flags?.patch) b.push('<span class="badge patch">PATCH</span>');
  if (isNumbered(c)) b.push(`<span class="badge num">${esc(serialText(c))}</span>`);
  if (isGraded(c)) b.push(`<span class="badge grade">${esc(c.grader)} ${esc(c.grade)}</span>`);
  if (c.status !== "coleccion") b.push(`<span class="badge st">${esc(STATUS[c.status])}</span>`);
  return b.join("");
}
function renderList() {
  const list = sorted(cards.filter(matches));
  const grid = $("#grid");
  grid.innerHTML = list.map((c) => `
    <button class="card" data-id="${esc(c.id)}">
      <div class="thumb">
        ${c.photoFront ? `<img src="${c.photoFront}" alt="" loading="lazy">` : c.sport === "baloncesto" ? "🏀" : "⚽"}
        <div class="badges">${badgesHtml(c)}</div>
        ${c.favorite ? '<span class="fav">★</span>' : ""}
      </div>
      <div class="info">
        <div class="player">${esc(c.player)}${qty(c) > 1 ? ` <span class="muted">×${qty(c)}</span>` : ""}</div>
        <div class="meta">${esc([c.season, c.brand, c.set].filter(Boolean).join(" · "))}</div>
        <div class="meta">${esc([c.parallel, c.number && "#" + c.number.replace(/^#/, "")].filter(Boolean).join(" · ")) || "&nbsp;"}</div>
        ${num(c.marketValue) ? `<div class="value">${money(num(c.marketValue))}</div>` : ""}
      </div>
    </button>`).join("");
  $("#empty").classList.toggle("hidden", list.length > 0);
  const totalOwned = cards.filter(owned).reduce((s, c) => s + qty(c), 0);
  $("#topCount").textContent = `${list.length} / ${totalOwned} cartas`;
}

// ---------- Detalle ----------
function openDetail(id) {
  const c = cards.find((x) => x.id === id);
  if (!c) return;
  const rows = [
    ["Deporte", SPORT[c.sport]],
    ["Equipo", c.team],
    ["Marca", c.brand],
    ["Colección", c.set],
    ["Temporada", c.season],
    ["Nº carta", c.number],
    ["Paralelo", c.parallel],
    ["Numerada", serialText(c)],
    ["Características", Object.keys(FLAGS).filter((k) => c.flags?.[k]).map((k) => FLAGS[k]).join(", ")],
    ["Gradeo", isGraded(c) ? `${c.grader} ${c.grade || ""}` : ""],
    ["Condición", c.condition],
    ["Situación", STATUS[c.status]],
    ["Cantidad", qty(c) > 1 ? qty(c) : ""],
    ["Precio compra", num(c.purchasePrice) ? money(num(c.purchasePrice)) : ""],
    ["Valor actual", num(c.marketValue) ? money(num(c.marketValue)) : ""],
    ["Precio venta", c.status === "vendida" && num(c.soldPrice) ? money(num(c.soldPrice)) : ""],
    ["Fecha compra", c.purchaseDate ? new Date(c.purchaseDate + "T00:00").toLocaleDateString("es-ES") : ""],
    ["Ubicación", c.location],
  ].filter(([, v]) => v !== undefined && v !== null && v !== "");
  const diff = num(c.marketValue) - num(c.purchasePrice);
  const showDiff = num(c.marketValue) && num(c.purchasePrice);
  const el = $("#detail");
  el.innerHTML = `
    <div class="sheet-inner"><div class="sheet-head">
      <button class="link" data-close>‹ Volver</button>
      <h2>Carta</h2>
      <button class="link" data-act="fav">${c.favorite ? "★" : "☆"}</button>
    </div></div>
    <div class="detail-body">
      <div class="detail-photos">
        ${c.photoFront ? `<img src="${c.photoFront}" alt="Frontal">` : `<div class="ph">${c.sport === "baloncesto" ? "🏀" : "⚽"}</div>`}
        ${c.photoBack ? `<img src="${c.photoBack}" alt="Trasera">` : ""}
      </div>
      <h2>${esc(c.player)}</h2>
      <div class="muted">${esc([c.season, c.brand, c.set].filter(Boolean).join(" · "))}</div>
      ${showDiff ? `<p class="${diff >= 0 ? "pos" : "neg"}"><b>${diff >= 0 ? "▲" : "▼"} ${money(Math.abs(diff))}</b> respecto a lo que pagaste</p>` : ""}
      <div class="kv">${rows.map(([k, v]) => `<div><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join("")}</div>
      ${c.notes ? `<div class="panel"><div class="muted small">Notas</div>${esc(c.notes).replace(/\n/g, "<br>")}</div>` : ""}
      <div class="actions">
        <button class="btn primary" data-act="edit">✏️ Editar</button>
        <button class="btn" data-act="dup">⧉ Duplicar</button>
      </div>
      <button class="btn danger" data-act="del">Eliminar carta</button>
    </div>`;
  el.dataset.id = id;
  el.classList.remove("hidden");
  el.scrollTop = 0;
}
$("#detail").addEventListener("click", async (e) => {
  const el = $("#detail");
  const c = cards.find((x) => x.id === el.dataset.id);
  if (e.target.closest("[data-close]")) return el.classList.add("hidden");
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (!act || !c) return;
  if (act === "fav") {
    c.favorite = !c.favorite; c.updatedAt = Date.now();
    await dbPut(c); renderList(); openDetail(c.id);
  } else if (act === "edit") {
    el.classList.add("hidden"); openForm(c);
  } else if (act === "dup") {
    el.classList.add("hidden");
    const copy = { ...c, id: undefined, photoFront: "", photoBack: "", favorite: false };
    openForm(copy, true);
  } else if (act === "del") {
    if (!confirm(`¿Eliminar la carta de ${c.player}?`)) return;
    await dbDel(c.id);
    cards = cards.filter((x) => x.id !== c.id);
    el.classList.add("hidden"); renderList(); toast("Carta eliminada");
  }
});

// ---------- Formulario ----------
const form = $("#cardForm");
function setSport(v) { $$("#segSport button").forEach((b) => b.classList.toggle("on", b.dataset.v === v)); }
function getSport() { return $("#segSport button.on")?.dataset.v || "futbol"; }
function setPhoto(slot, dataUrl) {
  const el = $(`.photo-slot[data-slot="${slot}"]`);
  draftPhotos[slot] = dataUrl || "";
  el.classList.toggle("has", !!dataUrl);
  $("img", el).src = dataUrl || "";
}
function updateSoldField() { $(".sold-only").classList.toggle("hidden", form.status.value !== "vendida"); }
function fillSets() {
  const brand = form.brand.value;
  const list = SETS[brand] || [...SETS.Topps, ...SETS.Panini];
  const used = cards.map((c) => c.set).filter(Boolean);
  $("#dlSets").innerHTML = [...new Set([...used, ...list])].map((s) => `<option value="${esc(s)}">`).join("");
}
function fillDatalists() {
  const uniq = (key) => [...new Set(cards.map((c) => c[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
  const opts = (arr) => arr.map((s) => `<option value="${esc(s)}">`).join("");
  $("#dlPlayers").innerHTML = opts(uniq("player"));
  $("#dlTeams").innerHTML = opts(uniq("team"));
  $("#dlLocations").innerHTML = opts(uniq("location"));
  $("#dlParallels").innerHTML = opts([...new Set([...uniq("parallel"), ...PARALLELS])]);
  const y = new Date().getFullYear();
  const seasons = [];
  for (let i = y; i >= y - 30; i--) seasons.push(`${i}-${String((i + 1) % 100).padStart(2, "0")}`, String(i));
  $("#dlSeasons").innerHTML = opts([...new Set([...uniq("season"), ...seasons])]);
  fillSets();
}
function openForm(card = null, isCopy = false) {
  editing = card && !isCopy ? card : null;
  const c = card || {};
  form.reset();
  $("#formTitle").textContent = editing ? "Editar carta" : isCopy ? "Duplicar carta" : "Nueva carta";
  fillDatalists();
  setSport(c.sport || filters.sport || localStorage.getItem("mc-last-sport") || "futbol");
  for (const name of ["player", "team", "season", "set", "number", "parallel", "serialNo", "serialOf", "grader", "grade",
    "condition", "purchasePrice", "marketValue", "purchaseDate", "quantity", "soldPrice", "location", "notes"]) {
    form[name].value = c[name] ?? "";
  }
  form.brand.value = c.brand || localStorage.getItem("mc-last-brand") || "Panini";
  form.status.value = c.status || "coleccion";
  $$("#flags button").forEach((b) => b.classList.toggle("on", !!c.flags?.[b.dataset.f]));
  setPhoto("photoFront", c.photoFront); setPhoto("photoBack", c.photoBack);
  updateSoldField(); fillSets();
  setAIStatus("");
  $$(".ai-filled", form).forEach((el) => el.classList.remove("ai-filled"));
  $("#formSheet").classList.remove("hidden");
  $("#formSheet").scrollTop = 0;
}
function closeForm() { $("#formSheet").classList.add("hidden"); editing = null; draftPhotos = {}; }

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const player = form.player.value.trim();
  if (!player) { form.player.focus(); toast("Escribe el nombre del jugador"); return; }
  const flags = {};
  $$("#flags button").forEach((b) => { if (b.classList.contains("on")) flags[b.dataset.f] = true; });
  const now = Date.now();
  const card = {
    ...(editing || {}),
    id: editing?.id || uid(),
    createdAt: editing?.createdAt || now,
    updatedAt: now,
    sport: getSport(),
    player,
    team: form.team.value.trim(),
    brand: form.brand.value,
    season: form.season.value.trim(),
    set: form.set.value.trim(),
    number: form.number.value.trim(),
    parallel: form.parallel.value.trim(),
    flags,
    serialNo: form.serialNo.value.trim(),
    serialOf: form.serialOf.value.trim(),
    grader: form.grader.value,
    grade: form.grader.value ? form.grade.value.trim() : "",
    condition: form.condition.value,
    status: form.status.value,
    purchasePrice: form.purchasePrice.value.trim(),
    marketValue: form.marketValue.value.trim(),
    purchaseDate: form.purchaseDate.value,
    quantity: form.quantity.value.trim(),
    soldPrice: form.status.value === "vendida" ? form.soldPrice.value.trim() : "",
    location: form.location.value.trim(),
    notes: form.notes.value.trim(),
    photoFront: draftPhotos.photoFront || "",
    photoBack: draftPhotos.photoBack || "",
  };
  try {
    await dbPut(card);
  } catch (err) {
    toast("No se pudo guardar: " + (err?.message || err)); return;
  }
  const i = cards.findIndex((x) => x.id === card.id);
  if (i >= 0) cards[i] = card; else cards.push(card);
  localStorage.setItem("mc-last-sport", card.sport);
  localStorage.setItem("mc-last-brand", card.brand);
  const wasEdit = !!editing;
  closeForm(); renderList();
  toast(wasEdit ? "Cambios guardados" : "Carta añadida ✅");
  if (wasEdit) openDetail(card.id);
});
form.addEventListener("click", (e) => {
  if (e.target.closest("[data-close]")) return closeForm();
  const seg = e.target.closest("#segSport button");
  if (seg) return setSport(seg.dataset.v);
  const flag = e.target.closest("#flags button");
  if (flag) {
    flag.classList.toggle("on");
    if (flag.dataset.f === "oneOfOne" && flag.classList.contains("on")) { form.serialNo.value = "1"; form.serialOf.value = "1"; }
  }
});
form.status.addEventListener("change", updateSoldField);
form.brand.addEventListener("change", fillSets);
$$(".photo-slot input").forEach((input) => {
  input.addEventListener("change", async () => {
    const file = input.files[0];
    if (!file) return;
    const slot = input.closest(".photo-slot").dataset.slot;
    try { setPhoto(slot, await compressImage(file)); } catch (err) { toast(err.message); }
    input.value = "";
    if (slot === "photoFront" && !editing && settings.autoAI && settings.pin) recognize();
  });
});

// ---------- Reconocimiento con IA ----------
function setAIStatus(html, kind = "") {
  const el = $("#aiStatus");
  el.innerHTML = html;
  el.className = "ai-status" + (kind ? " " + kind : "") + (html ? "" : " hidden");
}
function fillField(name, value) {
  const el = form[name];
  if (!el || value === undefined || value === null || value === "") return;
  if (String(el.value).trim()) return; // no pisar lo que ya escribiste
  el.value = value;
  el.classList.add("ai-filled");
}
async function recognize() {
  if (!draftPhotos.photoFront) return toast("Primero añade la foto frontal");
  if (!settings.pin) return toast("Configura el PIN en Ajustes");
  if (!navigator.onLine) return toast("Necesitas conexión a internet");
  const btn = $("#btnAI");
  btn.disabled = true;
  btn.textContent = "⏳ Leyendo la carta…";
  setAIStatus("Analizando la foto, tarda unos segundos…");
  try {
    const res = await fetch("/api/cartas/reconocer", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-cartas-pin": settings.pin },
      body: JSON.stringify({ front: draftPhotos.photoFront, back: draftPhotos.photoBack || undefined }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Error " + res.status);
    const c = data.card;
    if (c.sport) setSport(c.sport);
    if (c.brand) { form.brand.value = c.brand; form.brand.classList.add("ai-filled"); fillSets(); }
    for (const k of ["player", "team", "season", "set", "number", "parallel", "serialNo", "serialOf", "grade"]) fillField(k, c[k]);
    if (c.grader && !form.grader.value) { form.grader.value = c.grader; form.grader.classList.add("ai-filled"); }
    for (const [k, v] of Object.entries(c.flags || {})) {
      if (v) $(`#flags button[data-f="${k}"]`)?.classList.add("on");
    }
    const conf = { alta: "✅ Confianza alta", media: "🟡 Confianza media", baja: "⚠️ Confianza baja" }[c.confidence] || "";
    setAIStatus(`<b>${conf}</b> · Revisa los campos marcados en morado antes de guardar.` +
      (c.observations ? `<br><span class="muted">${esc(c.observations)}</span>` : ""), c.confidence === "alta" ? "" : "warn");
  } catch (err) {
    setAIStatus("No se pudo reconocer: " + esc(err.message), "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "✨ Reconocer datos con IA";
  }
}
$("#btnAI").addEventListener("click", recognize);
form.addEventListener("input", (e) => e.target.classList?.remove("ai-filled"));

// ---------- Resumen / estadísticas ----------
function bars(title, groups) {
  const entries = Object.entries(groups).sort((a, b) => b[1].n - a[1].n);
  if (!entries.length) return "";
  const max = Math.max(...entries.map(([, g]) => g.n));
  return `<div class="panel"><h2>${title}</h2><div class="bars">${entries.map(([k, g]) => `
    <div class="bar"><div class="t"><span>${esc(k)}</span><span class="muted">${g.n} · ${money(g.v)}</span></div>
    <div class="track"><div class="fill" style="width:${(g.n / max) * 100}%"></div></div></div>`).join("")}</div></div>`;
}
function renderStats() {
  const own = cards.filter(owned);
  const count = own.reduce((s, c) => s + qty(c), 0);
  const invested = own.reduce((s, c) => s + num(c.purchasePrice) * qty(c), 0);
  const value = own.reduce((s, c) => s + num(c.marketValue) * qty(c), 0);
  const pl = value - invested;
  const sold = cards.filter((c) => c.status === "vendida");
  const soldPL = sold.reduce((s, c) => s + (num(c.soldPrice) - num(c.purchasePrice)) * qty(c), 0);
  const wish = cards.filter((c) => c.status === "wishlist").length;
  const group = (keyFn) => own.reduce((acc, c) => {
    const k = keyFn(c) || "Sin especificar";
    acc[k] = acc[k] || { n: 0, v: 0 };
    acc[k].n += qty(c); acc[k].v += num(c.marketValue) * qty(c);
    return acc;
  }, {});
  const top = [...own].sort((a, b) => num(b.marketValue) - num(a.marketValue)).filter((c) => num(c.marketValue) > 0).slice(0, 5);
  const special = {
    "Rookies (RC)": own.filter((c) => c.flags?.rc).length,
    "Autógrafos": own.filter((c) => c.flags?.auto).length,
    "Parches / Memo": own.filter((c) => c.flags?.patch).length,
    "Numeradas": own.filter(isNumbered).length,
    "Gradeadas": own.filter(isGraded).length,
  };
  $("#view-stats").innerHTML = `
    <div class="kpis">
      <div class="kpi"><div class="l">Cartas en colección</div><div class="v">${count}</div></div>
      <div class="kpi"><div class="l">Valor estimado</div><div class="v">${money(value)}</div></div>
      <div class="kpi"><div class="l">Invertido</div><div class="v">${money(invested)}</div></div>
      <div class="kpi"><div class="l">Ganancia latente</div><div class="v ${pl >= 0 ? "pos" : "neg"}">${money(pl)}</div></div>
      <div class="kpi"><div class="l">Vendidas (${sold.length})</div><div class="v ${soldPL >= 0 ? "pos" : "neg"}">${money(soldPL)}</div></div>
      <div class="kpi"><div class="l">En wishlist</div><div class="v">${wish}</div></div>
    </div>
    <div class="panel"><h2>Cartas especiales</h2><ul class="top-list">
      ${Object.entries(special).map(([k, v]) => `<li><span>${k}</span><b>${v}</b></li>`).join("")}
    </ul></div>
    ${top.length ? `<div class="panel"><h2>🏆 Top 5 más valiosas</h2><ul class="top-list">
      ${top.map((c, i) => `<li data-id="${esc(c.id)}"><span>${i + 1}. ${esc(c.player)} <span class="muted small">${esc([c.season, c.set, c.parallel].filter(Boolean).join(" · "))}</span></span><b>${money(num(c.marketValue))}</b></li>`).join("")}
    </ul></div>` : ""}
    ${bars("Por deporte", group((c) => SPORT[c.sport]))}
    ${bars("Por marca", group((c) => c.brand))}
    ${bars("Por colección", group((c) => [c.brand, c.set].filter(Boolean).join(" ")))}
    ${bars("Por equipo", group((c) => c.team))}
  `;
}
$("#view-stats").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-id]");
  if (li) openDetail(li.dataset.id);
});

// ---------- Copias de seguridad ----------
function download(name, content, type) {
  const blob = new Blob([content], { type });
  const file = new File([blob], name, { type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: name }).catch(() => {});
    return;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const stamp = () => new Date().toISOString().slice(0, 10);
$("#btnExport").addEventListener("click", () => {
  const data = { app: "mis-cartas", version: 1, exportedAt: new Date().toISOString(), settings: { currency: settings.currency }, cards };
  download(`mis-cartas-${stamp()}.json`, JSON.stringify(data), "application/json");
});
$("#btnCsv").addEventListener("click", () => {
  const cols = [["Deporte", (c) => SPORT[c.sport]?.replace(/^\S+\s/, "")], ["Jugador", (c) => c.player], ["Equipo", (c) => c.team],
    ["Marca", (c) => c.brand], ["Colección", (c) => c.set], ["Temporada", (c) => c.season], ["Nº", (c) => c.number],
    ["Paralelo", (c) => c.parallel], ["Numerada", serialText], ["RC", (c) => c.flags?.rc ? "Sí" : ""],
    ["Autógrafo", (c) => c.flags?.auto ? "Sí" : ""], ["Parche", (c) => c.flags?.patch ? "Sí" : ""],
    ["Gradeo", (c) => c.grader], ["Nota", (c) => c.grade], ["Condición", (c) => c.condition],
    ["Situación", (c) => STATUS[c.status]], ["Cantidad", qty], ["Precio compra", (c) => num(c.purchasePrice)],
    ["Valor actual", (c) => num(c.marketValue)], ["Precio venta", (c) => num(c.soldPrice) || ""],
    ["Fecha compra", (c) => c.purchaseDate], ["Ubicación", (c) => c.location], ["Notas", (c) => c.notes]];
  const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [cols.map(([h]) => cell(h)).join(";"), ...cards.map((c) => cols.map(([, f]) => cell(f(c))).join(";"))];
  download(`mis-cartas-${stamp()}.csv`, "﻿" + lines.join("\r\n"), "text/csv");
});
$("#importFile").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const incoming = Array.isArray(data) ? data : data.cards;
    if (!Array.isArray(incoming)) throw new Error("El archivo no es una copia de Mis Cartas");
    const replace = cards.length && confirm(
      `La copia tiene ${incoming.length} cartas.\n\nAceptar = REEMPLAZAR tu colección actual.\nCancelar = AÑADIR / actualizar sin borrar nada.`);
    if (replace) await dbClear();
    for (const c of incoming) if (c && c.id && c.player) await dbPut(c);
    cards = await dbAll();
    renderList(); toast(`Importadas ${incoming.length} cartas`);
  } catch (err) { toast("Error al importar: " + err.message); }
});
$("#btnWipe").addEventListener("click", async () => {
  if (!cards.length) return toast("No hay cartas");
  if (!confirm(`¿Borrar las ${cards.length} cartas? Esto no se puede deshacer.`)) return;
  if (!confirm("¿Seguro? Te recomiendo exportar una copia antes.")) return;
  await dbClear(); cards = []; renderList(); toast("Colección borrada");
});
function saveSettings() { localStorage.setItem("mc-settings", JSON.stringify(settings)); }
$("#sPin").addEventListener("change", (e) => { settings.pin = e.target.value.trim(); saveSettings(); toast(settings.pin ? "PIN guardado" : "PIN borrado"); });
$("#sAuto").addEventListener("change", (e) => { settings.autoAI = e.target.checked; saveSettings(); });
async function renderStorage() {
  $("#sCurrency").value = settings.currency;
  $("#sPin").value = settings.pin;
  $("#sAuto").checked = settings.autoAI;
  if (!navigator.storage?.estimate) return;
  const { usage } = await navigator.storage.estimate();
  const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
  $("#storageInfo").textContent = `Espacio usado: ${(usage / 1048576).toFixed(1)} MB · ${cards.length} registros` +
    (persisted ? " · almacenamiento protegido ✔︎" : "");
}
$("#sCurrency").addEventListener("change", (e) => {
  settings.currency = e.target.value;
  localStorage.setItem("mc-settings", JSON.stringify(settings));
  renderList(); toast("Moneda actualizada");
});

// ---------- Eventos generales ----------
$$(".tab[data-view]").forEach((t) => t.addEventListener("click", () => showView(t.dataset.view)));
$("#btnAdd").addEventListener("click", () => openForm());
$("#grid").addEventListener("click", (e) => { const c = e.target.closest(".card"); if (c) openDetail(c.dataset.id); });
$("#q").addEventListener("input", (e) => { filters.q = e.target.value.trim(); renderList(); });
$("#sportChips").addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  $$("#sportChips .chip").forEach((c) => c.classList.toggle("active", c === chip));
  filters.sport = chip.dataset.sport; renderList();
});
[["#fBrand", "brand"], ["#fStatus", "status"], ["#fSpecial", "special"], ["#fSort", "sort"]].forEach(([sel, key]) =>
  $(sel).addEventListener("change", (e) => { filters[key] = e.target.value; renderList(); }));

// ---------- Inicio ----------
(async function init() {
  const brandOpts = BRANDS.map((b) => `<option>${b}</option>`).join("");
  $("#fBrand").insertAdjacentHTML("beforeend", brandOpts);
  form.brand.innerHTML = brandOpts;
  try {
    cards = await dbAll();
  } catch (err) {
    toast("No se pudo abrir la base de datos: " + err.message);
  }
  renderList();
  // Pide al navegador que no borre los datos automáticamente.
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
