import { msg, type M } from "gt-i18n";

/** Copy for a project page's Topics and Tasks switch and its Beads tasks view. */
export function projectTaskLabels(resolve: M) {
  return {
    workView: resolve(msg({ context: "switch between a project's topics and tasks" })`View by`),
    topics: resolve(msg({ context: "project view" })`Topics`),
    tasks: resolve(msg({ context: "project view, Beads issues" })`Tasks`),
    refreshTasks: resolve(msg("Refresh tasks")),
    loading: resolve(msg("Loading tasks…")),
    noTasks: resolve(msg("No tasks yet.")),
    beadsOff: resolve(msg("Beads is off on this environment. Turn it on in Settings → Beads.")),
    beadsNotSetUp: resolve(
      msg("This project has no Beads database yet. Create it in Settings → Beads."),
    ),
    beadsUnavailable: resolve(msg("Beads is not running.")),
    branchesUnread: resolve(msg("Branches could not be read, so closed tasks are hidden:")),
    closedUnread: resolve(msg("Some closed tasks could not be read:")),
    truncated: resolve(msg("Only the 200 highest priority open tasks are shown.")),
    openLane: resolve(msg({ context: "tasks not closed yet" })`Open`),
    waitingLane: resolve(msg("Waiting on a branch")),
    doneLane: resolve(
      msg({ context: "tasks closed lately with every branch settled" })`Recently done`,
    ),
    showDone: resolve(msg("Show recently done")),
    hideDone: resolve(msg("Hide recently done")),
    openWord: resolve(msg({ context: "count of open tasks" })`open`),
    waitingWord: resolve(msg({ context: "count of tasks waiting on a branch" })`waiting`),
    doneWord: resolve(msg({ context: "count of tasks done lately" })`recently done`),
    statusOpen: resolve(msg({ context: "task status" })`Open`),
    statusInProgress: resolve(msg({ context: "task status" })`In progress`),
    statusBlocked: resolve(msg({ context: "task status" })`Blocked`),
    statusDeferred: resolve(msg({ context: "task status" })`Deferred`),
    statusClosed: resolve(msg({ context: "task status" })`Closed`),
    ownerCloses: resolve(msg({ context: "only the owner closes this task" })`You close it`),
    waitingForYou: resolve(
      msg({
        context: "a task whose thread settled or went away; the owner decides",
      })`Waiting for you`,
    ),
    closeTask: resolve(msg({ context: "verb, close a task" })`Close`),
    keepTask: resolve(
      msg({ context: "keep a task waiting for the owner open, so it runs as usual" })`Keep open`,
    ),
    branchOne: resolve(msg({ context: "one linked branch, after its count" })`branch`),
    branchOther: resolve(msg({ context: "linked branches, after their count" })`branches`),
    noBranches: resolve(msg("No linked branches")),
    mergedWord: resolve(msg({ context: "count of merged branches" })`merged`),
    unmergedWord: resolve(msg({ context: "count of branches not merged yet" })`open`),
    goneWord: resolve(msg({ context: "count of deleted branches" })`gone`),
    abandonedWord: resolve(msg({ context: "count of abandoned branches" })`abandoned`),
    branchOpen: resolve(msg({ context: "branch state" })`Not merged`),
    branchMerged: resolve(msg({ context: "branch state" })`Merged`),
    branchGone: resolve(msg({ context: "branch state" })`Gone`),
    branchAbandoned: resolve(msg({ context: "branch state" })`Abandoned`),
    shared: resolve(msg({ context: "a branch linked to more than one task" })`Shared`),
    sharedWith: resolve(msg({ context: "the other tasks linked to a shared branch" })`Also on:`),
    alsoWaiting: resolve(msg({ context: "other tasks waiting for this branch" })`Also waiting:`),
    abandon: resolve(msg({ context: "verb, stop counting a branch for a task" })`Abandon`),
    restore: resolve(msg({ context: "verb, undo abandoning a branch" })`Restore`),
    cancel: resolve(msg("Cancel")),
    abandonReason: resolve(msg("Why abandon it? One line")),
    abandonTooLong: resolve(msg("Keep the reason to 200 characters or fewer.")),
    abandonHint: resolve(
      msg("An abandoned branch no longer holds this task open. Restore takes that back."),
    ),
  };
}

export type ProjectTaskLabels = ReturnType<typeof projectTaskLabels>;
