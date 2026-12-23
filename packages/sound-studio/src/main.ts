import { App, type Voice } from "./app.ts";
import { openMic, type Mic } from "./audio.ts";
import { CanvasView, DEVICE_NAMES, speakerColor } from "./canvas.ts";
import { $, button, clock, fill, h, icon, iconButton, megabytes, toast } from "./dom.ts";
import { rms } from "./dsp.ts";
import { placesOf } from "./engine.ts";
import { MODELS } from "./models.ts";
import { Panel, report } from "./panel.ts";
import { COLUMN, PRESETS, ROW } from "./presets.ts";
import {
  clean,
  defaults,
  DEFS,
  devicesOf,
  GROUPS,
  missingHere,
  modelsOf,
  NODES,
  type Field,
  type Graph,
  type NodeDef,
  type Wire,
  type VoiceKind,
} from "./registry.ts";
import { SR, type Device, type Kind } from "./types.ts";

const app = await App.open();
const narrow = matchMedia("(max-width: 759px)"),
  wide = matchMedia("(min-width: 1100px)");

let closing: (() => void | Promise<void>) | undefined;
let back: Element | null = null;
/** The open sheet is the results, which stay open while a recording starts or stops. */
let reading = false;
function close(): void | Promise<void> {
  if ($("sheet").hidden) return;
  $("sheet").hidden = true;
  $("scrim").hidden = true;
  reading = false;
  const f = closing;
  closing = undefined;
  const done = f?.();
  if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
  return done;
}
function sheet(
  title: string,
  body: (Node | undefined)[],
  tall = false,
  onClose?: () => void | Promise<void>,
) {
  void close();
  back = document.activeElement;
  closing = onClose;
  const el = $("sheet"),
    x = iconButton("סגירה", "close", close);
  el.classList.toggle("tall", tall);
  el.setAttribute("aria-label", title);
  fill(el, h("header", {}, h("h2", {}, title), x), h("div", { class: "body" }, body));
  el.hidden = false;
  $("scrim").hidden = false;
  x.focus({ preventScroll: true });
}
$("scrim").addEventListener("click", close);

type Near = {
  from?: { id: string; port: string; kind: Kind };
  to?: { id: string; port: string; kind: Kind };
  wire?: Wire;
  at?: { x: number; y: number };
};
const kindOf = (w: Wire): Kind =>
  DEFS.get(app.node(w.from)!.type)!.outputs.find((p) => p.id === w.out)!.kind;
const suits = (def: NodeDef, near: Near) => {
  const from = near.wire ? kindOf(near.wire) : near.from?.kind,
    to = near.wire ? kindOf(near.wire) : near.to?.kind;
  return (
    (!from || def.inputs.some((p) => p.kind === from)) &&
    (!to || def.outputs.some((p) => p.kind === to))
  );
};
const sizeOf = (def: NodeDef) =>
  (def.models?.(defaults(def)) ?? []).reduce((a, m) => a + MODELS[m]!.cpu.bytes, 0);

