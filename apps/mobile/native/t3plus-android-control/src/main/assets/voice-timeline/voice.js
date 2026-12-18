// 16 kHz Kaldi features for the 3D-Speaker model, as configured by sherpa-onnx.
const mel = (f) => 1127 * Math.log(1 + f / 700),
  lo = mel(20),
  step = (mel(7600) - lo) / 81;
const weights = Array.from({ length: 80 }, (_, i) => {
  const bins = [];
  for (let j = 1; j < 256; j++) {
    const w = 1 - Math.abs((mel(31.25 * j) - lo) / step - i - 1);
    if (w > 0) bins.push([j, w]);
  }
  return bins;
});
const win = Float64Array.from(
  { length: 400 },
  (_, i) => (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 399)) ** 0.85,
);
const ct = Float64Array.from({ length: 256 }, (_, i) => Math.cos((Math.PI * i) / 256));
const st = Float64Array.from({ length: 256 }, (_, i) => -Math.sin((Math.PI * i) / 256));
const rev = Array.from({ length: 512 }, (_, i) =>
  parseInt(i.toString(2).padStart(9, "0").split("").reverse().join(""), 2),
);
function features(x) {
  const n = Math.floor((x.length + 80) / 160),
    out = new Float32Array(n * 80),
    means = new Float64Array(80);
  const r = new Float64Array(512),
    im = new Float64Array(512),
    frame = new Float64Array(400);
  for (let k = 0; k < n; k++) {
    let dc = 0;
    for (let j = 0; j < 400; j++) {
      const z = k * 160 - 120 + j;
      dc += frame[j] = x[z < 0 ? -z - 1 : z >= x.length ? 2 * x.length - 1 - z : z];
    }
    dc /= 400;
    r.fill(0);
    im.fill(0);
    for (let j = 0; j < 400; j++)
      r[rev[j]] = (frame[j] - dc - 0.97 * (frame[j ? j - 1 : 0] - dc)) * win[j];
    for (let h = 1; h < 512; h *= 2)
      for (let a = 0; a < 512; a += 2 * h)
        for (let i = 0; i < h; i++) {
          const w = (i * 256) / h,
            p = a + i,
            q = p + h,
            b = ct[w] * r[q] - st[w] * im[q],
            c = ct[w] * im[q] + st[w] * r[q];
          r[q] = r[p] - b;
          im[q] = im[p] - c;
          r[p] += b;
          im[p] += c;
        }
    for (let j = 0; j < 256; j++) r[j] = r[j] * r[j] + im[j] * im[j];
    for (let j = 0; j < 80; j++) {
      let e = 0;
      for (const [a, b] of weights[j]) e += r[a] * b;
      means[j] += out[80 * k + j] = Math.log(Math.max(1.1920928955078125e-7, e));
    }
  }
  for (let i = 0; i < out.length; i++) out[i] -= means[i % 80] / n;
  return out;
}
function norm(v) {
  let m = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  if (!Number.isFinite(m) || m < 1e-9) throw Error("invalid embedding");
  return Float32Array.from(v, (x) => x / m);
}
function dot(a, b) {
  return a.reduce((s, x, i) => s + x * b[i], 0);
}
function concat(parts) {
  const x = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) {
    x.set(p, i);
    i += p.length;
  }
  return x;
}
function probe() {
  let v = 19;
  return Float32Array.from({ length: 8000 }, (_, i) => {
    v = (Math.imul(1664525, v) + 1013904223) >>> 0;
    return Math.sin(i * 0.086) * 0.25 + Math.sin(i * 0.124) * 0.14 + (v / 4294967296) * 0.04 - 0.02;
  });
}

const $ = (id) => document.getElementById(id),
  native = window.FoldVoice;
function decode(s) {
  const b = atob(s),
    a = new Uint8Array(b.length);
  for (let i = 0; i < a.length; i++) a[i] = b.charCodeAt(i);
  return a;
}
function enc(a) {
  let s = "";
  for (let i = 0; i < a.length; i += 16384) s += String.fromCharCode(...a.subarray(i, i + 16384));
  return btoa(s);
}
let engine = "CPU",
  logs = [],
  detect,
  embed,
  resetVad,
  threshold = 0.3;
