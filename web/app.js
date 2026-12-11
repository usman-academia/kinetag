/* Kinetag frontend: plain JavaScript, one canvas, no dependencies. */
(() => {
"use strict";

const $ = (id) => document.getElementById(id);
const canvas = $("canvas"), ctx = canvas.getContext("2d"), stage = $("stage");
const COLORS = { L: "#36c46b", R: "#ff8a3d", C: "#4aa8ff" };
const HIT_PX = 8;             // screen distance to grab an existing point
const DRAG_START_PX = 3;      // movement before a press becomes a drag
const SAVE_DELAY_MS = 350;

const S = {
  cfg: null, schemaId: null, images: [], filter: "all", text: "",
  idx: -1, img: null, w: 0, h: 0,
  persons: [], active: -1, targetK: null,
  undo: [], redo: [],
  view: { s: 1, tx: 0, ty: 0 }, fitS: 1,
  mouse: { x: 0, y: 0, inside: false },
  press: null,               // current mouse press / drag
  space: false, boxMode: null, // null | "new" | "redraw"
  showLabels: false, hoverK: -1,
  saveTimer: null, saving: null, dirty: false, loadToken: 0,
};

// ------------------------------------------------------------------ utils
async function api(path, opts = {}) {
  const r = await fetch(path, opts);
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).detail || msg; } catch (_) {}
    throw new Error(msg);
  }
  return r.json();
}
let toastTimer;
function toast(html, ms = 2200) {
  const t = $("toast");
  t.innerHTML = html; t.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), ms);
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const schema = () => S.cfg.schemas[S.schemaId];
const nK = () => schema().names.length;
const pretty = (n) => n.replace(/_/g, " ");
const toImg = (sx, sy) => [(sx - S.view.tx) / S.view.s, (sy - S.view.ty) / S.view.s];
const toScr = (x, y) => [x * S.view.s + S.view.tx, y * S.view.s + S.view.ty];
const cur = () => S.persons[S.active] || null;

function nextK(p = cur()) {
  if (!p) return 0;
  if (S.targetK !== null) return S.targetK;
  return p.keypoints.findIndex((k) => k === null);
}

// ------------------------------------------------------------------ history
function snapshot() {
  S.undo.push(JSON.stringify({ persons: S.persons, active: S.active }));
  if (S.undo.length > 500) S.undo.shift();
  S.redo = [];
}
function restore(from, to) {
  if (!from.length) { toast("Nothing to " + (from === S.undo ? "undo" : "redo"), 900); return; }
  to.push(JSON.stringify({ persons: S.persons, active: S.active }));
  const st = JSON.parse(from.pop());
  S.persons = st.persons; S.active = st.active; S.targetK = null;
  changed();
}
const undo = () => restore(S.undo, S.redo);
const redo = () => restore(S.redo, S.undo);

// ------------------------------------------------------------------ edits
function newPerson(bbox = null) {
  const id = S.persons.reduce((m, p) => Math.max(m, p.id), 0) + 1;
  S.persons.push({ id, bbox, keypoints: Array(nK()).fill(null) });
  S.active = S.persons.length - 1;
  S.targetK = null;
}
function placePoint(x, y, v) {
  if (!S.img) return;
  if (x < 0 || y < 0 || x > S.w || y > S.h) {
    toast("That is outside the image. Press <b>S</b> if the point is not in the picture.");
    return;
  }
  let p = cur();
  if (p && nextK(p) < 0) {
    toast("All points of this swimmer are placed. Press <b>N</b> for a new swimmer, or click a point name to redo it.", 3000);
    return;
  }
  snapshot();
  if (!p) { newPerson(); p = cur(); }
  p.keypoints[nextK(p)] = [x, y, v];
  S.targetK = null;
  changed();
}
function skipPoint() {
  const p = cur();
  if (!S.img) return;
  if (p && nextK(p) < 0) { toast("Nothing left to skip for this swimmer."); return; }
  snapshot();
  if (!p) newPerson();
  cur().keypoints[nextK()] = [0, 0, 0];
  S.targetK = null;
  changed();
}
function clearPoint(k) {
  const p = cur();
  if (!p || p.keypoints[k] === null) return;
  snapshot(); p.keypoints[k] = null; S.targetK = null; changed();
}
function deletePerson() {
  const p = cur();
  if (!p) return;
  const placed = p.keypoints.filter((k) => k).length;
  if (placed > 3 && !confirm(`Delete swimmer ${p.id} and its ${placed} points? (Ctrl+Z brings it back)`)) return;
  snapshot();
  S.persons.splice(S.active, 1);
  S.active = Math.min(S.active, S.persons.length - 1);
  S.targetK = null;
  changed();
}
function cyclePerson(d) {
  if (!S.persons.length) return;
  S.active = (S.active + d + S.persons.length) % S.persons.length;
  S.targetK = null;
  refreshPanels(); draw();
}
function setBox(x0, y0, x1, y1, mode) {
  const cl = (v, m) => Math.max(0, Math.min(m, v));
  x0 = cl(x0, S.w); x1 = cl(x1, S.w); y0 = cl(y0, S.h); y1 = cl(y1, S.h);
  const box = [Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0)];
  if (box[2] < 3 || box[3] < 3) { toast("Box too small, drag a larger one."); return; }
  snapshot();
  const p = cur();
  if (mode === "redraw" && p) p.bbox = box;
  else if (p && !p.bbox && !p.keypoints.some((k) => k)) p.bbox = box; // empty swimmer: give it this box
  else newPerson(box);
  changed();
}