function shelf(near: Near, chosen: () => void) {
  const list = h("div"),
    search = h("input", { type: "search", placeholder: "חיפוש", "aria-label": "חיפוש צומת" }),
    draw = () => {
      const q = search.value.trim();
      fill(
        list,
        GROUPS.map(([group, label]) => {
          const found = NODES.filter(
            (d) =>
              d.group === group &&
              !missingHere(d, app.here) &&
              suits(d, near) &&
              (!q || `${d.title} ${d.hint}`.includes(q)),
          );
          return found.length
            ? [
                h("h3", {}, label),
                found.map((d) =>
                  h(
                    "button",
                    {
                      type: "button",
                      class: "item",
                      onclick: () => {
                        const spot =
                          near.at && !near.wire
                            ? { x: near.at.x - 104, y: near.from ? near.at.y : near.at.y - 110 }
                            : canvas.spot({
                                ...(near.from ? { from: near.from.id } : {}),
                                ...(near.to ? { to: near.to.id } : {}),
                                ...(near.wire ? { wire: near.wire } : {}),
                              });
                        const free = Object.keys(near).length ? near : followSelected(d);
                        const made = app.add(d, spot, free);
                        chosen();
                        if (near.wire) {
                          app.tidy(canvas.height, false);
                          canvas.fit();
                        } else canvas.reveal(made.id);
                      },
                    },
                    icon(d.icon),
                    h(
                      "span",
                      { class: "grow" },
                      h("strong", {}, d.title),
                      h(
                        "small",
                        {},
                        d.hint,
                        sizeOf(d) > 5e6
                          ? [" ", h("bdi", {}, `הורדה של ${megabytes(sizeOf(d))}.`)]
                          : undefined,
                      ),
                    ),
                  ),
                ),
              ]
            : undefined;
        }),
      );
      if (!list.childElementCount) fill(list, h("p", { class: "empty" }, "אין צומת כזה"));
    };
  search.addEventListener("input", draw);
  draw();
  return [search, list];
}
/** With a node selected, a new one continues it whenever the kinds match. */
function followSelected(def: NodeDef): Near {
  const n = app.node(app.selected),
    out = n && DEFS.get(n.type)!.outputs.find((p) => def.inputs.some((i) => i.kind === p.kind));
  return n && out ? { from: { id: n.id, port: out.id, kind: out.kind } } : {};
}
const pick = (near: Near) =>
  sheet(
    near.wire
      ? "מה להוסיף באמצע?"
      : near.from
        ? "מה יקרה עם זה?"
        : near.to
          ? "מאיפה זה יגיע?"
          : "הוספת צומת",
    shelf(near, close),
    true,
  );