function diag(s) {
  logs.push(s);
  $("diag").textContent = logs.join("\n");
}
function statusText(s, err = false) {
  $("status").textContent = s;
  $("status").className = err ? "err" : "";
}
async function boot() {
  try {
    statusText("מכין את מעבד ה־NPU ובודק דיוק…");
    const state = JSON.parse(native.init(enc(new Uint8Array(features(probe()).buffer))));
    diag(state.info);
    diag("T3+ · Android AudioRecord · 16 kHz");
    if (!state.ready) throw Error(state.info);
    engine = state.npu ? "NPU + CPU" : "CPU";
    const pack = (a) => enc(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
    detect = async (a) => {
      const v = native.vad(pack(a));
      if (v < 0) throw Error("VAD");
      return v;
    };
    resetVad = () => native.resetVad();
    embed = async (a) => {
      let m = JSON.parse(native.embed(pack(features(a))));
      if (!m.data) throw Error(m.error);
      if (m.fallback) {
        engine = "CPU";
        $("chip").textContent = engine;
        diag(m.fallback);
      }
      return norm(new Float32Array(decode(m.data).buffer));
    };

    resetVad();
    const silence = await detect(new Float32Array(512));
    if (!Number.isFinite(silence) || silence > 0.5) throw Error("VAD silence");
    $("chip").textContent = engine;
    await initializeProfile();
    ready = true;
    if (!profile) statusText("מוכן ליצירת טביעת קול");
    $("restart").hidden = true;
    idle();
  } catch (e) {
    diag(String(e).slice(0, 400));
    $("chip").textContent = "!";
    $("restart").hidden = false;
    $("go").disabled = true;
    $("go").textContent = "המנוע לא זמין";
    statusText("יש לבדוק את קובצי VoiceLabF8 בהורדות ואת הרשאות הגישה לקבצים", true);
  }
}

let markStart = 0,
  markEnd = 0;
const labels = ["שקט / רקע", "הקול שלי", "דיבור אחר", "בזיהוי", "לא הוכרע"];
const colors = ["#70848f", "#78ebc2", "#ffad77", "#92b9ff", "#c2b1f7"];
const seconds = (n) => (n / 10).toFixed(1);
let ledger = [],
  picked = -1,
  playing = -1,
  review = false;
const chart = document.getElementById("wave"),
  get = (id) => document.getElementById(id);
function spanAt(index) {
  const k = ledger[index]?.kind;
  let a = index,
    b = index + 1;
  while (a > 0 && ledger[a - 1].kind === k) a--;
  while (b < ledger.length && ledger[b].kind === k) b++;
  return [a, b];
}
function viewRange() {
  const n = ledger.length;
  return review ? [0, Math.max(n, 1)] : [Math.max(0, n - 80), Math.max(80, n)];
}
function graph() {
  const [a, b] = viewRange(),
    size = chart.getBoundingClientRect();
  if (size.width < 10) return;
  const d = Math.min(3, window.devicePixelRatio || 1),
    w = size.width,
    h = size.height;
  if (chart.width !== Math.round(w * d) || chart.height !== Math.round(h * d)) {
    chart.width = Math.round(w * d);
    chart.height = Math.round(h * d);
  }
  const g = chart.getContext("2d");
  g.setTransform(d, 0, 0, d, 0, 0);
  g.clearRect(0, 0, w, h);
  const x = (i) => (w * (i - a)) / (b - a),
    inc = w / (b - a),
    cy = (h - 26) / 2;
  const tick = Math.max(1, Math.ceil((b - a) / 60)) * 10;
  g.font = "11px monospace";
  g.direction = "ltr";
  for (let i = Math.ceil(a / tick) * tick; i < b; i += tick) {
    g.fillStyle = "#2a3842";
    g.fillRect(x(i), 0, 1, h - 22);
    if (x(i) > w - 26) continue;
    g.fillStyle = "#9eb3be";
    g.fillText(String(i / 10) + "s", x(i) + 3, h - 5);
  }
  g.fillStyle = "#425260";
  g.fillRect(0, cy, w, 1);
  for (let i = a; i < Math.min(b, ledger.length); i++) {
    const { kind, peaks } = ledger[i],
      groups = inc >= 8 ? 4 : inc >= 3.1 ? 2 : 1;
    g.fillStyle = colors[kind];
    g.globalAlpha = kind === 0 ? 0.035 : 0.11;
    g.fillRect(x(i), 0, inc + 0.25, h - 22);
    g.globalAlpha = 1;
    for (let j = 0; j < groups; j++) {
      const peak = Math.max(...peaks.slice((j * 4) / groups, ((j + 1) * 4) / groups));
      const y = Math.max(1, Math.min(1, Math.pow(peak, 0.55)) * (cy - 9));
      g.fillRect(x(i) + (j * inc) / groups, cy - y, Math.max(0.85, (inc / groups) * 0.73), 2 * y);
    }
    g.fillRect(x(i), h - 28, inc + 0.1, 4);
    if (ledger[i].tag) {
      g.fillStyle = tagColors[ledger[i].tag];
      g.fillRect(x(i), 2, inc + 0.1, 5);
    }
  }
  if (picked >= 0 && picked < ledger.length) {
    const l = markStart,
      r = markEnd;
    g.strokeStyle = colors[ledger[picked].kind];
    g.lineWidth = 1.5;
    g.strokeRect(x(l) + 0.75, 1, Math.max(1, x(r) - x(l) - 1.5), h - 24);
  }
  const cursor = playing >= 0 ? playing : review ? picked : ledger.length;
  if (cursor >= 0 && ledger.length) {
    g.fillStyle = "#fff";
    g.fillRect(Math.max(0, Math.min(w - 2, x(cursor) - 1)), 0, 1.6, h - 21);
  }
  const latest = ledger[picked >= 0 ? picked : ledger.length - 1];
  const current =
    latest?.kind === 3 && !review
      ? (ledger.slice(-6).findLast((v) => v.kind === 1 || v.kind === 2) ?? latest)
      : latest;
  const badge = get("state");
  badge.textContent = current ? labels[current.kind] : "ממתין לשמע";
  badge.style.color = current ? colors[current.kind] : "#b6c5cb";
  const n = ledger.length;
  get("elapsed").textContent = seconds(n) + "s";
  get("volume").style.width =
    (n ? Math.min(100, 100 * Math.pow(Math.max(...ledger[n - 1].peaks), 0.55)) : 0) + "%";
  get("volume").style.backgroundColor = n ? colors[ledger[n - 1].kind] : colors[0];
  get("scope").textContent = review ? "כל ההקלטה" : n ? "8 שניות אחרונות" : "ציר הזמן";
  chart.setAttribute("aria-label", badge.textContent + " · " + seconds(n) + " שניות");
}
function showSelection(i) {
  if (!review || i < 0 || i >= ledger.length) return;
  picked = i;
  [markStart, markEnd] = spanAt(i);
  if (ledger[i].tag) {
    markStart = i;
    markEnd = i + 1;
    while (markStart > 0 && ledger[markStart - 1].tag === ledger[i].tag) markStart--;
    while (markEnd < ledger.length && ledger[markEnd].tag === ledger[i].tag) markEnd++;
  }
  describeMark();
}
const tagColors = ["", "#78ebc2", "#ffad77", "#d2afff"];
const tagNames = ["", "אני", "דובר אחר", "שנינו יחד"];
function describeMark() {
  const a = markStart,
    b = markEnd,
    i = picked,
    p = ledger[i];
  get("fromFrame").max = ledger.length - 1;
  get("toFrame").max = ledger.length;
  get("fromFrame").value = a;
  get("toFrame").value = b;
  const tag = ledger[a].tag;
  for (const btn of get("tags").querySelectorAll("button"))
    btn.setAttribute(
      "aria-pressed",
      String(
        !!tag &&
          Number(btn.dataset.tag) === tag &&
          ledger.slice(a, b).every((row) => row.tag === tag),
      ),
    );
  const info = get("selection");
  info.hidden = false;
  get("where").textContent = seconds(a) + " – " + seconds(b) + " s";
  get("which").textContent =
    labels[p.kind] + (Number.isFinite(p.score) ? " · ציון " + p.score.toFixed(2) : "");
  get("which").style.color = colors[p.kind];
  get("cursor").value = i;
  graph();
}
function summary() {
  const tagged = ledger.filter((row) => row.tag);
  const amount = (k) => tagged.filter((row) => row.tag === k).length;
  const total = tagNames
    .map((name, i) => (i && amount(i) ? name + " " + seconds(amount(i)) + " ש׳" : ""))
    .filter(Boolean);
  const speaker = (k) =>
    tagged.filter((row) => row.tag === k && Number.isFinite(row.score)).map((row) => row.score);
  const me = speaker(1),
    other = speaker(2);
  if (me.length >= 10 && other.length >= 10) {
    const a = Math.min(...me),
      b = Math.max(...other),
      cut = Math.floor((a + b) * 50) / 100;
    total.push(
      a > b && cut >= 0 && cut <= 0.8 && cut >= b && cut < a
        ? "סף מוצע לניסוי הזה " + cut.toFixed(2)
        : "הציונים חופפים או מחוץ לטווח. נסה דוגמאות נקיות נוספות.",
    );
  }
  get("notes").textContent = total.join(" · ");
}
get("tags").onclick = (e) => {
  const tag = e.target.dataset.tag;
  if (!tag || picked < 0) return;
  for (let i = markStart; i < markEnd; i++) ledger[i].tag = Number(tag);
  summary();
  describeMark();
};
get("fromFrame").oninput = (e) => {
  markStart = Math.min(+e.target.value, markEnd - 1);
  picked = markStart;
  describeMark();
};
get("toFrame").oninput = (e) => {
  markEnd = Math.max(+e.target.value, markStart + 1);
  picked = markEnd - 1;
  describeMark();
};
function timelineReset() {
  get("notes").textContent = "";
  ledger = [];
  picked = playing = -1;
  review = false;
  get("selection").hidden = get("review").hidden = true;
  get("segments").replaceChildren();
  get("totals").textContent = "";
  graph();
}
function timelineReview() {
  summary();
  review = true;
  get("review").hidden = !ledger.length;
  get("cursor").max = Math.max(0, ledger.length - 1);
  get("cursor").value = 0;
  const count = (k) => ledger.filter((row) => row.kind === k).length;
  get("totals").textContent = [1, 2, 4, 0]
    .filter(count)
    .map((k) => labels[k] + " " + seconds(count(k)) + " ש׳")
    .join("  ·  ");
  const list = get("segments");
  list.replaceChildren();
  for (let a = 0; a < ledger.length;) {
    const start = a,
      [, b] = spanAt(a),
      kind = ledger[a].kind;
    if (kind !== 0) {
      const button = document.createElement("button");
      button.type = "button";
      button.style.color = colors[kind];
      button.textContent = labels[kind] + " · ⁦" + seconds(a) + "–" + seconds(b) + "s⁩";
      button.onclick = () => showSelection(start);
      list.append(button);
    }
    a = b;
  }
  graph();
}
chart.onclick = (e) => {
  if (review)
    showSelection(
      Math.min(ledger.length - 1, Math.floor((e.offsetX * ledger.length) / chart.clientWidth)),
    );
};
get("cursor").oninput = (e) => showSelection(Number(e.target.value));
new ResizeObserver(graph).observe(chart);
graph();

let anchor = null,
  learned = null,
  updates = 0,
  sourceCount = 0,
  learning = true,
  revision = "",
  voiceDb;
function blend(a, b, k) {
  return norm(a.map((v, i) => v * (1 - k) + b[i] * k));
}
function average(rows) {
  const sum = new Float32Array(512);
  for (const v of rows) for (let j = 0; j < 512; j++) sum[j] += v[j];
  return norm(sum);
}
function stateData() {
  return { anchor, learned, updates, sourceCount, learning };
}
function applyProfile(data) {
  anchor = data?.anchor ?? null;
  learned = data?.learned ?? null;
  updates = data?.updates ?? 0;
  sourceCount = data?.sourceCount ?? 0;
  learning = data?.learning ?? true;
  profile = anchor ? (updates ? blend(anchor, learned, 0.32) : anchor) : null;
  $("learning").checked = learning;
  $("count").textContent = profile
    ? (sourceCount ? sourceCount + " הודעות קוליות" : "דגימה אישית") +
      " · " +
      (updates === 1 ? "עדכון אחד" : updates + " עדכונים")
    : "טרם נוצרה טביעה";
  $("undo").hidden = !updates;
}
function requestIdb(req) {
  return new Promise((ok, bad) => {
    req.onsuccess = () => ok(req.result);
    req.onerror = () => bad(req.error);
  });
}
async function db() {
  if (!voiceDb) {
    const req = indexedDB.open("fold-voice-v1", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("profile");
    voiceDb = await requestIdb(req);
  }
  return voiceDb;
}
async function restore() {
  const record = await requestIdb(
    (await db()).transaction("profile").objectStore("profile").get("mine"),
  );
  revision = record?.id || "";
  if (!record) {
    applyProfile(null);
    return false;
  }
  const bytes = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: record.iv },
    record.key,
    record.body,
  );
  const d = JSON.parse(new TextDecoder().decode(bytes));
  applyProfile({ ...d, anchor: unpackVector(d.anchor), learned: unpackVector(d.learned) });
  return true;
}
function packVector(v) {
  return enc(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
}
function unpackVector(s) {
  const v = new Float32Array(decode(s).buffer);
  if (v.length !== 512) throw Error("Invalid dimensions");
  return norm(v);
}
async function saveData(d) {
  let record;
  if (d) {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = new TextEncoder().encode(
      JSON.stringify({ ...d, anchor: packVector(d.anchor), learned: packVector(d.learned) }),
    );
    const body = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes);
    record = { key, iv, body, id: enc(iv) };
  }
  const tx = (await db()).transaction("profile", "readwrite"),
    table = tx.objectStore("profile");
  await new Promise((ok, bad) => {
    tx.oncomplete = ok;
    tx.onabort = () => bad(Error("הטביעה השתנתה. יש לטעון מחדש."));
    const q = table.get("mine");
    q.onsuccess = () => {
      if ((q.result?.id || "") !== revision) {
        tx.abort();
        return;
      }
      if (d) table.put(record, "mine");
      else table.delete("mine");
    };
  });
  revision = record?.id || "";
  applyProfile(d);
}
function enroll(v, n = 0) {
  return saveData({ anchor: v, learned: v, updates: 0, sourceCount: n, learning });
}
function lockLearning(lock) {
  for (const id of ["learning", "undo"]) $(id).disabled = lock;
}
async function changeProfile(fn) {
  if (run || busy || !ready) return;
  busy = true;
  go.disabled = mic.disabled = reset.disabled = true;
  lockLearning(true);
  try {
    await fn();
  } catch (e) {
    applyProfile(stateData());
    statusText(e.message, true);
  } finally {
    idle();
  }
}
$("learning").onchange = () =>
  changeProfile(async () => {
    const on = $("learning").checked;
    if (anchor) await saveData({ ...stateData(), learning: on });
    else learning = on;
    statusText(on ? "למידה פעילה בבדיקות ״רק אני״" : "הלמידה נעצרה");
  });
