import { h } from "../dom.ts";
import type { Tab } from "../pipe-panel.ts";
import type { PipeDesk } from "../pipe.ts";
import { sentence } from "./dictation-fix.ts";
import { recording } from "./dictation-hear.ts";
import { laboratory } from "./dictation-lab.ts";
import { lastDictations } from "./dictation-perf.ts";

const recordings = new WeakMap<PipeDesk, ReturnType<typeof recording>>();
function session(desk: PipeDesk) {
  let current = recordings.get(desk);
  if (!current) recordings.set(desk, (current = recording(desk)));
  return current;
}

export const TRY: Tab = {
  id: "try",
  title: "ניסיון",
  open: (desk) => {
    const spoken = session(desk),
      written = sentence(desk),
      lab = laboratory(desk),
      last = lastDictations(desk.store);
    return {
      el: h(
        "div",
        {},
        h("h3", {}, "הקלטה"),
        spoken.el,
        h("h3", {}, "משפט כתוב"),
        written.el,
        h("h3", {}, "ההכתבות האחרונות במכשיר הזה"),
        last.el,
        h("h3", {}, "מעבדת רגרסיה"),
        lab.el,
      ),
      update: () => {
        spoken.update();
        written.update();
        lab.update();
      },
      follow: () => {
        last.load();
        return () => undefined;
      },
    };
  },
};
/** The main button tries the way that is drawn, or opens what says why that cannot be done here. */
export function tryDictation(desk: PipeDesk) {
  if (!session(desk).start()) desk.openTab(TRY.id);
}
