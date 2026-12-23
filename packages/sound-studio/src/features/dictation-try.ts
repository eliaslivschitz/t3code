import type { StudioOps } from "@t3tools/client-runtime/studio/protocol";
import { button, count, fill, h } from "../dom.ts";
import type { Tab } from "../pipe-panel.ts";
import type { PipeDesk, Run } from "../pipe.ts";
import { THRESHOLD, toSettings, wayOf } from "./dictation-way.ts";

type Tried = StudioOps["voice.try"]["output"];

const OFF =
  "התיקון כבוי במכשיר הזה, אז אי אפשר לשלוח מכאן משפט למודל. מדליקים אותו בעמוד ההגדרות של ההכתבה.";
/** Words go to a model only where the person at this device agreed to it. Empty when they did. */
function whyNot({ server, see }: PipeDesk) {
  if (!server.has("voice.try")) return "הגרסה של האפליקציה לא יודעת לנסות מכאן. צריך לעדכן אותה.";
  const device = see.get("voice.device");
  if (!device) return "בודק מה נבחר במכשיר הזה";
  if (device.correction === null)
    return "האפליקציה הזו לא מתקנת מה שמוכתב בה, אז אין כאן מה לנסות.";
  return device.correction ? "" : OFF;
}
export const canTry = (desk: PipeDesk) => whyNot(desk) === "";

const fixes = (n: number) => (n === 1 ? "תיקון אחד" : `${count(n)} תיקונים`);
/** The answer holds only the changes, so without any it cannot tell who decided against them. */
function verdict({ edits, asked }: Tried, checked: boolean) {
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
    more: checked
      ? "או שהבדיקה מצאה שאין מה לתקן, או שהמודל לא מצא. התשובה לא אומרת מי מהשניים."
      : "לא נמצא מה לתקן. הבדיקה לא נשאלה, כי כל קטע נשלח לתיקון.",
  };
}
function paint(tried: Tried, checked: boolean): Run {
  const { edits, asked } = tried,
    reached = asked > 0 || !checked;
  return {
    title: `ניסיון: ${verdict(tried, checked).title}`,
    path: new Set(["check", ...(reached ? ["correct"] : []), ...(edits.length ? ["update"] : [])]),
    says: new Map([
      ["check", [!checked ? "לא נשאלה" : asked ? "עבר לתיקון" : "אין מה לתקן, כאן או בתיקון", ""]],
      [
        "correct",
        !reached
          ? ["לא ידוע אם הגיע לכאן", "off"]
          : [edits.length ? fixes(edits.length) : asked ? "הוצע ולא נכנס" : "אין מה לתקן", ""],
      ],
      ["update", edits.length ? ["המילים התחלפו", ""] : ["לא היה מה לעדכן", "off"]],
    ]),
  };
}

export const TRY: Tab = {
  id: "try",
  title: "ניסיון",
  open: (desk) => {
    const text = h("textarea", {
        id: "try-text",
        rows: 3,
        dir: "auto",
        maxLength: 4000,
        placeholder: "משפט עם טעות, כמו שיוצא לפעמים מהתמלול",
      }),
      note = h("p", { class: "dim small" }),
      out = h("div", { class: "story", role: "status" }),
      go = button("לנסות", "play", () => void run(), { class: "b main" }) as HTMLButtonElement,
      form = [
        h("div", { class: "field" }, h("label", { for: "try-text" }, "המשפט"), text, note),
        h("div", { class: "actions" }, go),
        out,
      ],
      el = h("div");
    let shown: string | undefined;
    const run = async () => {
      const said = text.value.trim();
      if (!said) return text.focus();
      // It runs with what that computer has saved, whatever the canvas says by now.
      const checked = desk.base?.[THRESHOLD] !== 0 && desk.see.get("magic.engine")?.ready !== false,
        since = Date.now();
      go.disabled = true;
      desk.look(undefined);
      fill(out, h("p", { class: "dim" }, "בודק ומתקן"));
      try {
        const tried = await desk.server.ask("voice.try", { text: said }),
          { title, more } = verdict(tried, checked),
          time = `לקח ${((Date.now() - since) / 1000).toFixed(1)} שניות`;
        desk.look(paint(tried, checked));
        fill(
          out,
          h("p", {}, h("strong", {}, title), h("small", {}, time)),
          tried.edits.map((e) => h("p", {}, h("bdi", {}, e.old), " ← ", h("bdi", {}, e.new))),
          tried.edits.length ? h("p", { class: "said", dir: "auto" }, tried.text) : undefined,
          more ? h("p", { class: "dim" }, more) : undefined,
        );
        void desk.shell.close();
        for (const id of ["check", "correct", "update"]) desk.shell.canvas.reveal(id);
      } catch (e) {
        fill(out, h("p", { class: "said bad" }, e instanceof Error ? e.message : "זה לא הצליח"));
      } finally {
        go.disabled = false;
      }
    };
    return {
      el,
      update: () => {
        const no = whyNot(desk),
          { unfixed } = wayOf(desk.base ?? {}, desk.see);
        note.textContent = [
          "המשפט עובר אותה בדיקה ואותו תיקון כמו קטע שהוכתב, רק בלי הטקסט שסביבו, לפי מה ששמור במחשב הזה.",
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
          no === OFF ? h("div", { class: "actions" }, toSettings(desk)) : undefined,
        );
      },
    };
  },
};
