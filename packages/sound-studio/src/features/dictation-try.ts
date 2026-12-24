import { h } from "../dom.ts";
import type { Tab } from "../pipe-panel.ts";
import type { PipeDesk } from "../pipe.ts";
import { sentence } from "./dictation-fix.ts";
import { recording } from "./dictation-hear.ts";

const starts = new WeakMap<PipeDesk, () => void>();

export const TRY: Tab = {
  id: "try",
  title: "ניסיון",
  open: (desk) => {
    const spoken = recording(desk),
      written = sentence(desk);
    starts.set(desk, spoken.start);
    return {
      el: h("div", {}, h("h3", {}, "הקלטה"), spoken.el, h("h3", {}, "משפט כתוב"), written.el),
      update: () => {
        spoken.update();
        written.update();
      },
      follow: () => spoken.leave,
    };
  },
};
/** Opens the tab and listens at once. */
export function record(desk: PipeDesk) {
  desk.openTab(TRY.id);
  starts.get(desk)?.();
}