// ------------------------------------------------------------------ saving
function changed() {
  S.dirty = true;
  setSave("Unsaved…", "");
  clearTimeout(S.saveTimer);
  S.saveTimer = setTimeout(save, SAVE_DELAY_MS);
  refreshPanels(); draw();
}
function setSave(t, cls) { const e = $("saveState"); e.textContent = t; e.className = cls; }
function payload() {
  return { image: S.images[S.idx].name, width: S.w, height: S.h, schema: S.schemaId, persons: S.persons };
}
async function save() {
  clearTimeout(S.saveTimer);
  if (!S.dirty || S.idx < 0) return;
  const body = payload(), name = body.image;
  S.dirty = false;
  setSave("Saving…", "");
  const job = api("/api/labels/" + encodeURIComponent(name), {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }).then((r) => {
    const im = S.images.find((i) => i.name === name);
    if (im) { im.status = r.status; im.persons = body.persons.length; }
    if (!S.dirty) setSave("Saved", "ok");
    renderList();
  }).catch((e) => { S.dirty = true; setSave("Save failed: " + e.message, "err"); toast("Save failed: " + esc(e.message), 4000); });
  S.saving = job;
  return job;
}
window.addEventListener("beforeunload", (e) => {
  if (S.dirty && S.idx >= 0) {
    fetch("/api/labels/" + encodeURIComponent(S.images[S.idx].name), {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload()), keepalive: true,
    });
  }
});

// ------------------------------------------------------------------ images
async function loadImages(selectName) {
  const r = await api("/api/images");
  S.images = r.images;
  $("folderInput").value = r.folder;
  $("empty").classList.toggle("hidden", S.images.length > 0);
  renderList();
  if (!S.images.length) { S.idx = -1; S.img = null; S.persons = []; refreshPanels(); draw(); return; }
  let i = selectName ? S.images.findIndex((x) => x.name === selectName) : -1;
  if (i >= 0 && S.img && S.curName === selectName) { S.idx = i; renderList(true); $("imgInfo").textContent = `${i + 1}/${S.images.length}  ${selectName}  ${S.w}×${S.h}`; return; } // already open
  if (i < 0) i = Math.max(0, S.images.findIndex((x) => x.status !== "done"));
  await openImage(i);
}

function loadBitmap(name) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.decoding = "async";
    im.onload = () => res(im);
    im.onerror = () => rej(new Error("cannot load " + name));
    im.src = "/api/image/" + encodeURIComponent(name);
  });
}
const prefetched = new Map();
function prefetch(i) {
  const im = S.images[i];
  if (!im || prefetched.has(im.name)) return;
  if (prefetched.size > 6) prefetched.delete(prefetched.keys().next().value);
  prefetched.set(im.name, loadBitmap(im.name).catch(() => null));
}

async function openImage(i) {
  if (i < 0 || i >= S.images.length) return;
  if (S.dirty) await save(); else if (S.saving) await S.saving.catch(() => {});
  const token = ++S.loadToken;
  const name = S.images[i].name;
  S.idx = i; S.curName = null; renderList(true);
  $("imgInfo").textContent = `${i + 1}/${S.images.length}  ${name}`;
  try {
    const bmp = prefetched.get(name) ? await prefetched.get(name) : null;
    const [img, label] = await Promise.all([bmp ? Promise.resolve(bmp) : loadBitmap(name),
      api("/api/labels/" + encodeURIComponent(name))]);
    if (token !== S.loadToken) return; // user already moved on
    S.img = img; S.w = img.naturalWidth; S.h = img.naturalHeight; S.curName = name;
    const sid = label.schema && S.cfg.schemas[label.schema] ? label.schema : $("schemaSelect").value;
    S.schemaId = sid;
    $("schemaSelect").value = sid;
    S.persons = (label.persons || []).map((p) => ({
      id: p.id, bbox: p.bbox || null,
      keypoints: Array.from({ length: nK() }, (_, k) => (p.keypoints || [])[k] ?? null),
    }));
    S.active = S.persons.length ? 0 : -1;
    S.targetK = null; S.undo = []; S.redo = []; S.dirty = false;
    setSave(S.persons.length ? "Saved" : "—", S.persons.length ? "ok" : "");
    $("imgInfo").textContent = `${i + 1}/${S.images.length}  ${name}  ${S.w}×${S.h}`;
    fit();
    refreshPanels();
    prefetch(i + 1); prefetch(i - 1);
  } catch (e) {
    toast("Could not open " + esc(name) + ": " + esc(e.message), 4000);
  }
}
const go = (d) => S.images.length && openImage(Math.max(0, Math.min(S.images.length - 1, S.idx + d)));