$("undo").onclick = () =>
  changeProfile(async () => {
    await enroll(anchor, sourceCount);
    statusText("חזרת לטביעה המקורית");
  });
async function adapt(r) {
  if (
    !learning ||
    !anchor ||
    r.mode !== "test" ||
    r.caseId !== 0 ||
    r.errors ||
    ledger.some((row) => row.kind === 4) ||
    !r.scores.length ||
    r.scores.some((s) => s <= threshold) ||
    r.voiced < 40
  )
    return;
  const audio = concat(r.speech),
    rows = [];
  for (const start of [0, audio.length - 32000]) {
    const v = await embed(audio.slice(start, start + 32000));
    if (dot(v, anchor) < 0.55 || dot(v, profile) < 0.55) return;
    rows.push(v);
  }
  if (dot(rows[0], rows[1]) < 0.52) return;
  const candidate = blend(learned, average(rows), 0.15);
  if (dot(anchor, candidate) < 0.85) return;
  await saveData({ ...stateData(), learned: candidate, updates: updates + 1 });
  statusText("הבדיקה הסתיימה וטביעת הקול עודכנה");
}
async function initializeProfile() {
  try {
    const found = await restore();
    if (found) statusText("טביעת הקול נטענה מהמכשיר");
  } catch (e) {
    diag("Profile: " + e.name);
    statusText("טעינת הטביעה נכשלה. נסה לטעון מחדש.", true);
  }
}

