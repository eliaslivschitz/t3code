import type { StudioOps } from "@t3tools/client-runtime/studio/protocol";
import { button, count, fill, h } from "../dom.ts";
import type { PipeDesk, Run } from "../pipe.ts";
import { THRESHOLD, wayOf } from "./dictation-way.ts";

export type Tried = StudioOps["voice.try"]["output"];

// Mirror EnvironmentDraftCorrectionRequest.span without bundling the server schema in Studio.
const TRIAL_LIMIT = 4_000;
export const correctionLimit = (text: string) =>
  text.length > TRIAL_LIMIT
    ? "התמלול המלא נשאר בטיוטה. אפשר לתקן בניסיון עד 4,000 תווים."
    : undefined;
const OFF =
  "התיקון כבוי במכשיר הזה, אז אי אפשר לשלוח מכאן משפט למודל. מדליקים אותו בכרטיס של התיקון ושומרים.";
/** Words go to a model only where the person at this device agreed to it. Empty when they did. */
function whyNot({ server, see }: PipeDesk) {
  if (!server.has("voice.try")) return "הגרסה של האפליקציה לא יודעת לנסות מכאן. צריך לעדכן אותה.";
  const device = see.get("voice.device");
  if (!device) return "בודק מה נבחר במכשיר הזה";
  if (device.correction === null)
    return "האפליקציה הזו לא מתקנת מה שמוכתב בה, אז אין כאן מה לנסות.";
  return device.correction ? "" : OFF;
}
export const canFix = (desk: PipeDesk) => whyNot(desk) === "";
/** Whether the check is asked before the correction, by what that computer has saved. */
export const checksFirst = ({ base, see }: PipeDesk) =>
  base?.[THRESHOLD] !== 0 && see.get("magic.engine")?.ready !== false;

const fixes = (n: number) => (n === 1 ? "תיקון אחד" : `${count(n)} תיקונים`);
const percent = (score: number) =>
  score.toLocaleString("en-US", { style: "percent", maximumFractionDigits: 2 });

/** Old hosts returned edits alone. A missing decision is not evidence of a low score. */
function route({ decision, asked }: Tried, checked: boolean) {
  switch (decision?.kind) {
    case "skipped":
      return { reached: false, message: "הקטע לא מתאים לתיקון טקסט" };
    case "always":
      return { reached: true, message: "עבר לתיקון ללא סף" };
    case "unavailable":
      return { reached: true, message: "אין ציון · עבר לתיקון" };
    case "scored": {
      const reached = decision.score >= decision.threshold;
      return {
        reached,
        message: [
          percent(decision.score),
          "סף " + percent(decision.threshold),
          reached ? "עבר לתיקון" : "נשאר בטיוטה",
        ].join(" · "),
      };
    }
    default:
      return {
        reached: asked > 0 || !checked ? true : undefined,
        message: asked > 0 ? "עבר לתיקון · אין ציון" : "המחשב לא דיווח על ההחלטה",
      };
  }
}
function verdict(tried: Tried, checked: boolean) {
  const { edits, asked } = tried;
  const left = asked - edits.length;
  if (edits.length)
    return {
      title: `${fixes(edits.length)} במשפט`,
      more: left
        ? `עוד ${left === 1 ? "תיקון אחד הוצע ולא נכנס" : `${left} הוצעו ולא נכנסו`}.`
        : "",
    };
  if (asked)
    return {
      title: "הוצע תיקון ולא נכנס",
      more: "נכנס רק תיקון קצר, של מילה עד שלוש, שלא מחליף שפה.",
    };
  return {
    title: "לא השתנה כלום",
    more: route(tried, checked).message,
  };
}
/** What the cards that check and correct did with it. */
export function fixedOn(tried: Tried, checked: boolean): Pick<Run, "path" | "says" | "returned"> {
  const { edits, asked } = tried;
  const { reached, message } = route(tried, checked);
  const checkedHere = tried.decision
    ? tried.decision.kind !== "always" && tried.decision.kind !== "skipped"
    : checked;
  return {
    returned: edits.length > 0,
    path: new Set(["draft", ...(checkedHere ? ["check"] : []), ...(reached ? ["correct"] : [])]),
    says: new Map([
      ["check", [message, checkedHere ? "" : "off"]],
      [
        "correct",
        reached
          ? [
              edits.length
                ? fixes(edits.length) + " · חזר לטיוטה"
                : asked
                  ? "הוצע ולא נכנס"
                  : "אין מה לתקן",
              "",
            ]
          : [reached === false ? "הקטע לא נשלח לתיקון" : "לא ידוע אם הגיע לכאן", "off"],
      ],
      ["draft", [tried.text.length > 90 ? tried.text.slice(0, 88) + "…" : tried.text, ""]],
    ]),
  };
}
export const swaps = ({ edits }: Tried) =>
  edits.map((e) => h("p", {}, h("bdi", {}, e.old), " ← ", h("bdi", {}, e.new)));

