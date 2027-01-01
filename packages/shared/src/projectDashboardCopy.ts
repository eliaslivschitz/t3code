import { THREAD_TOPIC_TAG_PREFIX } from "@t3tools/contracts/threadTags";
import { msg, part, plural, type M } from "gt-i18n";
import type { ProjectThreadLane, ProjectThreadMark } from "./projectThreadLane.ts";

export function projectDashboardLabels(resolve: M) {
  return {
    activeNow: resolve(msg("Active now")),
    working: resolve(msg("Working")),
    input: resolve(msg("Waiting for input")),
    approval: resolve(msg("Waiting for approval")),
    projectSearch: resolve(msg("Search projects")),
    newestFirst: resolve(msg("Newest first")),
    projectName: resolve(msg("Project name")),
    recentProjects: resolve(msg("Recent")),
    earlierProjects: resolve(msg("Earlier")),
    noProjectsMatch: resolve(msg("No matching projects.")),
    sortBy: resolve(msg("Sort by")),
    viewSize: resolve(msg("View size")),
    densityIcons: resolve(msg("Icons")),
    densityCompact: resolve(msg("Compact")),
    densityStandard: resolve(msg("Standard")),
    densityDetailed: resolve(msg("Detailed")),
    nextRun: resolve(msg("Next run")),
    activity: resolve(msg("Activity history")),
    allTime: resolve(msg("All history")),
    days30: resolve(msg("30 days")),
    days90: resolve(msg("90 days")),
    period: resolve(msg("Chart period")),
    activeDays: resolve(msg("Active days")),
    humanPrompts: resolve(msg("Human prompts")),
    activeTime: resolve(msg("Session time")),
    periodEnding: resolve(msg("Period ending")),
    allTimeUsage: resolve(msg("All-time usage")),
    latestActivity: resolve(msg("Last activity")),
    recordedPeriod: resolve(msg("Recorded history")),
    historySources: resolve(msg("History sources")),
    unknownCoverage: resolve(msg("History coverage unavailable")),
    noActivity: resolve(msg("No recorded human activity.")),
    threadSource: resolve(msg("Thread source")),
    allSources: resolve(msg("All sources")),
    threadSort: resolve(msg("Sort threads")),
    recentFirst: resolve(msg("Most recent")),
    mostTime: resolve(msg("Most session time")),
    mostTokens: resolve(msg("Most tokens")),
    activityRange: resolve(msg("Activity interval")),
    threadUsage: resolve(msg("Thread usage")),
    openTasks: resolve(msg("Enabled tasks")),
    activityHint: resolve(msg("Select an interval to inspect its session time and prompts.")),
    sessionsEstimate: resolve(msg("Active time estimate")),
    dailySpan: resolve(msg("Daily span")),
    threadUnion: resolve(msg("Thread union")),
    sessions: resolve(msg("30-minute sessions")),
    unavailable: resolve(msg("Unavailable")),
    inputTokens: resolve(msg("Input tokens")),
    outputTokens: resolve(msg("Output tokens")),
    cachedTokens: resolve(msg("Cached input tokens")),
    cacheCreation: resolve(msg("Cache creation tokens")),
    reasoningTokens: resolve(msg("Reasoning tokens")),
    tokensPartial: resolve(msg("Tokens (partial)")),
    tokens: resolve(msg("Tokens")),
    costPartial: resolve(msg("Cost (partial)")),
    estimatedCost: resolve(msg("Estimated cost")),
    reportedCost: resolve(msg("Reported cost")),
    cost: resolve(msg("Cost")),
    measuredTurns: resolve(msg("Turns with token usage")),
    pricedTurns: resolve(msg("Priced turns")),
    scheduledTasks: resolve(msg("Scheduled tasks")),
    standingThreads: resolve(msg("Operations")),
    standingExplanation: resolve(
      msg("Threads with a lasting job, kept out of the thread list. A schedule is optional."),
    ),
    noStandingThreads: resolve(
      msg("None yet. Choose “Move to Operations” from a thread's menu to add one."),
    ),
    noSchedule: resolve(msg("No schedule")),
    standingNextRun: resolve(msg`Next run ${{ time: "{time}" }}`),
    enabled: resolve(msg("Enabled")),
    paused: resolve(msg("Paused")),
    noTasks: resolve(msg("No scheduled tasks.")),
    refresh: resolve(msg("Refresh")),
    hours: resolve(msg("Development hours")),
    howHours: resolve(msg("How hours are estimated")),
    dailyExplanation: resolve(
      msg("Daily span measures the time from the first prompt to the last message each day."),
    ),
    unionExplanation: resolve(msg("Thread union counts overlapping thread activity once per day.")),
    sessionExplanation: resolve(
      msg(
        "Sessions start after a gap of more than 30 minutes between prompts and include nearby replies.",
      ),
    ),
    conversation: resolve(msg({ context: "project machine conversation" })`Conversation`),
    threads: resolve(msg("Threads")),
    other: resolve(msg("Other")),
    archived: resolve(msg("Archived")),
    settled: resolve(msg("Settled")),
    threadDetails: resolve(msg("Thread details")),
    noThreads: resolve(msg("No threads yet.")),
    more: resolve(msg("Show more")),
    needsYou: resolve(msg("Needs you")),
    openLane: resolve(msg({ context: "thread lane" })`Open`),
    done: resolve(msg({ context: "thread lane" })`Done`),
    usagePending: resolve(msg("Usage loads in the background.")),
    whatsApp: resolve(msg("WhatsApp")),
    whatsAppChats: resolve(msg("WhatsApp chats")),
    projectSettings: resolve(msg("Project settings")),
    showUsage: resolve(msg("Show tokens and cost")),
    unread: resolve(msg("Unread")),
    planReady: resolve(msg("Plan ready")),
    guestWaiting: resolve(msg("Guest messages waiting")),
    openPullRequest: resolve(msg("Open pull request")),
    linkedIssue: resolve(msg("Linked issue")),
    organizeTopics: resolve(msg("Organize into topics")),
    organizingTopics: resolve(msg("Organizing topics…")),
    expandAllTopics: resolve(msg("Expand all topics")),
    collapseAllTopics: resolve(msg("Collapse all topics")),
    moveToTopic: resolve(msg("Move to topic…")),
    renameTopic: resolve(msg("Rename topic")),
    topicName: resolve(msg("Topic name")),
    newTopic: resolve(msg("New topic")),
    moveThread: resolve(msg({ context: "verb, change a thread's topic" })`Move`),
    moveThreadLabel: resolve(
      msg({
        context: "accessible name for moving one named thread",
      })`Move to topic… ${{ title: "{title}" }}`,
    ),
    moveToTopicLabel: resolve(
      msg({
        context: "accessible name, move the thread into this topic",
      })`Move to ${{ topic: "{topic}" }}`,
    ),
    renameTopicLabel: resolve(
      msg({
        context: "accessible name for renaming one topic",
      })`Rename topic ${{ topic: "{topic}" }}`,
    ),
    threadDetailsLabel: resolve(
      msg({
        context: "accessible name for the thread details disclosure",
      })`Thread details · ${{ title: "{title}" }}`,
    ),
    topicNameInvalid: resolve(
      msg`Enter a topic name of up to ${{ count: THREAD_TOPIC_MAX_LENGTH }} characters on one line.`,
    ),
    rename: resolve(msg({ context: "verb, change a topic name" })`Rename`),
    cancel: resolve(msg("Cancel")),
    sinceLastVisit: resolve(msg("Since your last visit")),
    finishedSince: resolve(msg({ context: "threads finished since the last visit" })`Finished`),
    waitingOnYou: resolve(msg("Waiting on you")),
    newSince: resolve(msg({ context: "threads that changed since the last visit" })`Updated`),
    updatedSinceVisit: resolve(msg({ context: "thread changed since the last visit" })`Updated`),
    health: resolve(msg("Health")),
    notChecked: resolve(msg("Not checked")),
    messages: resolve(msg("Messages")),
    messagesPerDay: resolve(msg("Messages per day")),
    tokensWord: resolve(msg("tokens")),
    partialWord: resolve(msg({ context: "cost" })`partial`),
    openWord: resolve(msg({ context: "count of open threads" })`open`),
    settledWord: resolve(msg({ context: "count of settled threads" })`settled`),
    notLoaded: resolve(msg("Not loaded")),
    moreNotLoaded: resolve(msg("more not loaded")),
    automations: resolve(msg("Automations")),
    watcherOn: resolve(msg("Watcher on")),
    watcherOff: resolve(msg("Watcher off")),
    automationIdle: resolve(msg("Idle")),
    automationBuilding: resolve(msg("Building")),
    automationFailed: resolve(msg("Failed")),
    lastBuilt: resolve(msg("Last built")),
    lastTried: resolve(msg("Last tried")),
    plusFlavor: resolve(msg("Plus")),
    liteFlavor: resolve(msg("Lite")),
    installedWord: resolve(msg("installed")),
    notInstalled: resolve(msg("not installed")),
    signing: resolve(msg("Signing")),
    noSigningKey: resolve(msg("No signing key")),
    openAutomationFolder: resolve(
      msg({ context: "accessible name" })`Open folder · ${{ title: "{title}" }}`,
    ),
    links: resolve(msg("Links")),
    projectFileInvalid: resolve(msg("t3.json is invalid")),
    scripts: resolve(msg("Project scripts")),
    running: resolve(msg({ context: "active agent threads count" })`Running`),
    openPullRequests: resolve(msg("Open PRs")),
    settled7d: resolve(msg("7d settled")),
    tasks: resolve(msg({ context: "project beads tasks tab" })`Tasks`),
    openOnly: resolve(msg("Open only")),
    showAll: resolve(msg("Show all")),
    newThread: resolve(msg("New thread")),
    scriptsAndHistory: resolve(msg("Scripts & history")),
    details: resolve(msg({ context: "collapsible project details section" })`Details`),
    clearFilter: resolve(msg("Clear filter")),
    nothingWaiting: resolve(msg("Nothing waiting on you.")),
    nothingRunning: resolve(msg("Nothing running right now.")),
    noOpenPullRequests: resolve(msg("No open pull requests.")),
    noOpenTopics: resolve(msg("All topics are settled.")),
    reviewTasks: resolve(msg("Review waiting tasks")),
    checksPassing: resolve(msg("Checks passing")),
    checksFailing: resolve(msg("Checks failing")),
    checksPending: resolve(msg("Checks running")),
    dirtyFiles: resolve(msg("uncommitted")),
    worktreesWord: resolve(msg("worktrees")),
  };
}