function renderList(scroll) {
  const ul = $("imageList"), q = S.text.toLowerCase();
  const frag = document.createDocumentFragment();
  let done = 0;
  S.images.forEach((im, i) => {
    if (im.status === "done") done++;
    if (S.filter !== "all" && im.status !== S.filter && i !== S.idx) return;
    if (q && !im.name.toLowerCase().includes(q) && i !== S.idx) return;
    const li = document.createElement("li");
    li.dataset.i = i;
    if (i === S.idx) li.className = "cur";
    li.innerHTML = `<span class="dot ${im.status}"></span><span class="n" title="${esc(im.name)}">${esc(im.name)}</span>` +
      (im.persons > 1 ? `<span class="muted">${im.persons}</span>` : "");
    frag.appendChild(li);
  });
  ul.replaceChildren(frag);
  $("progress").textContent = S.images.length ? `${done}/${S.images.length} done` : "";
  if (scroll) ul.querySelector(".cur")?.scrollIntoView({ block: "nearest" });
}

// ------------------------------------------------------------------ panels
function refreshPanels() {
  const pl = $("personList");
  pl.innerHTML = S.persons.map((p, i) => {
    const n = p.keypoints.filter((k) => k).length;
    return `<li data-i="${i}" class="${i === S.active ? "cur" : ""}"><span>Swimmer ${p.id}${p.bbox ? " ▭" : ""}</span>` +
      `<span class="muted">${n}/${p.keypoints.length}</span></li>`;
  }).join("") || `<li class="muted">None yet: click on the image to start</li>`;

  const sch = schema(), p = cur(), nk = nextK(p);
  $("kpList").innerHTML = sch.names.map((name, k) => {
    const v = p ? p.keypoints[k] : null;
    const st = v === null ? "" : v[2] === 2 ? "visible" : v[2] === 1 ? "occluded" : "not in pic";
    return `<li data-k="${k}" class="${k === nk ? "next" : ""}"><span class="i">${k}</span>` +
      `<span class="side" style="background:${COLORS[sch.sides[k]]}"></span><span class="nm">${pretty(name)}</span>` +
      `<span class="st v${v ? v[2] : ""}">${st}</span><button class="clr ${v ? "has" : ""}" title="Clear this point">✕</button></li>`;
  }).join("");
  $("pointCount").textContent = p ? `${p.keypoints.filter((k) => k).length}/${sch.names.length}` : "";
  updateHud();
}
function updateHud() {
  const hud = $("hud");
  if (!S.img) { hud.classList.add("hidden"); return; }
  hud.classList.remove("hidden");
  if (S.boxMode) { hud.innerHTML = `<span class="warn">Drag a box</span> for ${S.boxMode === "redraw" && cur() ? "swimmer " + cur().id : "the swimmer"} · Esc to cancel`; return; }
  const p = cur(), nk = nextK(p), who = p ? `Swimmer ${p.id}` : "Swimmer 1";
  if (nk < 0) { hud.innerHTML = `${who}: <span class="k">all points placed</span> · N for a new swimmer`; return; }
  hud.innerHTML = `${who} · Next: <span class="k">${pretty(schema().names[nk])}</span> <span class="muted">(${nk + 1}/${nK()})</span>` +
    (S.targetK !== null ? ` <span class="warn">redo</span>` : "");
}

// ------------------------------------------------------------------ view
function resize() {
  const r = stage.getBoundingClientRect(), d = window.devicePixelRatio || 1;
  canvas.width = Math.round(r.width * d); canvas.height = Math.round(r.height * d);
  draw();
}
function fit() {
  if (!S.img) return;
  const r = stage.getBoundingClientRect();
  const s = Math.min(r.width / S.w, r.height / S.h) * 0.96;
  S.fitS = s;
  S.view = { s, tx: (r.width - S.w * s) / 2, ty: (r.height - S.h * s) / 2 };
  draw();
}
function zoomAt(sx, sy, f) {
  if (!S.img) return;
  const s = Math.max(S.fitS * 0.2, Math.min(80, S.view.s * f));
  const [ix, iy] = toImg(sx, sy);
  S.view.s = s; S.view.tx = sx - ix * s; S.view.ty = sy - iy * s;
  draw();
}
function zoomKey(f) {
  const r = stage.getBoundingClientRect();
  if (S.mouse.inside) zoomAt(S.mouse.x, S.mouse.y, f); else zoomAt(r.width / 2, r.height / 2, f);
}