let ready = false,
  profile = null,
  run = null,
  busy = false,
  raw = null,
  clean = null,
  player = null,
  ctx = null;
const go = $("go"),
  mic = $("probe"),
  reset = $("reset"),
  scenario = $("case");
let playbackClock;
function idle() {
  busy = false;
  lockLearning(false);
  go.disabled = !ready;
  mic.disabled = !ready;
  reset.hidden = !profile && !raw;
  reset.disabled = false;
  scenario.disabled = false;
  $("threshold").disabled = false;
  scenario.hidden = !profile;
  go.className = "";
  go.textContent = profile ? "התחלת בדיקה" : "הקלטת הקול שלי";
  $("step").textContent = profile ? "בדיקה בזמן אמת" : "יצירת טביעת קול";
  $("timer").textContent = profile ? "00:30" : "00:20";
  $("hint").textContent = profile
    ? "הצבע מתעדכן בכל חצי שנייה של דיבור. אחרי עצירה, גע בקטע כדי לשמוע אותו."
    : "נתחיל ב־20 שניות של דיבור רגיל במקום שקט. אפשר לקרוא בקול או לספר על היום שלך.";
  graph();
}
function silencePlayer() {
  clearInterval(playbackClock);
  playing = -1;
  graph();
  $("clip").textContent = "האזנה לקטע הנבחר";
  if (player) {
    player.onended = null;
    player.stop();
    player = null;
  }
  $("raw").textContent = "▶ מקור";
  $("filtered").textContent = "▶ אחרי סינון";
}
async function play(id, data, offset = 0) {
  let prev = player?.id;
  silencePlayer();
  if (id === prev || !data?.length) return;
  ctx ??= new AudioContext();
  await ctx.resume();
  const b = ctx.createBuffer(1, data.length, 16000);
  b.copyToChannel(data, 0);
  let s = ctx.createBufferSource();
  s.id = id;
  s.buffer = b;
  s.connect(ctx.destination);
  s.onended = () => {
    if (player === s) silencePlayer();
  };
  player = s;
  const started = ctx.currentTime;
  s.start();
  playbackClock = setInterval(() => {
    playing = offset + 10 * (ctx.currentTime - started);
    graph();
  }, 70);
  $(id).textContent = "■ עצירה";
}
$("clip").hidden = false;
$("clip").onclick = () => {
  if (!raw || picked < 0) return;
  const a = markStart,
    b = markEnd;
  void play("clip", raw.slice(a * 1600, b * 1600), a);
};
$("saveGraph").onclick = () => {
  if (!review || run || busy) return;
  const entries = ledger.map(({ kind, score, peaks, tag }) => [
    kind,
    score ?? null,
    ...peaks.map((value) => Number(value.toFixed(4))),
    tag || 0,
  ]);
  const name = native.saveTimeline(JSON.stringify({ version: 1, entries }));
  statusText(name ? "נשמר בהורדות · " + name : "שמירת הציר נכשלה", !name);
};
$("clearAudio").onclick = () => {
  if (run || busy) return;
  silencePlayer();
  raw = clean = null;
  $("clearAudio").hidden = $("listen").hidden = true;
  clearStats();
  statusText("ההקלטה נוקתה. טביעת הקול נשמרה.");
};
$("raw").onclick = () => play("raw", raw);
$("filtered").onclick = () => play("filtered", clean);
$("threshold").oninput = (e) => {
  threshold = Number(e.target.value);
  $("value").textContent = threshold.toFixed(2);
  $("note").textContent = "הסף החדש יחול מהבדיקה הבאה.";
};
function clearStats() {
  timelineReset();
  $("verdict").style.color = "";
  for (const id of ["score", "sent", "latency"]) $(id).textContent = "—";
  $("verdict").textContent = "ממתין לדגימה";
}
reset.onclick = () =>
  changeProfile(async () => {
    silencePlayer();
    await saveData(null);
    raw = clean = null;
    $("history").replaceChildren();
    $("clearAudio").hidden = $("listen").hidden = true;
    clearStats();
    statusText("הטביעה והדגימות נמחקו");
  });