export type ProjectDashboardLabels = ReturnType<typeof projectDashboardLabels>;

/** A live state worth naming on a thread row; null for archived, open or unmarked threads. */
export function stateWord(mark: ProjectThreadMark | undefined, labels: ProjectDashboardLabels) {
  switch (mark?.state) {
    case "approval":
      return labels.approval;
    case "input":
      return labels.input;
    case "working":
      return labels.working;
    case "settled":
      return labels.settled;
    default:
      return null;
  }
}

export function noteWord(note: ProjectThreadMark["note"], labels: ProjectDashboardLabels) {
  switch (note) {
    case "plan":
      return labels.planReady;
    case "guest":
      return labels.guestWaiting;
    case "pullRequest":
      return labels.openPullRequest;
    case "issue":
      return labels.linkedIssue;
    default:
      return null;
  }
}

export function laneWord(lane: ProjectThreadLane, labels: ProjectDashboardLabels) {
  switch (lane) {
    case "needsYou":
      return labels.needsYou;
    case "working":
      return labels.working;
    case "done":
      return labels.done;
    case "open":
      return labels.openLane;
  }
}

/** Counted labels; clients resolve them per item and hand the strings to the page. */
export function projectCountLabels(resolve: M) {
  return {
    threads: (count: number) =>
      resolve(
        msg`${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}`,
      ),
    needsYou: (count: number) =>
      resolve(
        msg`${plural(
          { count },
          { one: part`${{ count }} needs you`, other: part`${{ count }} need you` },
        )}`,
      ),
    activeNow: (count: number) =>
      resolve(
        msg`${plural(
          { count },
          { one: part`${{ count }} active now`, other: part`${{ count }} active now` },
        )}`,
      ),
    standing: (count: number) =>
      resolve(
        msg`${plural(
          { count },
          { one: part`${{ count }} in Operations`, other: part`${{ count }} in Operations` },
        )}`,
      ),
    standingOn: (count: number, machine: string) =>
      resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} in Operations on ${{ machine }}`,
            other: part`${{ count }} in Operations on ${{ machine }}`,
          },
        )}`,
      ),
    unread: (count: number) =>
      resolve(
        msg`${plural(
          { count },
          { one: part`${{ count }} unread message`, other: part`${{ count }} unread messages` },
        )}`,
      ),
    worktrees: (count: number) =>
      resolve(
        msg`${plural(
          { count },
          { one: part`${{ count }} worktree`, other: part`${{ count }} worktrees` },
        )}`,
      ),
    tasksWaiting: (count: number) =>
      resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} task waiting on you`,
            other: part`${{ count }} tasks waiting on you`,
          },
        )}`,
      ),
    watchdogsOn: (count: number) =>
      resolve(
        msg`${plural(
          { count },
          { one: part`${{ count }} schedule active`, other: part`${{ count }} schedules active` },
        )}`,
      ),
    openCount: (count: number) => resolve(msg`${{ count }} open`),
  };
}

/** The longest name `ThreadTopic` in contracts accepts: a 64-character tag minus `topic:`. */
export const THREAD_TOPIC_MAX_LENGTH = 64 - THREAD_TOPIC_TAG_PREFIX.length;

/** A typed topic name, trimmed, or null when the server would reject it. */
export function threadTopicInput(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  return name && name.length <= THREAD_TOPIC_MAX_LENGTH && !/\p{Cc}/u.test(name) ? name : null;
}

/** Whether a project link may open: http and https only, never script or file schemes. */
export function isProjectLinkUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Wraps user text in Unicode first-strong isolates, so a Hebrew title inside an English
 * accessible name (or the reverse) keeps its own direction and leaves the words around it alone.
 */
export const isolateText = (text: string) => `\u2068${text}\u2069`;

/** Substitute one slot of user text in a label resolved before the value was known. */
export function fillLabel(template: string, token: string, value: string) {
  return template.replaceAll(token, () => isolateText(value));
}