// ------------------------------------------------------------------ drawing
let rafPending = false;
function draw() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; paint(); });
}
function autoBox(p) {
  const pts = p.keypoints.filter((k) => k && k[2] > 0);
  if (!pts.length) return null;
  const xs = pts.map((k) => k[0]), ys = pts.map((k) => k[1]);
  let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const mx = Math.max((x1 - x0) * 0.1, 4), my = Math.max((y1 - y0) * 0.1, 4);
  x0 = Math.max(0, x0 - mx); y0 = Math.max(0, y0 - my); x1 = Math.min(S.w, x1 + mx); y1 = Math.min(S.h, y1 + my);
  return [x0, y0, x1 - x0, y1 - y0];
}
function paint() {
  const d = window.devicePixelRatio || 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const zi = $("zoomInfo");
  if (!S.img) { zi.textContent = ""; return; }
  const { s, tx, ty } = S.view;
  ctx.setTransform(d * s, 0, 0, d * s, d * tx, d * ty);
  ctx.imageSmoothingEnabled = s < 3;
  ctx.drawImage(S.img, 0, 0);
  ctx.setTransform(d, 0, 0, d, 0, 0);
  const sch = schema();

  S.persons.forEach((p, pi) => {
    const act = pi === S.active;
    ctx.globalAlpha = act ? 1 : 0.45;
    // box
    const box = p.bbox || autoBox(p);
    if (box) {
      const [bx, by] = toScr(box[0], box[1]);
      ctx.setLineDash(p.bbox ? [] : [5, 4]);
      ctx.strokeStyle = act ? "#ffd84a" : "#c9c9c9"; ctx.lineWidth = 1.5;
      ctx.strokeRect(bx, by, box[2] * s, box[3] * s);
      ctx.setLineDash([]);
      ctx.fillStyle = ctx.strokeStyle; ctx.font = "600 12px system-ui";
      ctx.fillText(`#${p.id}`, bx + 3, by - 4);
    }
    // skeleton
    ctx.lineWidth = 2;
    for (const [a, b] of sch.skeleton) {
      const ka = p.keypoints[a], kb = p.keypoints[b];
      if (!ka || !kb || !ka[2] || !kb[2]) continue;
      const [x0, y0] = toScr(ka[0], ka[1]), [x1, y1] = toScr(kb[0], kb[1]);
      ctx.strokeStyle = COLORS[sch.sides[a] === sch.sides[b] ? sch.sides[a] : "C"];
      ctx.setLineDash(ka[2] === 1 || kb[2] === 1 ? [4, 3] : []);
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    }
    ctx.setLineDash([]);
    // points
    p.keypoints.forEach((k, ki) => {
      if (!k || !k[2]) return;
      const [x, y] = toScr(k[0], k[1]), col = COLORS[sch.sides[ki]];
      const hot = act && ki === S.hoverK;
      ctx.beginPath(); ctx.arc(x, y, hot ? 6 : 4.5, 0, Math.PI * 2);
      if (k[2] === 2) { ctx.fillStyle = col; ctx.fill(); ctx.lineWidth = 1.2; ctx.strokeStyle = "#000"; ctx.stroke(); }
      else { ctx.lineWidth = 2; ctx.strokeStyle = col; ctx.stroke(); }
      if (act && (S.showLabels || hot)) {
        ctx.font = "11px system-ui"; ctx.lineWidth = 3; ctx.strokeStyle = "rgba(0,0,0,.8)";
        const t = pretty(sch.names[ki]) + (k[2] === 1 ? " (occl.)" : "");
        ctx.strokeText(t, x + 7, y - 6); ctx.fillStyle = "#fff"; ctx.fillText(t, x + 7, y - 6);
      }
    });
  });
  ctx.globalAlpha = 1;
  // box being dragged
  const pr = S.press;
  if (pr && pr.mode === "box") {
    ctx.strokeStyle = "#ffd84a"; ctx.lineWidth = 1.5; ctx.setLineDash([6, 4]);
    ctx.strokeRect(Math.min(pr.x0, S.mouse.x), Math.min(pr.y0, S.mouse.y), Math.abs(S.mouse.x - pr.x0), Math.abs(S.mouse.y - pr.y0));
    ctx.setLineDash([]);
  }
  zi.textContent = `${Math.round(s * 100)}%`;
  paintLoupe();
}

