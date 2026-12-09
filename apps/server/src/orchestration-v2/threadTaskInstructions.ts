import type { WorkItemSummary } from "@t3tools/contracts";

const MAX_TASKS = 15;
const MAX_TITLE_CHARS = 100;

const shortTitle = (title: string) => {
  const flat = title.replace(/\s+/g, " ").trim();
  return flat.length <= MAX_TITLE_CHARS ? flat : `${flat.slice(0, MAX_TITLE_CHARS - 1)}…`;
};

/** Appended to a turn's prompt: the thread's open tasks and how the agent hands one in. */
export const threadTaskInstructions = (
  tasks: ReadonlyArray<Pick<WorkItemSummary, "id" | "title" | "status">>,
): string | null => {
  if (tasks.length === 0) return null;
  const shown = tasks.slice(0, MAX_TASKS);
  return [
    "<t3_thread_tasks>",
    ...shown.map((task) => `- [${task.status}] ${shortTitle(task.title)} (id: ${task.id})`),
    ...(tasks.length > shown.length ? [`- +${tasks.length - shown.length} more`] : []),
    'When you finish one of these, call t3_work_items with action "submit", its id, and a summary of what you did and how you verified it. Never mark tasks done yourself. Ignore tasks unrelated to this request.',
    "</t3_thread_tasks>",
  ].join("\n");
};
