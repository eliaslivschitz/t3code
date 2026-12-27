import { wireKey, type Graph, type Wire } from "../board.ts";
import type { Run } from "../pipe.ts";

type Signal = string | boolean;
export const localSteps = new Set([
  "typed-text",
  "test-switch",
  "gate-text",
  "logic",
  "router",
  "draft-out",
]);

/** Evaluate local data only. An unimplemented operation never passes a pretend result downstream. */
export function tryGeneral(graph: Graph): Run {
  const pending = new Set(graph.nodes);
  const done = new Map<string, Record<string, Signal>>();
  const used = new Set<string>();
  const says = new Map<string, readonly [string, "" | "failed" | "off"]>();
  const entering = new Map<string, Wire[]>();
  for (const w of graph.wires) entering.set(w.to, [...(entering.get(w.to) ?? []), w]);
  let outputs = 0;
  while (pending.size) {
    const before = pending.size;
    for (const node of pending) {
      const { id, type, params } = node;
      const wires = entering.get(id) ?? [];
      if (wires.some((w) => !done.has(w.from))) continue;
      pending.delete(node);
      const result: Record<string, Signal> = {};
      done.set(id, result);
      const input = (port: string) =>
        wires
          .filter((w) => w.in === port)
          .flatMap((w) => {
            const data = done.get(w.from)?.[w.out];
            if (data === undefined) return [];
            used.add(wireKey(w));
            return [data];
          });
      const data = input("in"),
        text = data.join("\n");
      const gate = input("gate")[0];
      const error = (message: string) => says.set(id, [message, "failed"]);
      if (!localSteps.has(type)) {
        says.set(id, ["תכנון בלבד · לא הופעל", "off"]);
        continue;
      }
      if (type === "typed-text") {
        const raw = String(params.text ?? "");
        if (!raw.trim()) error("חסר טקסט");
        else result.out = raw;
      } else if (type === "test-switch") result.out = params.on === true;
      else if (type === "logic") {
        const a = input("a")[0],
          b = input("b")[0];
        if (typeof a !== "boolean" || typeof b !== "boolean") error("דרושים שני תנאים");
        else result.out = params.mode === "or" ? a || b : a && b;
      } else if (!data.length) {
        says.set(id, [
          wires.some((w) => w.in === "in") ? "לא התקבל קלט מהשלב הקודם" : "חסר חיבור לכניסה",
          "off",
        ]);
      } else if (type === "gate-text") {
        if (typeof gate !== "boolean") error("חסר תנאי לשער");
        else if (gate !== (params.invert === true)) result.out = text;
        else says.set(id, ["השער סגור", "off"]);
      } else if (type === "router") {
        const rule = String(params.rule ?? "").trim();
        const wired = wires.some((w) => w.in === "gate");
        if (wired && typeof gate !== "boolean") error("לא התקבל התנאי המחובר");
        else if (!wired && !rule) error("צריך לחבר תנאי או להזין טקסט לחיפוש");
        else {
          const yes = wired ? gate : text.includes(rule);
          result[yes ? "yes" : "no"] = text;
          says.set(id, [yes ? "עבר בענף המתאים" : "עבר בענף האחר", ""]);
        }
      } else if (type === "draft-out") {
        outputs++;
        says.set(id, [text, ""]);
      }
      if (result.out !== undefined)
        says.set(id, [
          typeof result.out === "boolean" ? (result.out ? "כן" : "לא") : result.out,
          "",
        ]);
    }
    if (before === pending.size) break;
  }
  for (const n of pending) says.set(n.id, ["מסלול מעגלי או מקור חסר", "failed"]);
  return {
    title: outputs ? `ניסוי מקומי · ${outputs} תוצאות · ללא שליחה` : "ניסוי מקומי · אין פלט לטיוטה",
    path: new Set(says.keys()),
    says,
    took: (w) => used.has(wireKey(w)),
  };
}
