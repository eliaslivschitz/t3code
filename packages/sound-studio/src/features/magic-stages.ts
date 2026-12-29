import type { MagicComposerFlow } from "@t3tools/contracts/magicComposer";

export const PREFIX = "magicComposer.";
export const TRIAL = "trial-input";
export type Stage = "engine" | "agent";

/** Where a message can go: its name in the settings, its card, and what the card says. */
export const DESTINATIONS = [
  ["here", "to-here", "quote", "השיחה הזאת", "ההודעה נשארת כאן"],
  ["thread", "to-thread", "chat", "שיחה פתוחה אחרת", "שיחה שכבר עובדת על זה"],
  ["sideChat", "to-side", "turn", "שיחת צד", "שאלה קצרה ליד השיחה הזאת"],
  ["fork", "to-fork", "merge", "פיצול של השיחה", "שיחה חדשה שממשיכה מכאן"],
  ["new", "to-new", "plus", "שיחה חדשה", "מתחילה מאפס, בפרויקט שנבחר"],
] as const;
export type Destination = (typeof DESTINATIONS)[number][0];

/** Where the way of a message begins and ends. These cards always stand on the canvas. */
export const STARTS = ["from-thread", "from-draft"] as const,
  ENDS = ["send", "straight", "stay"] as const;
/** The cards after the end of the way. They show what is set for every message. */
export const TAIL: ReadonlySet<string> = new Set([
  ...DESTINATIONS.map(([, type]) => type),
  "record",
  "open",
]);
export const isStage = ({ type }: { readonly type: string }): boolean =>
  type === "engine" || type === "agent";

/** Every card that one of these leads to, with themselves, following the way of a message. */
export function reached({ wires }: Pick<MagicComposerFlow, "wires">, from: readonly string[]) {
  const seen = new Set(from);
  for (const id of seen) for (const w of wires) if (w.from === id && w.in === "in") seen.add(w.to);
  return seen;
}