// Magnifier shown while a point is held / dragged.
const LOUPE_PX = 260;
function paintLoupe() {
  const L = $("loupe"), pr = S.press, p = cur();
  if (!(pr && pr.mode === "click" && pr.k >= 0 && p && p.keypoints[pr.k])) { L.classList.add("hidden"); return; }
  const d = window.devicePixelRatio || 1, size = LOUPE_PX, half = size / 2;
  if (L.width !== size * d) { L.width = L.height = size * d; }
  L.classList.remove("hidden");
  const leftSide = S.mouse.x > stage.clientWidth / 2;   // keep it away from the cursor
  L.style.left = leftSide ? "12px" : "auto";
  L.style.right = leftSide ? "auto" : "12px";
  const k = p.keypoints[pr.k], m = Math.min(64, Math.max(S.view.s * 4, 4));
  const lc = L.getContext("2d"), sch = schema();
  lc.setTransform(d, 0, 0, d, 0, 0);
  lc.fillStyle = "#000"; lc.fillRect(0, 0, size, size);
  lc.setTransform(d * m, 0, 0, d * m, d * (half - k[0] * m), d * (half - k[1] * m));
  lc.imageSmoothingEnabled = m < 6;
  lc.drawImage(S.img, 0, 0);
  lc.setTransform(d, 0, 0, d, 0, 0);
  const L2 = (x, y) => [(x - k[0]) * m + half, (y - k[1]) * m + half];
  lc.lineWidth = 1.5;
  for (const [a, b] of sch.skeleton) {
    const ka = p.keypoints[a], kb = p.keypoints[b];
    if (!ka || !kb || !ka[2] || !kb[2]) continue;
    const [x0, y0] = L2(ka[0], ka[1]), [x1, y1] = L2(kb[0], kb[1]);
    lc.strokeStyle = COLORS[sch.sides[a] === sch.sides[b] ? sch.sides[a] : "C"];
    lc.globalAlpha = 0.6; lc.beginPath(); lc.moveTo(x0, y0); lc.lineTo(x1, y1); lc.stroke();
  }
  lc.globalAlpha = 1;
  p.keypoints.forEach((q, i) => {
    if (!q || !q[2] || i === pr.k) return;
    const [x, y] = L2(q[0], q[1]);
    lc.strokeStyle = COLORS[sch.sides[i]]; lc.lineWidth = 2;
    lc.beginPath(); lc.arc(x, y, 5, 0, Math.PI * 2); lc.stroke();
  });
  // crosshair with an open centre so the exact pixel stays visible
  const col = COLORS[sch.sides[pr.k]];
  lc.strokeStyle = "rgba(0,0,0,.7)"; lc.lineWidth = 3;
  const cross = () => { lc.beginPath();
    lc.moveTo(half - 22, half); lc.lineTo(half - 5, half); lc.moveTo(half + 5, half); lc.lineTo(half + 22, half);
    lc.moveTo(half, half - 22); lc.lineTo(half, half - 5); lc.moveTo(half, half + 5); lc.lineTo(half, half + 22);
    lc.stroke(); };
  cross(); lc.strokeStyle = col; lc.lineWidth = 1.5; cross();
  lc.font = "600 11px system-ui"; lc.fillStyle = "rgba(0,0,0,.65)"; lc.fillRect(0, size - 20, size, 20);
  lc.fillStyle = "#fff";
  lc.fillText(`${pretty(sch.names[pr.k])}  ·  ${m.toFixed(1)}×  ·  x ${k[0].toFixed(1)}  y ${k[1].toFixed(1)}`, 7, size - 6);
}

