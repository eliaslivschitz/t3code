import { STUDIO_THEME_EVENT } from "@t3tools/client-runtime/studio/themeContract";
import type {
  SpeechStepActivity,
  SpeechStepReading as Reading,
} from "@t3tools/contracts/speechSteps";
import { wireKey, type Graph, type Wire } from "../board.ts";
import { h } from "../dom.ts";

const seconds = (ms: number) => (ms / 1000).toFixed(1) + " שנ׳";
const tone = (r: Reading) => {
  switch (r.state) {
    case "blocked":
    case "no":
      return "blocked";
    case "quiet":
    case "empty":
      return "quiet";
    default:
      return "passed";
  }
};

/** The activity stream describes the trial snapshot, even if the board is edited meanwhile. */
export class TrialFlow {
  private readonly graph: Graph;
  private readonly history = new Map<string, Reading[]>();
  private readonly seen = new Map<string, number>();
  private readonly main: string[] = [];
  private readonly nodes;
  private readonly incoming = new Map<string, Wire[]>();
  private readonly outgoing = new Map<string, Wire[]>();
  private readonly route = new Map<string, Wire>();
  private readonly failures = new Set<string>();
  private readonly sounded = new Map<string, number>();
  private finished = false;
  private refresh: (() => void) | undefined;
  private next = 0;
  private readonly both = new Map<string, number>();

  constructor(graph: Graph) {
    this.graph = graph;
    this.nodes = new Map(graph.nodes.map((n) => [n.id, n]));
    for (const w of graph.wires) {
      this.incoming.set(w.to, [...(this.incoming.get(w.to) ?? []), w]);
      this.outgoing.set(w.from, [...(this.outgoing.get(w.from) ?? []), w]);
    }
    let id = graph.nodes.find((n) => n.type === "draft")?.id ?? "draft";
    while (!this.main.includes(id)) {
      this.main.push(id);
      const wire = this.incoming.get(id)?.find((w) => w.in === "in");
      if (!wire) break;
      this.route.set(wire.from, wire);
      id = wire.from;
    }
  }

  receive(activity: readonly SpeechStepActivity[]) {
    const now = performance.now();
    for (const wire of activity) {
      const key = wireKey(wire);
      this.seen.set(key, now);
      if (wire.failed) this.failures.add(wire.from);
      const list = this.history.get(key) ?? [];
      for (const r of wire.readings ?? []) {
        if (r.state === "sound" || r.state === "open") this.sounded.set(key, r.end);
        if (r.inputs)
          this.both.set(
            wire.from,
            (this.both.get(wire.from) ?? 0) | (1 << Number.parseInt(r.inputs, 2)),
          );
        list.push(r);
      }
      if (list.length > 2500) list.splice(0, list.length - 2500);
      this.history.set(key, list);
    }
    if (now >= this.next && this.refresh) {
      this.refresh();
      this.next = now + 200;
    }
  }

  finish(failed: readonly string[]) {
    this.finished = true;
    this.refresh?.();
    this.refresh = undefined;
    for (const id of failed) this.failures.add(id);
  }

  private last(w?: Wire) {
    if (!w) return;
    const key = wireKey(w);
    if (!this.finished && performance.now() - (this.seen.get(key) ?? 0) > 1100) return;
    return this.history.get(key)?.at(-1);
  }
  private input(id: string) {
    const wires = this.incoming.get(id);
    return (
      wires?.find((w) => w.in === "in" && this.last(w)) ??
      wires?.find((w) => this.last(w)) ??
      wires?.[0]
    );
  }
  private output(id: string) {
    const wires = this.outgoing.get(id);
    if (!wires) return this.input(id);
    return (
      wires.find((w) => w.out === "out" && this.last(w)) ??
      wires.find((w) => this.last(w)) ??
      wires[0]
    );
  }
  tone(part: string | Wire) {
    if (this.failures.has(typeof part === "string" ? part : part.from)) return "failed";
    const w = typeof part === "string" ? this.output(part) : part;
    if (!w) return;
    const r = this.last(w);
    if (r) return tone(r);
    if (typeof part === "string" && this.last(this.input(part))) return "waiting";
    return this.history.has(wireKey(w)) || this.finished ? "quiet" : undefined;
  }