function fieldView(id: string, f: Field): HTMLElement {
  const n = app.node(id)!,
    value = n.params[f.id] ?? f.value,
    set = (v: string | number | boolean) => app.setParam(id, f.id, v),
    note = f.hint ? h("small", {}, f.hint) : undefined;
  if (n.type === "clip")
    return h(
      "div",
      { class: "field" },
      h("label", { for: `f-${f.id}` }, "מה לנגן"),
      select(
        `f-${f.id}`,
        [["demo", "דוגמה בעברית"], ...app.takes.map((t) => [t.id, t.name] as const)],
        String(value),
        set,
      ),
      button("להביא קובץ", "upload", () => importFile((take) => set(take)), { class: "b" }),
    );
  if (f.type === "toggle") {
    const b = h(
      "button",
      {
        type: "button",
        class: "toggle",
        role: "switch",
        "aria-checked": String(value),
        onclick: () => {
          const next = b.getAttribute("aria-checked") !== "true";
          b.setAttribute("aria-checked", String(next));
          set(next);
        },
      },
      h("span", {}, f.label),
    );
    return b;
  }
  if (f.type === "range") {
    const shown = h("span", { class: "num dim" }),
      show = (v: string) => (shown.textContent = `${v}${f.unit ? ` ${f.unit}` : ""}`),
      input = h("input", {
        type: "range",
        id: `f-${f.id}`,
        min: f.min,
        max: f.max,
        step: f.step,
        oninput: () => show(input.value),
        onchange: () => set(Number(input.value)),
      });
    input.value = String(value);
    show(String(value));
    return h(
      "div",
      { class: "field" },
      h("label", { for: `f-${f.id}` }, h("span", {}, f.label), shown),
      input,
      note,
    );
  }
  if (f.type === "select" || f.type === "voice") {
    const kind = DEFS.get(app.node(id)!.type)!.voice ?? "person",
      options =
        f.type === "voice" ? app.voicesOf(kind).map((v) => [v.id, v.name] as const) : f.options;
    return h(
      "div",
      { class: "field" },
      h("label", { for: `f-${f.id}` }, f.label),
      f.type === "voice" && !options.length
        ? button(
            kind === "word" ? "להקליט את המילה" : "לשמור קול ראשון",
            "person",
            () => voices(),
            { class: "b" },
          )
        : select(`f-${f.id}`, options, String(value || options[0]?.[0]), set),
      note,
    );
  }
  const input = h("input", {
    type: "text",
    id: `f-${f.id}`,
    placeholder: f.placeholder,
    value,
    onchange: () => set(input.value),
  });
  return h("div", { class: "field" }, h("label", { for: `f-${f.id}` }, f.label), input, note);
}
function select(
  id: string,
  options: readonly (readonly [string, string])[],
  value: string,
  set: (v: string) => void,
) {
  const el = h(
    "select",
    { id, onchange: () => set(el.value) },
    options.map(([v, label]) => h("option", { value: v, selected: v === value }, label)),
  );
  return el;
}
function deviceView(id: string) {
  const n = app.node(id)!,
    can = devicesOf(n, app.here),
    { tool } = DEFS.get(n.type)!;
  if ((!modelsOf(n).length && !tool) || !can.length) return undefined;
  const names = ["cpu", "gpu", "npu"] as const,
    places = placesOf(n, app.here.native),
    why = names
      .filter((d) => !can.includes(d))
      .map((d) =>
        app.here.native.has(d) || (d === "gpu" && app.here.gpu)
          ? `המודל הזה לא רץ על ${DEVICE_NAMES[d]}.`
          : d === "npu"
            ? "NPU עובד רק מתוך T3Code+\u200e בטלפון."
            : "אין GPU זמין לעמוד הזה.",
      );
  return h(
    "div",
    { class: "field" },
    h("span", { class: "label" }, "על מה לרוץ"),
    h(
      "div",
      { class: "seg" },
      names.map((d) =>
        h(
          "button",
          {
            type: "button",
            "aria-pressed": String(n.device === d),
            disabled: !can.includes(d),
            onclick: () => {
              app.setDevice(id, d as Device);
              inspect();
            },
          },
          DEVICE_NAMES[d],
        ),
      ),
    ),
    why.length ? h("small", {}, [...new Set(why)].join(" ")) : undefined,
    places.length > 1
      ? h(
          "small",
          {},
          `הצומת משלב כמה מודלים. חלק מהם רצים על ${DEVICE_NAMES[places.find((d) => d !== n.device)!]}.`,
        )
      : undefined,
    app.state(id)?.place ? h("small", {}, app.state(id)!.place) : undefined,
  );
}
function inspectBody(id: string): (Node | undefined)[] {
  const n = app.node(id)!,
    def = DEFS.get(n.type)!,
    s = app.state(id);
  return [
    h("p", { class: "dim small" }, def.hint),
    s?.status === "failed"
      ? h(
          "p",
          { style: "color:var(--destructive);margin-top:8px" },
          s.message,
          s.detail ? h("small", { class: "dim detail", dir: "ltr" }, s.detail) : undefined,
        )
      : undefined,
    ...def.fields.map((f) => fieldView(id, f)),
    deviceView(id),
    h(
      "div",
      { class: "actions" },
      s?.status === "failed" && app.engine.phase === "live"
        ? button("לנסות שוב", "retry", () => app.engine.retry(id), { class: "b" })
        : undefined,
      def.role === "source"
        ? undefined
        : button(
            "שכפול הענף",
            "branch",
            () => {
              close();
              app.duplicate(id);
              canvas.fit();
            },
            { class: "b" },
          ),
      button(
        "מחיקה",
        "trash",
        () => {
          close();
          app.remove(id);
          toast("הצומת נמחק", { label: "ביטול", run: () => app.undo() });
        },
        { class: "b bad" },
      ),
    ),
  ];
}
function inspect() {
  const id = app.selected,
    box = $("inspect");
  if (!id || !app.node(id) || narrow.matches) {
    if (!box.childElementCount) return;
    fill(box);
    // The results may have been covered, and a covered timeline has no size to draw at.
    panel.redraw();
    return;
  }
  const def = DEFS.get(app.node(id)!.type)!;
  fill(
    box,
    h(
      "div",
      { class: "row" },
      icon(def.icon),
      h("h2", { class: "grow" }, def.title),
      iconButton("סגירה", "close", () => {
        app.selected = undefined;
        canvas.select();
        inspect();
      }),
    ),
    inspectBody(id),
  );
}
function openInspect(id: string) {
  if (!narrow.matches) return;
  sheet(DEFS.get(app.node(id)!.type)!.title, inspectBody(id), false, () => {
    app.selected = undefined;
    canvas.select();
  });
}