// ------------------------------------------------------------------ mouse
function hitPoint(sx, sy) {
  const p = cur();
  if (!p) return -1;
  let best = -1, bd = HIT_PX;
  p.keypoints.forEach((k, i) => {
    if (!k || !k[2]) return;
    const [x, y] = toScr(k[0], k[1]), dd = Math.hypot(x - sx, y - sy);
    if (dd <= bd) { bd = dd; best = i; }
  });
  return best;
}
function local(e) { const r = stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

canvas.addEventListener("contextmenu", (e) => e.preventDefault());
canvas.addEventListener("mousedown", (e) => {
  // Keep keyboard focus off buttons/selects so Space and shortcuts reach the image.
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  if (!S.img) return;
  const [x, y] = local(e);
  if (e.button === 2) { e.preventDefault(); if (S.boxMode) { S.boxMode = null; updateHud(); stage.classList.remove("boxmode"); } else undo(); return; }
  if (e.button === 1 || (e.button === 0 && S.space)) {
    e.preventDefault();
    S.press = { mode: "pan", x0: x, y0: y, tx: S.view.tx, ty: S.view.ty };
    stage.classList.add("panning");
    return;
  }
  if (e.button !== 0) return;
  if (S.boxMode) { S.press = { mode: "box", x0: x, y0: y }; return; }
  S.press = { mode: "click", x0: x, y0: y, shift: e.shiftKey, k: hitPoint(x, y), moved: false };
  if (S.press.k >= 0) draw();
});
window.addEventListener("mousemove", (e) => {
  const [x, y] = local(e);
  S.mouse.x = x; S.mouse.y = y;
  const pr = S.press;
  if (S.img) {
    const [ix, iy] = toImg(x, y);
    $("cursorInfo").textContent = ix >= 0 && iy >= 0 && ix <= S.w && iy <= S.h ? `x ${ix.toFixed(1)}  y ${iy.toFixed(1)}` : "";
  }
  if (!pr) {
    if (e.target === canvas) {
      const h = hitPoint(x, y);
      if (h !== S.hoverK) { S.hoverK = h; draw(); }
    }
    return;
  }
  if (pr.mode === "pan") { S.view.tx = pr.tx + x - pr.x0; S.view.ty = pr.ty + y - pr.y0; draw(); return; }
  if (pr.mode === "box") { draw(); return; }
  if (pr.mode === "click" && pr.k >= 0) {
    if (!pr.moved && Math.hypot(x - pr.x0, y - pr.y0) > DRAG_START_PX) { pr.moved = true; snapshot(); }
    if (pr.moved) {
      const [ix, iy] = toImg(x, y), k = cur().keypoints[pr.k];
      k[0] = Math.max(0, Math.min(S.w, ix)); k[1] = Math.max(0, Math.min(S.h, iy));
      draw();
    }
  }
});
window.addEventListener("mouseup", (e) => {
  const pr = S.press;
  if (!pr) return;
  S.press = null;
  stage.classList.remove("panning");
  if (pr.mode === "click" && pr.k >= 0) draw(); // hide the magnifier
  const [x, y] = local(e);
  if (pr.mode === "box") {
    const mode = S.boxMode;
    S.boxMode = null; stage.classList.remove("boxmode");
    const [a, b] = toImg(pr.x0, pr.y0), [c, d] = toImg(x, y);
    setBox(a, b, c, d, mode); updateHud();
    return;
  }
  if (pr.mode !== "click" || e.button !== 0) return;
  if (pr.moved) { changed(); return; }
  if (Math.hypot(x - pr.x0, y - pr.y0) > DRAG_START_PX * 2) return; // a stray drag, not a click
  const [ix, iy] = toImg(x, y);
  placePoint(ix, iy, pr.shift ? 1 : 2);
});
stage.addEventListener("mouseenter", () => { S.mouse.inside = true; });
stage.addEventListener("mouseleave", () => { S.mouse.inside = false; $("cursorInfo").textContent = ""; });
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const [x, y] = local(e);
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  zoomAt(x, y, Math.exp(Math.max(-300, Math.min(300, dy)) * 0.0022)); // wheel down = zoom in, as requested
}, { passive: false });
// Stop the browser's own page zoom on Ctrl+wheel anywhere in the app.
window.addEventListener("wheel", (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });

// ------------------------------------------------------------------ keyboard
window.addEventListener("keydown", (e) => {
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== "file";
  const k = e.key, ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && (k === "+" || k === "=" || e.code === "NumpadAdd")) { e.preventDefault(); zoomKey(1.25); return; }
  if (ctrl && (k === "-" || k === "_" || e.code === "NumpadSubtract")) { e.preventDefault(); zoomKey(0.8); return; }
  if (ctrl && k === "0") { e.preventDefault(); fit(); return; }
  if (ctrl && (k === "s" || k === "S")) { e.preventDefault(); S.dirty = true; save(); return; }
  if (typing) return;
  if (e.code === "Space") {        // hold Space + left drag to pan
    e.preventDefault();
    if (!S.space) { S.space = true; stage.classList.add("space"); }
    return;
  }
  if (ctrl && !e.shiftKey && (k === "z" || k === "Z")) { e.preventDefault(); undo(); return; }
  if (ctrl && (k === "y" || k === "Y" || (e.shiftKey && (k === "z" || k === "Z")))) { e.preventDefault(); redo(); return; }
  if (ctrl || e.altKey) return;
  if (!$("help").classList.contains("hidden")) { if (k === "Escape" || k === "h" || k === "H" || k === "?") toggleHelp(false); return; }
  switch (k) {
    case "a": case "A": case "ArrowLeft": e.preventDefault(); go(-1); break;
    case "d": case "D": case "ArrowRight": e.preventDefault(); go(1); break;
    case "s": case "S": skipPoint(); break;
    case "n": case "N": if (S.img) { snapshot(); newPerson(); changed(); } break;
    case "b": case "B":
      if (!S.img) break;
      S.boxMode = e.shiftKey && cur() ? "redraw" : "new";
      stage.classList.add("boxmode"); updateHud(); break;
    case "Tab": e.preventDefault(); cyclePerson(e.shiftKey ? -1 : 1); break;
    case "Delete": deletePerson(); break;
    case "Escape":
      S.boxMode = null; S.targetK = null; stage.classList.remove("boxmode"); refreshPanels(); draw(); break;
    case "f": case "F": fit(); break;
    case "l": case "L": S.showLabels = !S.showLabels; draw(); break;
    case "p": case "P": prefill(); break;
    case "h": case "H": case "?": toggleHelp(true); break;
  }
});
window.addEventListener("keyup", (e) => { if (e.code === "Space") { e.preventDefault(); S.space = false; stage.classList.remove("space"); } });
window.addEventListener("blur", () => { S.space = false; stage.classList.remove("space"); });

