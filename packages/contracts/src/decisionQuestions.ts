import type { DecisionEngineQuestion } from "./decisionEngine.ts";

/**
 * What T3 Code itself asks the Decision Engine about a thread. The server asks these, and the
 * thread's pipeline shows them, so both read them here.
 */
export const STALL_QUESTIONS = {
  stalled: {
    type: "noul",
    instructions:
      "Is this thread stalled: does it owe work that nobody is doing and nobody was asked to decide?",
    criteria: {
      true: "Work it took on is unfinished, nothing is running, and it is not waiting for an answer from a person.",
      false:
        "The work is finished, or the thread reported and now waits for a person to decide or act.",
    },
  },
  action: {
    type: "choice",
    instructions: "What should a watchdog do with this thread?",
    criteria: {
      nudge: "Send the thread a message to continue its unfinished work.",
      tell_owner: "The owner has to decide or act; the thread cannot continue by itself.",
      nothing: "Leave it; nothing is owed.",
    },
  },
} satisfies Readonly<Record<string, DecisionEngineQuestion>>;

export const taskDoneQuestion = (id: string, title: string): DecisionEngineQuestion => ({
  type: "noul",
  instructions: `Is task ${id} "${title}" finished?`,
  criteria: {
    true: "The recorded evidence shows the work this task asks for was carried out and nothing in it is left to do. The agent saying so is not enough.",
    false:
      "Work remains, it failed, it was only planned or discussed, or the evidence does not show it.",
  },
});