  private describe(id: string, r: Reading) {
    const node = this.nodes.get(id);
    const threshold =
      node?.type === "voiceprint"
        ? (node.params.threshold ?? 0.45)
        : node?.type === "vad"
          ? (node.params.level ?? 0.5)
          : undefined;
    switch (r.state) {
      case "yes":
      case "no": {
        const verdict = r.state === "yes" ? "כן" : "לא";
        if (r.veto === "quiet") return "חלש מדי · הקול לא נבדק";
        if (
          typeof r.veto === "number" &&
          node?.params.continuous === true &&
          node.params.verify !== true
        )
          return "לא · אין התאמה ברצף · חצי שנייה " + r.veto.toFixed(2);
        if (typeof r.veto === "number")
          return (
            "לא · חצי שנייה " + r.veto.toFixed(2) + " · סף " + (Number(threshold) * 0.8).toFixed(2)
          );
        if (r.inputs)
          return (
            "א " +
            (r.inputs[0] === "1" ? "כן" : "לא") +
            " · ב " +
            (r.inputs[1] === "1" ? "כן" : "לא") +
            " ← " +
            verdict
          );
        return threshold === undefined
          ? verdict
          : verdict + " · " + r.value?.toFixed(2) + " · סף " + String(threshold);
      }
      case "blocked":
        return "סגור · נשלח שקט";
      case "quiet":
        return node?.type === "gate-audio" ? "פתוח · שקט" : "שקט";
      case "open":
        return "פתוח · שמע עובר";
      case "sound":
        return "יש צליל · ⁦" + r.value + " dBFS⁩";
      case "partial":
        return "טקסט זמני";
      case "final":
        return "טקסט סופי";
      case "empty":
        return "אין טקסט";
      case "event":
        return "התקבל אירוע";
    }
  }

  get failed() {
    return [...this.failures];
  }
  meter(id: string) {
    if (this.failures.has(id)) return "השלב נכשל";
    const output = this.output(id);
    const r = this.last(output);
    if (r) return this.describe(id, r);
    const input = this.input(id);
    const got = this.last(input);
    if (!got || !input) return;
    const type = this.nodes.get(id)?.type;
    if (["zipformer", "tinyasr", "whisper", "engine"].includes(type!)) {
      const sound = this.sounded.get(wireKey(input));
      if (!sound) return "קיבל שקט בלבד";
      return got.state === "blocked" || got.state === "quiet"
        ? "כעת שקט · ממתין למילים"
        : "קיבל שמע · ממתין למילים";
    }
    return type === "voiceprint" ? "אוסף חצי שנייה" : "ממתין לתוצאה";
  }

  summary(id: string) {
    const node = this.nodes.get(id);
    // 01 and 10 both occurred but 11 never did.
    const bits = this.both.get(id) ?? 0;
    if (node?.type === "logic" && node.params.mode !== "or" && (bits & 14) === 6)
      return "שני התנאים התקיימו בזמנים שונים";
    const w = this.output(id);
    if (!w) return;
    const list = this.history.get(wireKey(w));
    if (!list?.length) return;
    if (node?.type === "gate-audio") {
      const passed = list.reduce((sum, r) => sum + (r.state === "open" ? r.end - r.at : 0), 0);
      return passed > 0
        ? "עבר צליל במשך " + seconds(passed)
        : list.every((r) => r.state === "blocked")
          ? "השער נשאר סגור"
          : "עבר שקט בלבד";
    }
    return;
  }

  private blocked(id: string, at: number): string {
    const condition = this.graph.wires.find((w) => w.to === id && w.in === "gate");
    if (!condition) return "מעבר השמע סגור";
    const choice = this.history.get(wireKey(condition))?.findLast((r) => r.at <= at && at < r.end);
    if (!choice) return "מעבר השמע סגור";
    if (choice.state === "yes")
      return this.nodes.get(id)?.params.invert ? "התנאי התקיים · השער הפוך" : "מעבר השמע סגור";
    const rejected = choice.inputs
      ? this.graph.wires
          .filter((w) => w.to === condition.from && choice.inputs?.[w.in === "a" ? 0 : 1] === "0")
          .map((w) => w.from)
      : [condition.from];
    const kinds = rejected.map((k) => this.nodes.get(k)?.type);
    if (kinds.includes("vad")) return "לא זוהה דיבור";
    if (kinds.includes("voiceprint")) {
      const voice = rejected.find((k) => this.nodes.get(k)?.type === "voiceprint");
      const w =
        voice &&
        (voice === condition.from
          ? condition
          : this.outgoing.get(voice)?.find((edge) => edge.to === condition.from));
      const sample =
        w && this.history.get(wireKey(w))?.findLast((p) => p.at <= choice.at && choice.at < p.end);
      if (sample && sample.veto === "quiet") return "חלש מדי לבדיקת הקול";
      return "הקול לא תואם לקול השמור";
    }
    return "התנאי לא התקיים";
  }