// ------------------------------------------------------------------ side panels
$("imageList").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-i]");
  if (li) openImage(+li.dataset.i);
});
$("personList").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-i]");
  if (!li) return;
  S.active = +li.dataset.i; S.targetK = null; refreshPanels(); draw();
});
$("kpList").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-k]");
  if (!li || !S.img) return;
  const k = +li.dataset.k;
  if (e.target.classList.contains("clr")) { clearPoint(k); return; }
  if (!cur()) { snapshot(); newPerson(); changed(); }
  S.targetK = S.targetK === k ? null : k;
  refreshPanels();
});
$("kpList").addEventListener("mousemove", (e) => {
  const li = e.target.closest("li[data-k]");
  const k = li ? +li.dataset.k : -1;
  if (k !== S.hoverK) { S.hoverK = k; draw(); }
});
$("newPersonBtn").onclick = () => { if (S.img) { snapshot(); newPerson(); changed(); } };
$("boxBtn").onclick = () => { if (S.img) { S.boxMode = "new"; stage.classList.add("boxmode"); updateHud(); } };
$("delPersonBtn").onclick = deletePerson;
document.querySelectorAll(".filters button").forEach((b) => b.onclick = () => {
  document.querySelectorAll(".filters button").forEach((x) => x.classList.toggle("on", x === b));
  S.filter = b.dataset.f; renderList(true);
});
$("filterInput").addEventListener("input", (e) => { S.text = e.target.value; renderList(); });

// ------------------------------------------------------------------ image right-click menu
const menu = { el: $("ctxMenu"), name: null };
function showMenu(name, x, y) {
  menu.name = name;
  $("ctxTitle").textContent = name;
  $("ctxMain").classList.remove("hidden");
  $("ctxRename").classList.add("hidden");
  $("ctxRemove").classList.add("hidden");
  const el = menu.el;
  el.classList.remove("hidden");
  el.style.left = Math.min(x, innerWidth - el.offsetWidth - 8) + "px";
  el.style.top = Math.min(y, innerHeight - el.offsetHeight - 8) + "px";
}
const hideMenu = () => { menu.el.classList.add("hidden"); menu.name = null; };
$("imageList").addEventListener("contextmenu", (e) => {
  const li = e.target.closest("li[data-i]");
  e.preventDefault();
  if (li) showMenu(S.images[+li.dataset.i].name, e.clientX, e.clientY);
});
document.addEventListener("mousedown", (e) => { if (!menu.el.contains(e.target)) hideMenu(); }, true);
menu.el.addEventListener("keydown", (e) => { if (e.key === "Escape") { hideMenu(); e.stopPropagation(); } });
menu.el.addEventListener("click", async (e) => {
  const a = e.target.closest("button")?.dataset.a;
  if (!a) return;
  if (a === "cancel") { hideMenu(); return; }
  if (a === "rename") {
    $("ctxMain").classList.add("hidden"); $("ctxRename").classList.remove("hidden");
    const inp = $("ctxInput"); inp.value = menu.name; inp.focus();
    const dot = menu.name.lastIndexOf(".");
    inp.setSelectionRange(0, dot > 0 ? dot : menu.name.length);   // select the name, not the extension
    return;
  }
  if (a === "remove") { $("ctxMain").classList.add("hidden"); $("ctxRemove").classList.remove("hidden"); return; }
  if (a === "confirm-remove") {
    const name = menu.name; hideMenu();
    const wasCur = S.images[S.idx]?.name === name, i = S.images.findIndex((x) => x.name === name);
    try {
      if (S.dirty) await save();
      const r = await api("/api/remove", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
      prefetched.delete(name);
      if (wasCur) { S.dirty = false; S.idx = -1; }
      const keep = wasCur ? (S.images[i + 1] || S.images[i - 1])?.name : S.images[S.idx]?.name;
      await loadImages(keep);
      toast(`Removed ${esc(name)}. It is in <code>${esc(r.moved_to)}</code> if you need it back.`, 4000);
    } catch (err) { toast("Remove failed: " + esc(err.message), 4000); }
  }
});
$("ctxRename").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = menu.name, new_name = $("ctxInput").value.trim();
  if (!new_name || new_name === name) { hideMenu(); return; }
  try {
    if (S.dirty) await save();
    const r = await api("/api/rename", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, new_name }) });
    hideMenu();
    prefetched.delete(name);
    const wasCur = S.images[S.idx]?.name === name;
    if (wasCur) S.dirty = false;
    await loadImages(wasCur ? r.name : S.images[S.idx]?.name);
    toast(`Renamed to ${esc(r.name)}`);
  } catch (err) { toast("Rename failed: " + esc(err.message), 4000); $("ctxInput").focus(); }
});

