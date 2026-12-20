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
  activeModelId = "base",
  modelsCatalog = null,
  logs = [],
  detect,
  embed,
  resetVad,
  threshold = 0.3,
  autoWho = true;
function diag(s) {
  logs.push(s);
  $("diag").textContent = logs.join("\n");
}
let lastStatus = "";
function statusText(s, err = false, publish = true) {
  $("status").textContent = s;
  $("status").className = err ? "err" : "";
  const key = (err ? "!" : "") + s;
  if (publish && key !== lastStatus) {
    lastStatus = key;
    emit("status", { message: String(s).slice(0, 160), err });
  }
}
function emitProfileState() {
  emit("profileState", {
    hasProfile: Boolean(profile),
    learning,
    autoWho,
    updates,
    sourceCount,
    modelId: activeModelId,
    models: modelsCatalog,
  });
}
function desertAntState() {
  try {
    return native.desertAntStatus ? JSON.parse(native.desertAntStatus()) : null;
  } catch {
    return null;
  }
}
function updateDaStatus(models) {
  const el = $("daStatus");
  if (!el || !models) return;
  const cached = ["clear", "who", "ear", "uhm"].filter((id) => models[id]);
  el.textContent = cached.length
    ? "Desert Ant במטמון: " + cached.join(", ")
    : "Desert Ant: יורד בהרצה הראשונה";
}
async function boot() {
  try {
    statusText("מכין את מעבד ה־NPU ובודק דיוק…");
    const state = JSON.parse(native.init(enc(new Uint8Array(features(probe()).buffer))));
    diag(state.info);
    diag("T3+ · Android AudioRecord · 16 kHz");
    if (!state.ready) throw Error(state.info);
    engine = state.npu ? "NPU + CPU" : "CPU";
    activeModelId = state.modelId || "base";
    modelsCatalog = state.models || null;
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
    const daModels = desertAntState();
    updateDaStatus(daModels);
    emit("ready", {
      hasProfile: Boolean(profile),
      supportsLiveControl: true,
      autoWho,
      modelId: activeModelId,
      desertAnt: { available: Boolean(daModels), models: daModels },
    });
    emitProfileState();
    if (!profile) statusText("מוכן ליצירת טביעת קול");
    $("restart").hidden = true;
    idle();
  } catch (e) {
    diag(String(e).slice(0, 400));
    const detail = String(e?.message || e).slice(0, 240);
    emit("unavailable", { message: detail });
    $("chip").textContent = "!";
    $("restart").hidden = false;
    $("go").disabled = true;
    $("go").textContent = "המנוע לא זמין";
    statusText("מנוע הקול לא זמין: " + detail.slice(0, 140), true);
  }
}

const labels = ["שקט / רקע", "הקול שלי", "דיבור אחר", "בזיהוי", "לא הוכרע"];
const colors = ["#70848f", "#78ebc2", "#ffad77", "#92b9ff", "#c2b1f7"];
let ledger = [],
  review = false,
  hasClear = false,
  nativePlaying = null;
