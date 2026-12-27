import { equalJson, isItems } from "@t3tools/client-runtime/studio/changes";

import type { AgentStudioEdit } from "../../../studio/AgentStudio.ts";

type Change = AgentStudioEdit["changes"][number];

const GATE = ".gateScript";

/** Whether a list only gets new cards, so nothing that the owner wrote changes or goes. */
function isOnlyMore({ base, next }: Change) {
  const [was, is] = [base ?? [], next ?? []];
  return (
    isItems(was) && isItems(is) && was.every((card) => is.some((other) => equalJson(card, other)))
  );
}

/**
 * Whether an agent may save this already, with the same access: the environment tools take Magic
 * Composer and how MCP servers are used, and `schedule_task` takes everything but a gate script,
 * which goes only with its task. Cards that no setting stands for change nothing that runs.
 */
const isAgents = (change: Change, all: readonly Change[]) => {
  const { place, path } = change;
  return (
    place === "memory" ||
    (place === "canvases" && path.startsWith("extras.") && isOnlyMore(change)) ||
    (place === "settings" && path.startsWith("magicComposer.")) ||
    place === "magic.rules" ||
    (place === "tasks" &&
      (!path.endsWith(GATE) ||
        all.some(
          (other) =>
            other.place === place &&
            other.next === null &&
            other.path === `${path.slice(0, -GATE.length)}.title`,
        ))) ||
    (place === "tools" && (path === "servers" || path.endsWith(".servers")))
  );
};

/** Whether the owner has to say yes to it first. */
export const needsOwner = (changes: readonly Change[]) =>
  !changes.every((change) => isAgents(change, changes));