export function correctionOutput(id: string, tried: Tried, checked: boolean) {
  const { message } = route(tried, checked);
  if (id === "check") {
    return h(
      "div",
      { class: "node-result" },
      h("strong", {}, message),
      tried.decision?.kind === "scored"
        ? h("small", {}, "מודל ההחלטה · ", h("bdi", {}, tried.decision.model))
        : undefined,
    );
  }
  const status = fixedOn(tried, checked).says.get("correct")?.[0];
  return h(
    "div",
    { class: "node-result" },
    id === "correct" ? [h("strong", {}, status), swaps(tried)] : undefined,
    h("small", {}, "טיוטת הניסיון"),
    h("p", { dir: "auto" }, tried.text),
  );
}

/** A sentence that somebody writes goes through the check and the correction. */
export function sentence(desk: PipeDesk) {
  const text = h("textarea", {
      id: "try-text",
      rows: 3,
      dir: "auto",
      maxLength: TRIAL_LIMIT,
      placeholder: "משפט עם טעות, כמו שיוצא לפעמים מהתמלול",
    }),
    note = h("p", { class: "dim small" }),
    out = h("div", { class: "story", role: "status" }),
    go = button("לבדוק ולתקן", "wand", () => void run(), { class: "b" }) as HTMLButtonElement,
    form = [
      h(
        "div",
        { class: "field" },
        h(
          "div",
          { class: "row" },
          h("label", { for: "try-text", class: "grow" }, "המשפט"),
          button(
            "ברירת מחדל",
            "undo",
            () => {
              text.value = "";
              clear();
              text.focus();
            },
            { class: "b quiet small", "aria-label": "איפוס המשפט לברירת מחדל" },
          ),
        ),
        text,
        note,
      ),
      h("div", { class: "actions" }, go),
      out,
    ],
    el = h("div");
  let shown: string | undefined, pending: AbortController | undefined;
  const clear = () => {
    pending?.abort();
    fill(out);
  };
  text.oninput = clear;
  const run = async () => {
    const said = text.value.trim();
    if (!said) return text.focus();
    // It runs with what that computer has saved, whatever the canvas says by now.
    const checked = checksFirst(desk),
      since = Date.now();
    if (pending) return;
    go.disabled = true;
    const { signal } = (pending = new AbortController());
    const stop = () => pending?.abort();
    desk.look({ title: "בודק ומתקן", path: new Set(["check", "correct"]), says: new Map(), stop });
    fill(out, h("p", { class: "dim" }, "בודק ומתקן"));
    try {
      const tried = await desk.server.ask("voice.try", { text: said }, { signal });
      if (signal.aborted) return;
      const { title, more } = verdict(tried, checked),
        time = `לקח ${((Date.now() - since) / 1000).toFixed(1)} שניות`;
      pending = undefined;
      desk.look({
        title: "ניסיון · " + title,
        ...fixedOn(tried, checked),
        above: (id) =>
          ["check", "correct", "draft"].includes(id)
            ? correctionOutput(id, tried, checked)
            : undefined,
      });
      fill(
        out,
        h("p", {}, h("strong", {}, title), h("small", {}, time)),
        swaps(tried),
        tried.edits.length ? h("p", { class: "said", dir: "auto" }, tried.text) : undefined,
        more ? h("p", { class: "dim" }, more) : undefined,
      );
      void desk.shell.close();
      if (desk.board.node("draft")) desk.shell.canvas.reveal("draft");
    } catch (e) {
      if (signal.aborted) return;
      fill(out, h("p", { class: "said bad" }, e instanceof Error ? e.message : "זה לא הצליח"));
    } finally {
      pending = undefined;
      if (desk.run?.stop === stop) desk.look(undefined);
      if (signal.aborted) fill(out);
      go.disabled = false;
    }
  };
  return {
    el,
    update() {
      const no = whyNot(desk),
        { unfixed } = wayOf(desk.base ?? {}, desk.see);
      note.textContent = [
        "המשפט עובר אותה בדיקה ואותו תיקון כמו קטע שהוכתב, רק בלי הטקסט שסביבו, ולפי מה שכבר שמור.",
        desk.changes.length ? "השינויים שעוד לא נשמרו לא נכנסים לניסיון." : "",
        unfixed === undefined ? "" : `כרגע ההכתבה במכשיר הזה לא עוברת כאן תיקון: ${unfixed}.`,
      ]
        .filter(Boolean)
        .join(" ");
      if (no === shown) return;
      shown = no;
      if (no === "") return fill(el, form);
      fill(
        el,
        h("p", { class: "dim" }, no),
        no === OFF
          ? h(
              "div",
              { class: "actions" },
              button("לכרטיס של התיקון", "wand", () => desk.goTo("correct"), { class: "b" }),
            )
          : undefined,
      );
    },
  };
}
