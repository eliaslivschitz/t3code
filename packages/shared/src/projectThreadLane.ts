export type ProjectThreadLane = "needsYou" | "working" | "open" | "done";

export interface ProjectThreadMark {
  readonly state: "approval" | "input" | "working" | "open" | "settled" | "archived";
  readonly note: "plan" | "guest" | "pullRequest" | "issue" | null;
}

export function projectThreadLane(
  thread: { readonly source?: "bb" | "t3" | undefined; readonly archivedAt: string | null },
  mark: ProjectThreadMark | undefined,
): ProjectThreadLane {
  if (
    thread.source === "bb" ||
    thread.archivedAt !== null ||
    mark?.state === "archived" ||
    mark?.state === "settled"
  ) {
    return "done";
  }
  if (
    mark?.state === "approval" ||
    mark?.state === "input" ||
    mark?.note === "guest" ||
    mark?.note === "plan"
  ) {
    return "needsYou";
  }
  if (mark?.state === "working") return "working";
  return "open";
}