  reason(hasText = false) {
    if (!this.history.size) return;
    for (const id of this.main) {
      const node = this.nodes.get(id);
      if (!node || node.type === "draft") continue;
      const r = this.last(this.route.get(id));
      if (r?.state === "partial" || r?.state === "final")
        return hasText ? "הטקסט הגיע לטיוטה" : "התקבל טקסט · ממתין לשלב הבא";
      if (r?.state === "blocked") {
        const gate = this.graph.wires.find((w) => w.to === id && w.in === "gate");
        return (gate && this.summary(gate.from)) ?? this.blocked(id, r.at);
      }
      if (r?.state === "quiet")
        return this.last(this.route.get("mic"))?.state === "quiet"
          ? "שקט במיקרופון"
          : "שקט אחרי עיבוד השמע";
      if (node.type === "gate-audio" && !r && this.last(this.input(id))) return "ממתין להחלטת השער";
      if (["zipformer", "tinyasr", "whisper", "engine"].includes(node.type)) {
        const input = this.last(this.input(id));
        if (input?.state === "sound" || input?.state === "open")
          return "שמע הגיע לתמלול · ממתין למילים";
      }
    }
    return;
  }

  inspect(id: string) {
    const out = this.outgoing.get(id) ?? [];
    const wires = [...out, ...(this.incoming.get(id) ?? [])];
    if (!wires.length) return;
    const slider = h("input", {
      type: "range",
      dir: "ltr",
      min: 0,
      max: 0,
      step: 1,
      value: 0,
      "aria-label": "זמן בהקלטה",
    });
    const info = h("small");
    const rows = wires.map((w) => ({
      w,
      line: h("div"),
      bar: h("canvas", { width: 320, height: 7, "aria-hidden": true, dir: "ltr" }),
      label:
        w.from === id
          ? out.length === 1 && w.out === "out"
            ? "יציאה"
            : `יציאה ${w.out} אל ${w.to}`
          : w.in === "a"
            ? this.nodes.get(id)?.type === "logic"
              ? "תנאי א"
              : "כניסה א"
            : w.in === "b"
              ? this.nodes.get(id)?.type === "logic"
                ? "תנאי ב"
                : "כניסה ב"
              : w.in === "gate"
                ? "תנאי"
                : "כניסה",
    }));
    const box = h(
      "div",
      { class: "trial-history", "data-paint": "" },
      info,
      slider,
      rows.map(({ line, bar }) => [line, bar]),
    );
    const readings = (w: Wire) => this.history.get(wireKey(w)) ?? [];
    const render = () => {
      const at = Number(slider.value);
      info.textContent = "בזמן " + seconds(at) + " מתוך " + seconds(Number(slider.max) + 1);
      for (const { w, line, label } of rows) {
        const r = readings(w).findLast((p) => p.at <= at && at < Math.max(p.end, p.at + 1));
        line.textContent =
          label +
          " · " +
          (r
            ? this.describe(w.from, r) +
              (r.state === "blocked" ? " · " + this.blocked(w.from, r.at) : "")
            : "אין דיווח");
        line.dataset.tone = r ? tone(r) : "quiet";
      }
    };
    // Resolve light-dark() in the page before painting, as canvas fillStyle cannot parse it.
    const color = (name: string) => {
      const probe = h("span", { hidden: true, style: "color:var(" + name + ")" });
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    const palette = () => ({
      passed: color("--success"),
      blocked: color("--warning"),
      quiet: color("--muted-foreground"),
    });
    let colors = palette();
    const refresh = () => {
      const end = Math.max(...wires.map((w) => readings(w).at(-1)?.end ?? 0));
      box.hidden = !end;
      if (!end) return;
      const follow = slider.value === slider.max;
      slider.max = String(end - 1);
      if (follow) slider.value = slider.max;
      for (const { w, bar } of rows) {
        const ctx = bar.getContext("2d");
        if (!ctx) continue;
        ctx.clearRect(0, 0, bar.width, bar.height);
        for (const r of readings(w)) {
          ctx.fillStyle = colors[tone(r)];
          ctx.fillRect(
            (r.at / end) * bar.width,
            0,
            Math.max(1, ((r.end - r.at) / end) * bar.width),
            bar.height,
          );
        }
      }
      render();
    };
    slider.oninput = render;
    refresh();
    // The shell passes this on, also after the run ended.
    box.addEventListener(STUDIO_THEME_EVENT, () => {
      colors = palette();
      refresh();
    });
    if (!this.finished)
      this.refresh = () => {
        if (box.isConnected) refresh();
        else this.refresh = undefined;
      };
    return box;
  }
}
