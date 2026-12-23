import { chainOf } from "../bind.ts";
import type { BoardNode, Graph } from "../board.ts";

export const PREFIX = "magicComposer.";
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

export const isStage = (n: BoardNode) => n.type === "engine" || n.type === "agent";
/** The deciding stages in the order they run, and what is wrong with the way. */
export const stagesOf = (graph: Graph) =>
  chainOf(graph, { from: "context", to: "stuck", port: "plan" }, isStage);