function emit(type, data = {}) {
  native.publishTimeline(JSON.stringify({ version: 1, type, engine, ...data }));
}
// Only level bins and classification results cross into the thread document.
function rows(offset, end) {
  return ledger
    .slice(offset, end)
    .map(({ kind, score, peaks, tag, speakerId }) => [
      kind,
      score == null ? null : Number(score.toFixed(4)),
      ...peaks.map((value) => Number(value.toFixed(4))),
      tag || 0,
      typeof speakerId === "number" ? speakerId : -1,
    ]);
}
function timelineReset() {
  native.cancelChain?.();
  ledger = [];
  review = false;
  hasClear = false;
  $("saveGraph").hidden = true;
  emit("clear");
}
window.onDesertAntEvent = (rawJson) => {
  let msg;
  try {
    msg = JSON.parse(rawJson);
  } catch {
    return;
  }
  if (msg?.version !== 1) return;
  if (msg.type === "pipelineStatus") {
    statusText(msg.message || "");
  } else if (msg.type === "pipeline") {
    if (msg.clear) hasClear = true;
    if (msg.models) updateDaStatus(msg.models);
    const done = ["clear", "who", "ear", "uhm"].filter((k) => msg[k]);
    diag("Desert Ant (" + msg.source + ", " + msg.totalMs + "ms): " + done.join(" -> "));
    statusText("ניתוח Desert Ant הושלם");
  } else if (msg.type === "pipelineError") {
    statusText("שגיאת שרשור: " + (msg.message || ""), true);
  } else if (msg.type === "pipelineCancelled") {
    statusText("השרשור בוטל");
  }
  emit(msg.type, msg);
};
window.onNativePlayback = (sourceId, index, ended) => {
  if (ended) {
    if (nativePlaying === sourceId) nativePlaying = null;
    if (review) emit("position", { index: -1 });
    return;
  }
  nativePlaying = sourceId;
  if (review) emit("position", { source: sourceId, index });
};
window.onTimelineAction = (command) => {
  try {
    const sep = command.indexOf(":");
    if (sep < 0) return;
    const body = command.slice(sep + 1);
    if (body === "stop-play") {
      silencePlayer();
      return;
    }
    if (body === "cancel-chain") {
      native.cancelChain?.();
      return;
    }
    if (body === "stop-live") {
      if (run) void finish();
      return;
    }
    if (body === "clear-audio") {
      if (run || busy) return;
      silencePlayer();
      raw = clean = null;
      native.clearRecording?.();
      $("clearAudio").hidden = $("listen").hidden = true;
      clearStats();
      statusText("ההקלטה נוקתה. טביעת הקול נשמרה.");
      return;
    }
    if (body === "enroll") {
      if (ready && !run && !busy) void start("enroll");
      return;
    }
    if (body === "reset-profile") {
      resetProfile();
      return;
    }
    if (body === "set-learning:0" || body === "set-learning:1") {
      setLearning(body.endsWith("1"));
      return;
    }
    if (body === "undo-learning") {
      undoLearning();
      return;
    }
    if (body === "set-auto-who:0" || body === "set-auto-who:1") {
      autoWho = body.endsWith("1");
      emitProfileState();
      return;
    }
    if (body.startsWith("set-model:")) {
      void switchModel(body.slice("set-model:".length));
      return;
    }
    if (body === "export-timeline") {
      exportTimeline();
      return;
    }
    if (body.startsWith("start-live:")) {
      if (!ready) {
        statusText("מנוע הקול עדיין נטען — נסה שוב בעוד רגע", false);
        return;
      }
      if (busy) {
        statusText("מנוע הקול עסוק בעיבוד — המתן רגע", false);
        return;
      }
      if (run) return;
      const [, caseRaw, thRaw] = body.split(":");
      const caseId = Number(caseRaw);
      const th = Number(thRaw);
      if (Number.isInteger(caseId) && caseId >= 0 && caseId <= 4) {
        scenario.selectedIndex = caseId;
      }
      if (Number.isFinite(th) && th >= 0 && th < 0.9) {
        threshold = th;
        $("threshold").value = th.toFixed(2);
        $("value").textContent = th.toFixed(2);
      }
      void start("test");
      return;
    }
    if (!review || run || busy || !raw) return;
    if (body.startsWith("chain:")) {
      silencePlayer();
      if (!native.runChain?.(body)) statusText("לא ניתן להפעיל את השרשור.", true);
      return;
    }
    if (body.startsWith("enroll-mask:")) {
      const bits = body.slice("enroll-mask:".length);
      if (bits.length === ledger.length && /^[01]+$/.test(bits)) void enrollFromMask(bits);
      return;
    }
    const [, type, rangeStart, rangeStop, tag] = command.split(":");
    if (type === "preview") {
      if (rangeStart.length === ledger.length && /^[01]+$/.test(rangeStart))
        void play(
          "preview",
          projectedAudio(raw, (i) => rangeStart[i] === "1"),
        );
      return;
    }
    if (type === "preview-clear") {
      if (!hasClear || rangeStart.length !== ledger.length || !/^[01]+$/.test(rangeStart)) return;
      const prev = nativePlaying;
      silencePlayer();
      if (prev !== "preview-clear")
        native.playNative?.("preview-clear", true, 0, ledger.length, rangeStart);
      return;
    }
    const a = Number(rangeStart),
      b = Number(rangeStop);
    if (!(Number.isInteger(a) && Number.isInteger(b) && a >= 0 && a < b && b <= ledger.length))
      return;
    if (type === "play-clear") {
      if (!hasClear) return;
      const sourceId = a === 0 && b === ledger.length ? "clear" : "clear-clip";
      const prev = nativePlaying;
      silencePlayer();
      if (prev !== sourceId) native.playNative?.(sourceId, true, a, b, "");
      return;
    }
    if (type === "clip") {
      const sourceId = a === 0 && b === ledger.length ? "raw" : "clip";
      void play(sourceId, raw.slice(a * 1600, b * 1600), a);
    }
    if (type === "tag" && /^[0-3]$/.test(tag)) {
      for (let i = a; i < b; i++) ledger[i].tag = Number(tag);
    }
  } catch (e) {
    statusText("שגיאת פעולה: " + String(e?.message || e).slice(0, 120), true);
  }
};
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
  const sum = new Float32Array(rows[0].length);
  for (const v of rows) for (let j = 0; j < sum.length; j++) sum[j] += v[j];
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
  try {
    native.setProfile?.(profile ? packVector(profile) : "");
  } catch {}
  $("learning").checked = learning;
  $("count").textContent = profile
    ? (sourceCount ? sourceCount + " הודעות קוליות" : "דגימה אישית") +
      " · " +
      (updates === 1 ? "עדכון אחד" : updates + " עדכונים")
    : "טרם נוצרה טביעה";
  $("undo").hidden = !updates;
}
function profileKey() {
  return activeModelId === "base" ? "mine" : "mine:" + activeModelId;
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
    (await db()).transaction("profile").objectStore("profile").get(profileKey()),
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
  if (v.length < 64 || v.length > 2048) throw Error("Invalid dimensions");
  return norm(v);
}
async function saveData(d) {
  const slot = profileKey();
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
    const q = table.get(slot);
    q.onsuccess = () => {
      if ((q.result?.id || "") !== revision) {
        tx.abort();
        return;
      }
      if (d) table.put(record, slot);
      else table.delete(slot);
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
function setLearning(on) {
  return changeProfile(async () => {
    if (anchor) await saveData({ ...stateData(), learning: on });
    else {
      learning = on;
      $("learning").checked = on;
    }
    statusText(on ? "למידה פעילה בבדיקות ״רק אני״" : "הלמידה נעצרה");
    emitProfileState();
  });
}
function undoLearning() {
  return changeProfile(async () => {
    if (!anchor) return;
    await enroll(anchor, sourceCount);
    statusText("חזרת לטביעה המקורית");
    emitProfileState();
  });
}
$("learning").onchange = () => setLearning($("learning").checked);
$("undo").onclick = undoLearning;
async function adapt(r) {
  if (
    !learning ||
    !anchor ||
    r.mode !== "test" ||
    r.caseId < 0 ||
    r.errors ||
    ledger.some((row) => row.kind === 4) ||
    r.scores.length < 4 ||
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
  emitProfileState();
}
async function enrollFromMask(bits) {
  busy = true;
  silencePlayer();
  go.disabled = mic.disabled = reset.disabled = true;
  lockLearning(true);
  try {
    const parts = [];
    for (let i = 0; i < ledger.length; i++)
      if (bits[i] === "1") parts.push(raw.subarray(i * 1600, (i + 1) * 1600));
    const selected = concat(parts);
    if (selected.length < 9600) {
      statusText("הקטע של הדובר קצר מדי לזיהוי (נדרשת לפחות חצי שנייה של דיבור נקי)", true);
      return;
    }
    let v;
    if (selected.length >= 32000) {
      const starts = [];
      for (let s = 0; s + 32000 <= selected.length; s += 16000) starts.push(s);
      const picked =
        starts.length > 12
          ? Array.from({ length: 12 }, (_, k) => starts[Math.round((k * (starts.length - 1)) / 11)])
          : starts;
      const vectors = [];
      for (const s of picked) vectors.push(await embed(selected.slice(s, s + 32000)));
      v = average(vectors);
    } else v = await embed(selected);
    if (v.length < 64 || v.length > 2048) throw Error("invalid embedding");
    await enroll(v);
    // Re-score the recorded speech against the new profile in 0.5 s chunks.
    const voiced = (i) => ledger[i].kind !== 0 && ledger[i].kind !== 3;
    for (let a = 0; a < ledger.length;) {
      if (!voiced(a)) {
        a++;
        continue;
      }
      let b = a;
      while (b < ledger.length && voiced(b)) b++;
      for (let c = a; c < b;) {
        const end = b - (c + 5) === 1 ? b : Math.min(c + 5, b);
        if (end - c >= 2) {
          try {
            const score = dot(await embed(raw.slice(c * 1600, end * 1600)), profile);
            if (!Number.isFinite(score)) throw Error("invalid score");
            for (let i = c; i < end; i++) {
              const row = ledger[i];
              row.kind = score > threshold ? 1 : 2;
              row.score = score;
              row.speakerId = score > threshold ? 0 : row.speakerId > 0 ? row.speakerId : 1;
            }
          } catch {}
        }
        c = end;
      }
      a = b;
    }
    clean = projectedAudio(raw, (i) => ledger[i]?.kind === 1);
    $("filtered").disabled = !clean.length;
    emit("profileReady", { hasProfile: true });
    emitProfileState();
    emit("complete", { entries: rows(0, ledger.length), latency: null, threshold });
    statusText("טביעת הקול נשמרה מהדובר שבחרת והגלים עודכנו!");
  } catch (e) {
    statusText(String(e.message || e).slice(0, 130), true);
  } finally {
    idle();
  }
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
let playbackClock,
  playbackId = 0;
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
}
function silencePlayer() {
  playbackId++;
  clearInterval(playbackClock);
  nativePlaying = null;
  native.stopNativePlayback?.();
  if (review) emit("position", { index: -1 });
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
  const request = playbackId;
  ctx ??= new AudioContext();
  await ctx.resume();
  if (request !== playbackId) return;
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
    if (review)
      emit("position", {
        source: id,
        index: offset + Math.floor(10 * (ctx.currentTime - started)),
      });
  }, 100);
  if (id === "raw" || id === "filtered") $(id).textContent = "■ עצירה";
}
function exportTimeline() {
  if (!review || run || busy) return;
  const entries = rows(0, ledger.length);
  const name = native.saveTimeline(JSON.stringify({ version: 1, entries }));
  statusText(name ? "נשמר בהורדות · " + name : "שמירת הציר נכשלה", !name);
  emit("exportDone", { ok: Boolean(name), name: name || "" });
}
$("saveGraph").onclick = exportTimeline;
$("clearAudio").onclick = () => {
  if (run || busy) return;
  silencePlayer();
  raw = clean = null;
  native.clearRecording?.();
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
function resetProfile() {
  return changeProfile(async () => {
    silencePlayer();
    await saveData(null);
    raw = clean = null;
    native.clearRecording?.();
    $("history").replaceChildren();
    $("clearAudio").hidden = $("listen").hidden = true;
    clearStats();
    emit("profileReady", { hasProfile: false });
    statusText("הטביעה והדגימות נמחקו");
    emitProfileState();
  });
}
reset.onclick = resetProfile;

async function switchModel(id) {
  if (!ready || !["base", "v2", "large"].includes(id)) return;
  if (run) await finish();
  if (busy) return;
  if (id === activeModelId) {
    emitProfileState();
    return;
  }
  if (!native.selectModel) return;
  busy = true;
  go.disabled = mic.disabled = reset.disabled = true;
  lockLearning(true);
  silencePlayer();
  native.selectModel(id);
}
window.onModelEvent = async (rawJson) => {
  let msg;
  try {
    msg = JSON.parse(rawJson);
  } catch {
    return;
  }
  if (msg.type === "modelStatus") {
    statusText(msg.message || "");
    emit("modelStatus", { modelId: msg.modelId, message: msg.message || "" });
  } else if (msg.type === "modelError") {
    statusText("שגיאת מודל: " + String(msg.message || "").slice(0, 100), true);
    emit("modelError", { modelId: msg.modelId, message: msg.message || "" });
    idle();
  } else if (msg.type === "modelReady") {
    activeModelId = msg.modelId;
    engine = msg.npu ? "NPU + CPU" : "CPU";
    modelsCatalog = msg.models || modelsCatalog;
    $("chip").textContent = engine;
    if (msg.info) diag(msg.info);
    try {
      await restore();
    } catch (e) {
      applyProfile(null);
      diag("Profile: " + e.name);
      statusText("טעינת הטביעה נכשלה. נסה לטעון מחדש.", true);
    }
    emit("modelReady", {
      modelId: activeModelId,
      npu: Boolean(msg.npu),
      models: modelsCatalog,
      info: msg.info || "",
    });
    emitProfileState();
    idle();
    if (!profile) statusText("מוכן ליצירת טביעת קול");
  }
};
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
    clusters: [],
  };
}
// Online speaker clustering: ids first..first+slots-1, centroids are running normalized means.
function assignSpeaker(r, v, first, slots, minCos) {
  let best = null,
    bestCos = -2;
  for (const c of r.clusters) {
    const s = dot(v, c.vec);
    if (s > bestCos) {
      best = c;
      bestCos = s;
    }
  }
  if (best && (bestCos >= minCos || r.clusters.length >= slots)) {
    if (bestCos >= minCos) {
      best.vec = norm(best.vec.map((x, i) => x * best.count + v[i]));
      best.count++;
    }
    return best.id;
  }
  const c = { id: first + r.clusters.length, vec: v, count: 1 };
  r.clusters.push(c);
  return c.id;
}
async function classify(r) {
  const indices = r.pending;
  r.pending = [];
  if (!indices.length) return;
  let score = null,
    kind = 4,
    speakerId = -1;
  if (indices.length >= 2) {
    try {
      const v = await embed(concat(indices.map((i) => r.frames[i])));
      if (profile) {
        score = dot(v, profile);
        if (!Number.isFinite(score)) throw Error("invalid score");
        r.scores.push(score);
        if (score > threshold) {
          kind = 1;
          speakerId = 0;
        } else {
          kind = 2;
          speakerId = assignSpeaker(r, v, 1, 3, 0.48);
        }
      } else speakerId = assignSpeaker(r, v, 0, 4, 0.5);
      if (r.lat === null) {
        r.lat = Math.round(performance.now() - ledger[indices[0]].stamp);
        $("latency").textContent = String(r.lat);
      }
    } catch {
      score = null;
      kind = 4;
      speakerId = -1;
      r.errors++;
    }
  }
  for (const i of indices) {
    ledger[i].kind = kind;
    ledger[i].score = score;
    ledger[i].speakerId = speakerId;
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
    if (r.mode === "enroll" || (r.mode === "test" && learning && anchor)) r.speech.push(a);
  }
  if (r.mode === "enroll") {
    if (voiced) row.kind = 4;
    statusText(
      "זוהו " + (r.voiced / 10).toFixed(1) + " שניות דיבור · נדרשות לפחות 8",
      false,
      false,
    );
    if (voiced) emit("enrollProgress", { voicedSec: r.voiced / 10, targetSec: 8 });
  } else {
    if (voiced) r.pending.push(index);
    if (r.pending.length >= 5 || (!voiced && r.pending.length && index - r.pending.at(-1) >= 2))
      await classify(r);
  }
  if (r.mode === "test") {
    // Re-send pending frames when a decision arrives. Each frame is 100 ms.
    const offset = Math.max(0, index - 10);
    emit("frames", { offset, entries: rows(offset, index + 1) });
  }
}
function projectedAudio(input, keep) {
  const result = new Float32Array(input.length);
  for (let i = 0; i < ledger.length; i++) {
    if (!keep(i)) continue;
    const offset = i * 1600;
    result.set(input.subarray(offset, offset + 1600), offset);
    for (let j = 0; j < 64; j++) {
      if (!keep(i - 1)) result[offset + j] *= j / 64;
      if (!keep(i + 1)) result[offset + 1599 - j] *= j / 64;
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
      const a = concat(r.speech);
      let mean = null;
      for (let i = 0; i + 32000 <= a.length; i += 16000) {
        const v = await embed(a.slice(i, i + 32000));
        mean ??= new Float32Array(v.length);
        for (let k = 0; k < mean.length; k++) mean[k] += v[k];
      }
      if (!mean || mean.length < 64 || mean.length > 2048) throw Error("invalid embedding");
      await enroll(norm(mean));
      emit("profileReady", { hasProfile: Boolean(profile) });
      emitProfileState();
      statusText("טביעת הקול מוכנה. אפשר להתחיל לבדוק.");
      raw = null;
    } else if (r.mode === "test") {
      await classify(r);
      clean = projectedAudio(raw, (i) => ledger[i]?.kind === 1);
      review = true;
      $("saveGraph").hidden = false;
      native.finalizeRecording?.(r.frames.length);
      emit("complete", { entries: rows(0, ledger.length), latency: r.lat, threshold });
      // Desert Ant "Who" (10 ms multi-speaker + overlap diarization) runs right after capture.
      if (autoWho && r.voiced >= 5 && native.runChain) {
        try {
          native.runChain("chain:0100:podcasts:100:0:balanced");
        } catch {}
      }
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
          : !profile && r.voiced
            ? "ההקלטה הסתיימה. סמנו את הדובר שלכם עם ״זה אני״"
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
    if (r.mode === "test") emit("clear");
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
  ledger.push({ kind: 3, peaks, stamp, speakerId: -1 });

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
  native.clearRecording?.();
  clearStats();
  let r;
  try {
    r = newRun(mode);
    openNative(r);
    run = r;
    if (mode === "test") emit("start", { threshold });
    if (mode === "enroll") emit("enrollProgress", { voicedSec: 0, targetSec: 8 });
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
window.addEventListener("pagehide", () => {
  silencePlayer();
  if (run) {
    run.caseId = -1;
    void finish();
  }
});
boot();