const canvas = new CanvasView(app, { pick, inspect: openInspect });
const panel = new Panel(app, {
  speaker,
  keepVoice: (x) => nameVoice(x),
  importFile: () => importFile(() => undefined),
  record: () => void start(),
  variants: () => void variants(),
});

function load(graph: Graph) {
  app.replace(graph);
  close();
  app.tidy(canvas.height);
  canvas.fit();
}
function boards() {
  const name = h("input", { type: "text", placeholder: "שם", "aria-label": "שם הקנבס" });
  sheet(
    "קנבסים",
    [
      ...PRESETS.map((p) =>
        h(
          "button",
          { type: "button", class: "item", onclick: () => load(app.preset(p)) },
          h("span", {}, h("strong", {}, p.title), h("small", {}, p.note)),
        ),
      ),
      h("h3", {}, "השמורים שלי"),
      ...app.canvases.map((c) =>
        h(
          "div",
          { class: "row" },
          h(
            "button",
            {
              type: "button",
              class: "item grow",
              onclick: () => load(clean(structuredClone(c.graph))),
            },
            h("span", {}, h("strong", {}, c.name), h("small", {}, `${c.graph.nodes.length} צמתים`)),
          ),
          iconButton("מחיקה", "trash", () => void app.dropCanvas(c.id).then(boards)),
        ),
      ),
      h(
        "div",
        { class: "row", style: "margin-top:8px" },
        name,
        button(
          "לשמור את הנוכחי",
          undefined,
          () => {
            const n = name.value.trim() || `קנבס ${app.canvases.length + 1}`;
            void app.saveCanvas(n).then(() => {
              close();
              toast(`"${n}" נשמר`);
            });
          },
          { class: "b" },
        ),
      ),
    ],
    true,
  );
}
/** One branch per way of cleaning, all feeding the same transcription, over the chosen recording. */
async function variants() {
  const id = (i: number) => `v${Date.now().toString(36)}${i}`,
    ways: string[][] = [
      [],
      ...NODES.filter(
        (d) =>
          d.group === "clean" &&
          (d.models || d.tool) &&
          !missingHere(d, app.here) &&
          (app.here.gpu || app.here.native.size > 0 || (d.cost ?? 0) <= 1),
      ).map((d) => [d.type]),
      ["highpass", "gain"],
      ...(app.voicesOf("person").length ? [["isolate"]] : []),
    ],
    g: Graph = {
      nodes: [{ ...app.make("mic", ((ways.length - 1) * COLUMN) / 2, 0), id: id(0) }],
      wires: [],
    };
  let n = 1;
  ways.forEach((way, column) => {
    let from = id(0);
    [...way, "zipformer"].forEach((type, row) => {
      const node = { ...app.make(type, column * COLUMN, (row + 1) * ROW), id: id(n++) };
      g.nodes.push(node);
      g.wires.push({ from, out: "out", to: node.id, in: "in" });
      from = node.id;
    });
  });
  app.replace(g);
  app.tidy(canvas.height);
  canvas.fit();
  await app.process().catch(report);
}