function floats(b) {
  return Float32Array.from(
    new Int16Array(b.buffer, b.byteOffset, b.byteLength / 2),
    (v) => v / 32768,
  );
}
function newRun(mode) {
  resetVad();
  return {
    mode,
    caseId: scenario.selectedIndex,
    limit: mode === "probe" ? 20 : mode === "enroll" ? 200 : 300,
    frames: [],
    speech: [],
    voiced: 0,
    passed: 0,
    left: new Float32Array(),
    lat: null,
    errors: 0,
    queue: Promise.resolve(),
    scores: [],
    pending: [],
  };
}
async function classify(r) {
  const indices = r.pending;
  r.pending = [];
  if (!indices.length) return;
  let score = null;
  if (indices.length >= 2) {
    try {
      const v = await embed(concat(indices.map((i) => r.frames[i])));
      score = dot(v, profile);
      if (!Number.isFinite(score)) throw Error("invalid score");
      r.scores.push(score);
      if (r.lat === null) {
        r.lat = Math.round(performance.now() - ledger[indices[0]].stamp);
        $("latency").textContent = String(r.lat);
      }
    } catch {
      score = null;
      r.errors++;
    }
  }
  const kind = score === null ? 4 : score > threshold ? 1 : 2;
  for (const i of indices) {
    ledger[i].kind = kind;
    ledger[i].score = score;
  }
  if (kind === 1) r.passed += indices.length;
  $("score").textContent = score === null ? "—" : score.toFixed(2);
  $("verdict").textContent = labels[kind];
  $("verdict").style.color = colors[kind];
  $("sent").textContent = r.voiced ? Math.round((100 * r.passed) / r.voiced) + "%" : "—";
}
async function processFrame(r, a, index) {
  const row = ledger[index];
  if (r.mode === "probe") {
    row.kind = 4;
    graph();
    return;
  }
  const all = concat([r.left, a]);
  let pos = 0,
    p = 0,
    n = 0;
  while (pos + 512 <= all.length) {
    p += await detect(all.subarray(pos, pos + 512));
    pos += 512;
    n++;
  }
  r.left = all.slice(pos);
  if (!Number.isFinite(p / n)) throw Error("VAD");
  const voiced = p / n >= 0.5;
  if (!voiced) row.kind = 0;
  if (voiced) {
    r.voiced++;
    if (r.mode === "enroll" || (r.mode === "test" && learning && r.caseId === 0)) r.speech.push(a);
  }
  if (r.mode === "enroll") {
    if (voiced) row.kind = 4;
    statusText("זוהו " + (r.voiced / 10).toFixed(1) + " שניות דיבור · נדרשות לפחות 8");
  } else {
    if (voiced) r.pending.push(index);
    if (r.pending.length >= 5 || (!voiced && r.pending.length && index - r.pending.at(-1) >= 2))
      await classify(r);
  }
  graph();
}
function projectedAudio(r) {
  const result = new Float32Array(r.frames.length * 1600);
  for (let i = 0; i < r.frames.length; i++) {
    if (ledger[i].kind !== 1) continue;
    const offset = i * 1600;
    result.set(r.frames[i], offset);
    for (let j = 0; j < 64; j++) {
      if (ledger[i - 1]?.kind !== 1) result[offset + j] *= j / 64;
      if (ledger[i + 1]?.kind !== 1) result[offset + 1599 - j] *= j / 64;
    }
  }
  return result;
}