// ------------------------------------------------------------------ top bar
$("folderForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (S.dirty) await save();
  try {
    await api("/api/folder", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder: $("folderInput").value }) });
    prefetched.clear();
    await loadImages();
    $("folderInput").blur();
  } catch (err) { toast(esc(err.message), 3500); }
});
$("uploadInput").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  if (!files.length) return;
  const fd = new FormData();
  files.forEach((f) => fd.append("files", f, f.name));
  toast(`Uploading ${files.length} image(s)…`, 60000);
  try {
    if (S.dirty) await save();
    const r = await api("/api/upload", { method: "POST", body: fd });
    toast(`Added ${r.saved.length} image(s)`);
    await loadImages(r.saved[0]);
  } catch (err) { toast("Upload failed: " + esc(err.message), 4000); }
  e.target.value = "";
});
$("schemaSelect").addEventListener("change", (e) => {
  const to = e.target.value;
  if (!S.img) { S.schemaId = to; return; }
  const placed = S.persons.some((p) => p.keypoints.some((k) => k));
  const n = S.cfg.schemas[to].names.length;
  if (placed && n < nK()) {
    const lost = S.persons.reduce((c, p) => c + p.keypoints.slice(n).filter((k) => k).length, 0);
    if (lost && !confirm(`Switching to ${S.cfg.schemas[to].label} drops ${lost} foot/head points on this image. Continue? (Ctrl+Z undoes)`)) {
      e.target.value = S.schemaId; return;
    }
  }
  snapshot();
  S.persons.forEach((p) => { p.keypoints = Array.from({ length: n }, (_, k) => p.keypoints[k] ?? null); });
  S.schemaId = to; S.targetK = null;
  localStorage.setItem("kinetag.schema", to);
  if (placed) changed(); else { refreshPanels(); draw(); }
});
$("exportBtn").onclick = async () => {
  if (S.dirty) await save();
  try {
    const r = await api("/api/export?schema=" + encodeURIComponent($("schemaSelect").value));
    toast(`Exported ${r.annotations} swimmer(s) on ${r.images} image(s) to<br><code>${esc(r.path)}</code><br>` +
      `<a href="/api/export/download?schema=${encodeURIComponent($("schemaSelect").value)}" download>Download</a>`, 9000);
  } catch (err) { toast("Export failed: " + esc(err.message), 4000); }
};
async function prefill() {
  if (!S.img) return;
  try {
    const r = await api("/api/prefill/" + encodeURIComponent(S.images[S.idx].name));
    if (S.persons.some((p) => p.keypoints.some((k) => k)) && !confirm("Replace this image's points with the model's predictions? (Ctrl+Z undoes)")) return;
    snapshot();
    S.persons = [];
    (r.persons || []).forEach((p) => {
      newPerson(p.bbox || null);
      cur().keypoints = Array.from({ length: nK() }, (_, k) => (p.keypoints || [])[k] ?? null);
    });
    S.active = S.persons.length ? 0 : -1;
    changed();
    toast(`Loaded ${S.persons.length} swimmer(s) from predictions. Drag points to correct them.`);
  } catch (err) { toast(esc(err.message), 3500); }
}
$("prefillBtn").onclick = prefill;
function toggleHelp(on) { $("help").classList.toggle("hidden", !on); }
$("helpBtn").onclick = () => toggleHelp(true);
$("helpClose").onclick = () => toggleHelp(false);
$("help").addEventListener("click", (e) => { if (e.target.id === "help") toggleHelp(false); });

// Buttons and the drop-down give focus back to the page so Space / shortcuts keep working.
document.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) b.blur(); });
$("schemaSelect").addEventListener("change", (e) => e.target.blur());

// ------------------------------------------------------------------ start
(async function init() {
  S.cfg = await api("/api/config");
  const sel = $("schemaSelect");
  sel.innerHTML = Object.values(S.cfg.schemas).map((s) => `<option value="${s.id}">${esc(s.label)}</option>`).join("");
  const saved = localStorage.getItem("kinetag.schema");
  sel.value = saved && S.cfg.schemas[saved] ? saved : S.cfg.default_schema;
  S.schemaId = sel.value;
  new ResizeObserver(resize).observe(stage);
  refreshPanels();
  await loadImages();
})().catch((e) => toast("Could not start: " + esc(e.message), 8000));
})();