function speaker(n: number) {
  const input = h("input", { type: "text", value: app.speakerName(n), "aria-label": "שם הדובר" }),
    lane = [...(app.results?.lanes.values() ?? [])].find((l) => l.kind === "speakers"),
    parts =
      lane?.kind === "speakers"
        ? [...lane.items.values()].filter(
            (s) =>
              s.speaker === n &&
              s.t1 - s.t0 > 0.6 &&
              ![...lane.items.values()].some((o) => o.speaker !== n && o.t0 < s.t1 && o.t1 > s.t0),
          )
        : [],
    seconds = parts.reduce((a, s) => a + s.t1 - s.t0, 0);
  const sound = async () => {
    const source = app.results!.graph.nodes.find((v) => DEFS.get(v.type)!.role === "source")!,
      track = (await app.output(`${source.id}.out`))!,
      out: Float32Array[] = [];
    let got = 0;
    for (const s of parts) {
      if (got > 40 * SR) break;
      const x = await track.read(Math.round(s.t0 * SR), Math.round(s.t1 * SR));
      out.push(x);
      got += x.length;
    }
    const all = new Float32Array(got);
    let at = 0;
    for (const x of out) {
      all.set(x, at);
      at += x.length;
    }
    return all;
  };
  sheet("דובר", [
    h(
      "div",
      { class: "row" },
      h("span", { class: "who", style: `--c:${speakerColor(n)}` }),
      input,
      button(
        "שמירה",
        undefined,
        () => {
          void app.nameSpeaker(n, input.value.trim());
          close();
        },
        { class: "b" },
      ),
    ),
    h(
      "p",
      { class: "dim small", style: "margin-top:12px" },
      `${clock(seconds)} של דיבור נקי, בלי קולות חופפים.`,
    ),
    h(
      "div",
      { class: "actions" },
      button(
        "לשמור כקול",
        "person",
        () => void sound().then((x) => nameVoice(x, input.value.trim())),
        {
          class: "b",
          disabled: seconds < 3 || app.engine.running,
        },
      ),
    ),
  ]);
}
function nameVoice(x: Float32Array, name = "", kind: VoiceKind = "person") {
  const input = h("input", {
      type: "text",
      value: name || (kind === "word" || app.voicesOf("person").length ? "" : "אני"),
      placeholder: kind === "word" ? "מה המילה?" : "של מי הקול?",
      "aria-label": kind === "word" ? "מה המילה" : "של מי הקול",
    }),
    track = app.store.track(`try-${Date.now()}`);
  track.append(x);
  sheet(
    kind === "word" ? "שמירת מילה" : "שמירת קול",
    [
      h("p", { class: "dim" }, `${clock(x.length / SR)} של שמע. ההקלטה נשמרת רק כאן, במכשיר.`),
      h("div", { class: "field" }, input),
      h(
        "div",
        { class: "actions" },
        button("האזנה", "play", () => void app.player.play(track), { class: "b" }),
        button(
          "שמירה",
          "check",
          () => {
            void app
              .addVoice(input.value.trim() || `קול ${app.voices.length + 1}`, x, kind)
              .then((v) => {
                close();
                toast(kind === "word" ? `המילה "${v.name}" נשמרה` : `הקול של ${v.name} נשמר`);
              });
          },
          { class: "b main" },
        ),
      ),
    ],
    false,
    () => app.player.stop(),
  );
}
function voices() {
  let mic: Mic | undefined,
    parts: Float32Array[] = [],
    heard = 0,
    loud = 0,
    kind: VoiceKind = "person";
  const bar = h("i"),
    text = h("p", { class: "dim", role: "status" }),
    meter = h("div", { class: "meter", style: "margin:14px 0", hidden: true }, bar),
    actions = h("div", { class: "actions" }),
    stop = async () => {
      const open = mic;
      mic = undefined;
      await open?.stop();
    },
    finish = async () => {
      await stop();
      const x = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
      let at = 0;
      for (const p of parts) {
        x.set(p, at);
        at += p.length;
      }
      nameVoice(x, "", kind);
    },
    begin = async (wanted: VoiceKind) => {
      kind = wanted;
      parts = [];
      heard = 0;
      const need = kind === "word" ? 1.2 : 3,
        end = button("עצירה", "stop", () => void finish(), {
          class: "b main",
          disabled: true,
        }) as HTMLButtonElement;
      try {
        mic = await openMic(
          { echo: false, noise: false, gain: false },
          {
            hear(x) {
              parts.push(x);
              const v = rms(x);
              loud = Math.max(v, loud * 0.98);
              if (v > 0.004 && v > loud * 0.15) heard += x.length / SR;
              bar.style.transform = `scaleX(${Math.min(1, Math.sqrt(v) * 2).toFixed(2)})`;
              text.textContent =
                kind === "word"
                  ? "אומרים רק את המילה, 4 או 5 פעמים, עם הפסקה קצרה בין פעם לפעם."
                  : heard < 6
                    ? `קוראים בקול רגיל. עוד כ־${Math.ceil(6 - heard)} שניות של דיבור.`
                    : `יש ${Math.floor(heard)} שניות של דיבור. אפשר לעצור.`;
              end.disabled = heard < need;
            },
            lost: report,
            silenced: (on) => on && report("אפליקציה אחרת תפסה את המיקרופון."),
          },
        );
        meter.hidden = false;
        fill(actions, end);
      } catch (e) {
        report(e);
      }
    },
    row = (v: Voice) =>
      h(
        "div",
        { class: "row", style: "border-bottom:1px solid var(--border)" },
        h(
          "div",
          { class: "item grow", style: "border:0" },
          h(
            "span",
            {},
            h("strong", {}, v.name),
            h("small", { class: "num" }, `${v.word ? "מילה · " : ""}${clock(v.x.length / SR)}`),
          ),
        ),
        iconButton("האזנה", "play", () => {
          const t = app.store.track(`voice-${v.id}`);
          t.append(v.x);
          void app.player.play(t);
        }),
        iconButton("מחיקה", "trash", () => void app.dropVoice(v.id).then(voices)),
      );
  text.textContent =
    "קול: 10 שניות של דיבור במקום שקט. מילה: אומרים אותה כמה פעמים, והטלפון לומד לזהות אותה.";
  fill(
    actions,
    button("הקלטת קול", "record", () => void begin("person"), { class: "b main" }),
    button("הקלטת מילה", "quote", () => void begin("word"), { class: "b" }),
  );
  sheet(
    "קולות ומילים",
    [
      h("p", { class: "dim small" }, "מה שהאולפן מזהה או משאיר. נשמר רק במכשיר הזה."),
      ...app.voices.map(row),
      h("h3", {}, "הקלטה חדשה"),
      text,
      meter,
      actions,
    ],
    false,
    () => {
      app.player.stop();
      return stop();
    },
  );
}

