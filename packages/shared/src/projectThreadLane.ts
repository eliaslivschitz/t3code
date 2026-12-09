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

/** How many of `threads` sit in each lane, for a topic's legend. */
export function topicLaneCounts(
  threads: readonly RankedThread[],
  marks: Readonly<Record<string, ProjectThreadMark>> | undefined,
): Record<ProjectThreadLane, number> {
  const counts = { needsYou: 0, working: 0, open: 0, done: 0 };
  for (const thread of threads) counts[projectThreadLane(thread, marks?.[thread.threadId])] += 1;
  return counts;
}

const LANE_RANK: Record<ProjectThreadLane, number> = {
  needsYou: 0,
  working: 1,
  open: 2,
  done: 3,
};

type RankedThread = {
  readonly threadId: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly source?: "bb" | "t3" | undefined;
};

export function compareProjectThreads(
  left: RankedThread,
  right: RankedThread,
  marks: Readonly<Record<string, ProjectThreadMark>> | undefined,
): number {
  const lane =
    LANE_RANK[projectThreadLane(left, marks?.[left.threadId])] -
    LANE_RANK[projectThreadLane(right, marks?.[right.threadId])];
  return (
    lane ||
    right.updatedAt.localeCompare(left.updatedAt) ||
    left.threadId.localeCompare(right.threadId)
  );
}

/** Lower ranks lead a topic list: something needs the reader, then something is working. */
export function topicAttentionRank(
  threads: readonly Pick<RankedThread, "threadId" | "archivedAt" | "source">[],
  marks: Readonly<Record<string, ProjectThreadMark>> | undefined,
): number {
  let rank = 2;
  for (const thread of threads) {
    const lane = projectThreadLane(thread, marks?.[thread.threadId]);
    if (lane === "needsYou") return 0;
    if (lane === "working") rank = 1;
  }
  return rank;
}