async function finish() {
  let r = run;
  if (!r) return;
  run = null;
  busy = true;
  go.disabled = true;
  go.textContent = "מעבד את הדגימה…";
  clearTimeout(r.limitTimer);
  r.stop();
  try {
    await r.queue;
    if (r.failure) throw r.failure;
    if (!r.frames.length) throw Error("לא התקבל שמע. נסה שוב.");
    raw = concat(r.frames);
    clean = null;
    if (!raw.some((v) => v !== 0)) {
      raw = null;
      throw Error("המיקרופון נפתח אך התקבל שקט מוחלט. בדוק את הגישה למיקרופון ונסה שוב.");
    }
    if (r.mode === "enroll") {
      if (r.voiced < 80) throw Error("זוהו פחות מ־8 שניות דיבור. נסה שוב במקום שקט.");
      const a = concat(r.speech),
        mean = new Float32Array(512);
      for (let i = 0; i + 32000 <= a.length; i += 16000) {
        const v = await embed(a.slice(i, i + 32000));
        for (let k = 0; k < 512; k++) mean[k] += v[k];
      }
      await enroll(norm(mean));
      statusText("טביעת הקול מוכנה. אפשר להתחיל לבדוק.");
      raw = null;
    } else if (r.mode === "test") {
      await classify(r);
      clean = projectedAudio(r);
      timelineReview();
      const label = scenario.value,
        el = document.createElement("div");
      el.textContent =
        label +
        " · " +
        (r.passed / 10).toFixed(1) +
        " מתוך " +
        (r.voiced / 10).toFixed(1) +
        " שנ׳ דיבור עברו";
      const sub = document.createElement("span");
      sub.textContent =
        "סף " +
        threshold.toFixed(2) +
        " · " +
        r.scores.length +
        " החלטות · " +
        r.errors +
        " כשלי זיהוי";
      el.append(document.createElement("br"), sub);
      const h = $("history");
      h.prepend(el);
      if (h.children.length > 6) h.lastChild.remove();
      statusText(
        r.errors
          ? "קטעים ללא זיהוי הושתקו"
          : r.passed
            ? "הבדיקה הסתיימה. אפשר להשוות."
            : r.voiced
              ? "כל הדיבור סונן"
              : "לא זוהה דיבור",
        !!r.errors,
      );
      try {
        await adapt(r);
      } catch {
        statusText("ההקלטה הסתיימה ללא עדכון טביעה", true);
      }
    } else
      statusText(
        "התקבל אות מהמיקרופון · " + (raw.length / 16000).toFixed(1) + " שניות. לחץ על מקור להאזנה.",
      );
  } catch (e) {
    statusText(String(e.message || e).slice(0, 130), true);
  } finally {
    $("clearAudio").hidden = $("listen").hidden = !raw;
    $("filtered").disabled = !clean?.length;
    idle();
  }
}
let nextId = 0;
const denied = "יש לאפשר גישה למיקרופון בהגדרות האפליקציה.";
const unavailable = "המיקרופון לא זמין. בדוק שהגישה למיקרופון פעילה וסגור הקלטות או שיחות אחרות.";
function acceptAudio(r, a) {
  if (run !== r) return;
  const stamp = performance.now() - 100;
  const index = r.frames.length;
  r.frames.push(a);
  const peaks = [0, 400, 800, 1200].map((start) => {
    let value = 0;
    for (let j = start; j < start + 400; j++) value += a[j] * a[j];
    return Math.sqrt(value / 400);
  });
  ledger.push({ kind: 3, peaks, stamp });
  graph();
  $("timer").textContent =
    "00:" + String(Math.ceil((r.limit - r.frames.length) / 10)).padStart(2, "0");
  r.queue = r.queue
    .then(() => processFrame(r, a, index))
    .catch((e) => {
      r.failure = e;
      if (run === r) void finish();
    });
  if (r.frames.length >= r.limit) void finish();
}
window.onLabPermission = (ok) => statusText(ok ? "ההרשאה ניתנה. לחץ שוב כדי להקליט." : denied, !ok);
window.onLabFrame = (id, s) => {
  const r = run;
  if (!r || r.id !== id) return;
  if (!s) {
    r.failure = Error(unavailable);
    void finish();
    return;
  }
  acceptAudio(r, floats(decode(s)));
};
function openNative(r) {
  r.id = ++nextId;
  const code = native.startMic(r.id, r.limit);
  if (code !== "ready")
    throw Error(
      {
        permission: "לאחר אישור המיקרופון לחץ שוב כדי להקליט.",
        denied,
        paused: "יש להישאר במסך הבדיקה",
      }[code] || unavailable,
    );
  r.stop = () => native.stopMic(r.id);
}
async function start(mode) {
  if (busy || run) return;
  busy = true;
  lockLearning(true);
  silencePlayer();
  go.disabled = mic.disabled = reset.disabled = scenario.disabled = $("threshold").disabled = true;
  $("clearAudio").hidden = $("listen").hidden = true;
  raw = clean = null;
  clearStats();
  let r;
  try {
    r = newRun(mode);
    openNative(r);
    if (document.hidden) throw Error("יש להישאר במסך הבדיקה");
    run = r;
    busy = false;
    go.className = "record";
    go.textContent = "■ עצירת ההקלטה";
    go.disabled = false;
    $("timer").textContent = "00:" + String(r.limit / 10).padStart(2, "0");
    r.limitTimer = setTimeout(
      () => {
        if (run === r) {
          r.failure = Error(unavailable);
          void finish();
        }
      },
      r.limit * 100 + 2000,
    );
    statusText(mode === "test" ? "מקשיב ומסנן…" : "מקליט במכשיר…");
  } catch (e) {
    r?.stop?.();
    statusText(e.name === "NotReadableError" ? unavailable : e.message, true);
    idle();
  }
}

go.onclick = () => {
  if (!ready) boot();
  else if (run) void finish();
  else void start(profile ? "test" : "enroll");
};
mic.onclick = () => start("probe");
$("restart").onclick = () => {
  if (!run && !busy && !ready) void boot();
};
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    silencePlayer();
    if (run) {
      run.caseId = -1;
      void finish();
    }
  }
});
window.addEventListener("pagehide", () => {
  silencePlayer();
  if (run) {
    run.caseId = -1;
    void finish();
  }
});
boot();