let picked: ((id: string) => void) | undefined;
function importFile(then: (id: string) => void) {
  picked = then;
  ($("picker") as HTMLInputElement).click();
}
$("picker").addEventListener("change", () => {
  const input = $("picker") as HTMLInputElement,
    file = input.files?.[0];
  input.value = "";
  if (!file) return;
  toast("קורא את הקובץ");
  app.import(file).then(
    (id) => {
      picked?.(id);
      void app.show(id);
      toast("הקובץ נוסף להקלטות");
    },
    () => toast("לא הצלחתי לקרוא את הקובץ הזה"),
  );
});

async function start() {
  const why = app.blocked();
  if (why) {
    toast(why);
    return;
  }
  try {
    if (app.hasMic) await app.record();
    else await app.process();
  } catch (e) {
    report(e);
  }
}
const go = h("button", { type: "button", id: "go" }),
  time = h("div", { class: "time num", "aria-live": "off" }),
  state = h("div", { class: "state" }),
  second = h("button", { type: "button", class: "b second" });
fill($("bar"), go, h("div", { class: "facts" }, time, state), second);
let tapped = -Infinity;
go.addEventListener("click", () => {
  // The button changes its meaning with every tap, so the second half of a double tap is ignored.
  if (performance.now() - tapped < 700 || app.engine.phase === "starting") return;
  tapped = performance.now();
  // A voice being recorded in an open sheet has to let go of the microphone first.
  const free = reading ? undefined : close();
  if (app.engine.phase === "live") void app.engine.stop();
  else if (app.engine.running) void app.engine.cancel();
  else void Promise.resolve(free).then(start);
});
second.addEventListener("click", () => {
  if (!reading) void close();
  if (app.player.playing) app.player.stop();
  else void app.process().catch(report);
});
let look = "";
function bar() {
  const e = app.engine,
    { phase } = e,
    label =
      phase === "live"
        ? "עצירה"
        : phase === "idle" || phase === "starting"
          ? app.hasMic
            ? "הקלטה"
            : "הרצה"
          : "ביטול";
  if (look !== label) {
    look = label;
    fill(
      go,
      icon(
        phase === "live" ? "stop" : phase === "idle" ? (app.hasMic ? "record" : "play") : "close",
      ),
      h("span", {}, label),
    );
    go.classList.toggle("stop", phase === "live");
  }
  const load = [...e.loads.entries()][0];
  let text = "",
    tone = "";
  if (phase === "starting") text = "פותח את המיקרופון";
  else if (phase === "live") {
    time.textContent = clock(e.head / SR);
    if (e.problem) [text, tone] = [e.problem, "warn"];
    else if (load)
      text = `מוריד ${load[0]}: ${megabytes(load[1].got)} מתוך ${megabytes(load[1].total)}. ההקלטה כבר נשמרת.`;
    else if (e.lag > 6)
      [text, tone] = [
        `העיבוד מפגר ${clock(e.lag)}. ההקלטה לא נפגעת, והוא ישלים אחרי העצירה.`,
        "warn",
      ];
    else if (!app.store.lasting) text = "מקליט עד שעוצרים. נשמר רק עד שסוגרים את העמוד.";
    else text = "מקליט ונשמר, עד שעוצרים";
  } else if (phase === "idle") {
    const total = (app.take?.samples ?? 0) / SR;
    time.textContent = app.take
      ? app.player.playing || app.at
        ? `${clock(app.now)} / ${clock(total)}`
        : clock(total)
      : "0:00";
    const failed = [...e.states.values()].find((s) => s.status === "failed");
    if (failed && app.take?.id === e.recording?.id)
      [text, tone] = [`${failed.def.title}: ${failed.message}`, "bad"];
    else if (e.problem) [text, tone] = [e.problem, "warn"];
    else text = app.take ? app.take.name : app.hasMic ? "בלי הגבלת זמן" : "מוכן";
  } else {
    const end = Math.max(1, app.take?.samples ?? e.head),
      done = Math.max(0, Math.min(1, (e.head - e.lag * SR) / end));
    time.textContent = `${Math.round((load ? load[1].got / load[1].total : done) * 100)}%`;
    text = load
      ? `מוריד ${load[0]}: ${megabytes(load[1].got)} מתוך ${megabytes(load[1].total)}`
      : phase === "finishing" && e.lag > 1
        ? `ההקלטה נשמרה. משלים עיבוד של ${clock(e.lag)}`
        : "מעבד";
  }
  state.textContent = text;
  state.className = `state ${tone}`;
  const extra = app.player.playing
    ? "עצירת ההאזנה"
    : phase === "idle" && app.hasMic
      ? `להריץ על ${app.take ? "ההקלטה" : "הדוגמה"}`
      : "";
  second.hidden = !extra;
  if (second.textContent !== extra) second.textContent = extra;
}
const peekText = h("span", { class: "words" });
fill($("peek"), peekText, icon("up"));
$("peek").setAttribute("aria-label", "פתיחת התוצאות");
$("peek").addEventListener("click", () => {
  const tabs = h("div", { id: "tabs", role: "tablist" }),
    pane = h("div", { id: "pane" });
  // The column's own copies step aside while the sheet shows the panel.
  $("results").replaceChildren();
  sheet("תוצאות", [], true, () => {
    const t = h("div", { id: "tabs", role: "tablist" }),
      p = h("div", { id: "pane" });
    $("results").replaceChildren(t, p);
    panel.mount(t, p);
  });
  const body = $("sheet").querySelector<HTMLElement>(".body")!;
  body.replaceWith(h("div", { class: "hold" }, tabs, pane));
  reading = true;
  panel.mount(tabs, pane);
});

const undo = iconButton("ביטול הפעולה", "undo", () => app.undo()),
  redo = iconButton("חזרה על הפעולה", "redo", () => app.redo());
fill(
  $("top"),
  h("h1", {}, "אולפן קול"),
  undo,
  redo,
  button("קולות", "person", voices, { class: "b quiet" }),
  button("קנבסים", "boards", boards, { class: "b quiet" }),
);
fill(
  $("tools"),
  iconButton("סידור", "tidy", () => {
    app.tidy(canvas.height);
    canvas.fit();
  }),
  iconButton("התאמה למסך", "fit", () => canvas.fit()),
  iconButton("הוספת צומת", "plus", () => pick({}), { class: "ib add" }),
);
const drawShelf = () =>
  wide.matches &&
  fill(
    $("shelf"),
    h("h2", { style: "margin-bottom:8px" }, "הוספת צומת"),
    shelf({}, () => undefined),
  );
function tick() {
  canvas.tick();
  panel.tick();
  bar();
  const live = app.engine.phase === "live",
    words = panel.peek(live ? 170 : 0);
  $("peek").classList.toggle("live", live);
  peekText.textContent = words || (live ? "המילים יופיעו כאן" : "תמלול, הקלטות וניסוי");
  peekText.classList.toggle("dim", !words);
}
app.onChange((part) => {
  if (part === "graph" || part === "takes" || part === "voices") {
    canvas.render();
    (undo as HTMLButtonElement).disabled = !app.canUndo;
    (redo as HTMLButtonElement).disabled = !app.canRedo;
  }
  if (part === "select" || part === "graph" || part === "voices" || part === "takes") {
    canvas.select();
    // Rebuilding a field that is being typed in would close the keyboard.
    if (!$("inspect").contains(document.activeElement) || part === "select") inspect();
  }
  if (part === "panel" || part === "takes") panel.render();
  tick();
});
setInterval(() => {
  if (!document.hidden && (app.engine.running || app.player.playing)) tick();
}, 125);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    app.engine.visible();
    tick();
  }
});
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    close();
    return;
  }
  if ((e.target as Element).closest("input, textarea, select")) return;
  if ((e.ctrlKey || e.metaKey) && e.code === "KeyZ") {
    e.preventDefault();
    if (e.shiftKey) app.redo();
    else app.undo();
  } else if ((e.key === "Delete" || e.key === "Backspace") && $("sheet").hidden) {
    if (app.wire) app.disconnect(app.wire);
    else if (app.selected) app.remove(app.selected);
  }
});
for (const m of [narrow, wide])
  m.addEventListener("change", () => {
    close();
    drawShelf();
    inspect();
    canvas.fit();
  });
drawShelf();
canvas.render();
(undo as HTMLButtonElement).disabled = true;
(redo as HTMLButtonElement).disabled = true;
if (app.fresh) app.tidy(canvas.height, false);
void app.recover().catch(report);
if (app.cutOff)
  toast("הטלפון לא ענה, וההקלטה תיעצר אם העמוד ייסגר. סוגרים ופותחים את האולפן כדי לנסות שוב.");
panel.render();
tick();
requestAnimationFrame(() => canvas.fit());
Object.assign(globalThis, { studio: app });
