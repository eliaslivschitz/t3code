import * as DateTime from "effect/DateTime";
import { msg, type M } from "gt-i18n";
import type { ThreadStructure } from "./state/models.ts";
import type { ThreadHistoryMeta } from "./state/threadHistoryMerge.ts";

export function overviewCopy(m: M) {
  return {
    title: m(msg`Thread overview`),
    partial: m(msg`Only loaded activity is shown`),
    load: m(msg`Load more`),
    search: m(msg`Search`),
    empty: m(msg`No results`),
    more: m(msg`Show more`),
    retry: m(msg`Try again`),
    draft: m(msg`Draft a request for the agent`),
    add: m(msg`Add to draft`),
    less: m(msg`Show less`),
    actions: [
      {
        id: "summary",
        label: m(msg`Visual summary`),
        prompt:
          "Show the goal, timeline, before and intended after diagrams, verified progress, blockers and approvals. Use visuals only where they make decisions clearer.",
      },
      {
        id: "next",
        label: m(msg`Next steps`),
        prompt:
          "Map dependencies and prioritize next steps. Separate work that can proceed now from decisions and blockers. Include acceptance checks and relevant linked Beads.",
      },
      {
        id: "review",
        label: m(msg`Requirements review`),
        prompt:
          "Compare my original requests and corrections against implementation and tests. Map each requirement to evidence, gaps and conflicts.",
      },
      {
        id: "research",
        label: m(msg`Research`),
        prompt:
          "Research the most important unresolved question. Compare alternatives, cite primary sources and recommend one with tradeoffs.",
      },
      {
        id: "skill",
        label: m(msg`Create a Skill`),
        prompt:
          "Build a complete reusable SKILL.md with precise triggers, required context, procedure, decision rules, checks and an example.",
      },
      {
        id: "workflow",
        label: m(msg`Create a Workflow`),
        prompt:
          "Build a reusable T3 Code workflow in the supported workflow format. Use the workflow authoring guidance. Define parameters, dependencies, steps, branches, approval points, recovery, outputs and verification.",
      },
      {
        id: "decisions",
        label: m(msg`Decision log`),
        prompt:
          "Reconstruct key decisions, alternatives, rationale, tradeoffs and later reversals. Distinguish proposals from confirmed decisions.",
      },
      {
        id: "handoff",
        label: m(msg`Handoff`),
        prompt:
          "Prepare a concise handoff for a fresh agent with current state, constraints, verified results, open Beads, unresolved questions and the first safe next action.",
      },
      {
        id: "tests",
        label: m(msg`Test plan`),
        prompt:
          "Create a prioritized verification plan tied to requirements, including edge cases, failure paths and expected results. Mark what is already verified.",
      },
      {
        id: "risks",
        label: m(msg`Risk review`),
        prompt:
          "Identify likely failure modes and assumptions. Rank by impact and likelihood, cite evidence, and suggest mitigations and rollback criteria.",
      },
    ],
  };
}

export function toggleOverviewAction(selected: readonly string[], id: string) {
  return selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id];
}

export function overviewDraft(
  current: string,
  selected: readonly string[],
  actions: ReturnType<typeof overviewCopy>["actions"],
) {
  const chosen = actions.filter((action) => selected.includes(action.id));
  if (!chosen.length) return current;
  const reusable = chosen.some((action) => action.id === "skill" || action.id === "workflow");
  const report = chosen.some((action) => action.id !== "skill" && action.id !== "workflow");
  const request = [
    "Review the full thread, including my earlier messages and corrections. Respond in the language I used. Address the following in one response without repeating shared material.",
    chosen.map((action) => "- " + action.prompt).join("\n"),
    report
      ? "Read the thread page first with thread_page_read. For a new layout request a matching template, then check the page with html_preview at narrow and wide widths. Present the analysis using thread_page_update. Cite relevant messages or files, flag missing context and separate evidence from inference."
      : "",
    reusable
      ? "Reconstruct what actually worked, including corrections, decision criteria and quality preferences. Extract only transferable steps. Replace project names, people, paths, filenames, IDs and one-off values with meaningful inputs or discovery rules. Omit incidental details, secrets and dead ends. Keep any thread-specific evidence outside the reusable artifacts. Validate each artifact against a different hypothetical project and create the complete, ready-to-use files using the available authoring tools. If file creation is unavailable, return the full file contents. Do not run the generated automation."
      : "",
    reusable ? "Limit changes to the requested reusable artifacts." : "Do not modify the project.",
  ]
    .filter(Boolean)
    .join("\n\n");
  return current.includes(request) ? current : [current, request].filter(Boolean).join("\n\n");
}

type Row = {
  id?: string;
  text: string;
  detail?: string | undefined;
  count?: number;
  done?: boolean;
  running?: boolean;
};
function ranked(entries: Map<string, string[]>): Row[] {
  return Array.from(entries, ([text, events]) => ({
    text,
    count: events.length,
    detail: events.join("\n"),
  })).sort((a, b) => b.count - a.count);
}
function record(entries: Map<string, string[]>, key: string, event: string) {
  const events = entries.get(key);
  if (events) events.push(event);
  else entries.set(key, [event]);
}

export function threadOverview(thread: ThreadStructure, m: M, locale: string | undefined) {
  const messages: Row[] = [];
  const tasks: Row[] = [];
  const waiting: Row[] = [];
  const failures: Row[] = [];
  const tools = new Map<string, string[]>();
  const files = new Map<string, string[]>();
  const skills = new Map<string, string[]>();
  const pending = new Set(
    thread.runtimeRequests.filter((r) => r.status === "pending").map((r) => r.id),
  );
  const plans = new Map<
    string,
    Extract<ThreadStructure["turnItems"][number], { type: "todo_list" }>
  >();
  const byId = new Map(thread.messages.map((message) => [message.id, message]));
  const anchors: string[] = [];
  const format = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
  for (const { item, sourceItemId } of thread.visibleTurnItems) {
    if (item.deferredWork) anchors.push(sourceItemId);
    if (item.type === "assistant_message" || item.type === "reasoning") continue;
    const date = DateTime.toEpochMillis(item.startedAt ?? item.updatedAt);
    const stamp = format.format(date);
    if (item.type === "user_message") {
      const message = byId.get(item.messageId);
      if (
        (message && message.createdBy !== "user") ||
        item.scheduledTaskId ||
        item.senderThreadId ||
        item.linkedSender ||
        item.idleCompaction ||
        item.workflowScript ||
        message?.delegatedCompletion ||
        message?.notification
      )
        continue;
      messages.push({
        id: item.messageId,
        text: [message?.text || item.text, ...item.attachments.map((a) => a.name)]
          .filter(Boolean)
          .join("\n"),
        detail: stamp,
      });
      continue;
    }
    if (item.type === "todo_list") plans.set(item.planId, item);
    if (item.type === "approval_request" && pending.has(item.requestId))
      waiting.push({
        id: item.requestId,
        text: item.prompt ?? item.reason ?? item.title ?? item.requestKind,
        detail: stamp,
      });
    if (item.type === "user_input_request" && pending.has(item.requestId))
      for (const q of item.questions)
        waiting.push({ id: item.requestId + ":" + q.id, text: q.question, detail: stamp });
    const name =
      item.type === "dynamic_tool"
        ? (item.toolName ?? item.title ?? item.type)
        : item.type === "command_execution" ||
            item.type === "file_change" ||
            item.type === "file_search" ||
            item.type === "web_search" ||
            item.type === "subagent"
          ? item.type
          : null;
    if (!name) continue;
    const description =
      item.type === "command_execution"
        ? item.input
        : item.type === "file_change"
          ? item.fileName
          : item.title;
    const failed =
      item.status === "failed" ||
      (item.type === "command_execution" &&
        (item.outputIndicatesFailure || (item.exitCode ?? 0) !== 0));
    const event = [
      stamp,
      failed ? "✕" : item.status === "completed" ? "✓" : item.status,
      description === name ? null : description,
    ]
      .filter(Boolean)
      .join(" · ");
    record(tools, name, event);
    if (failed) failures.push({ id: sourceItemId, text: description || name, detail: stamp });
    if (item.type === "file_change" && !failed) {
      const paths = item.changes?.length
        ? item.changes.map((change) => change.path)
        : [item.fileName];
      for (const path of new Set(paths)) record(files, path, stamp);
    }
    if (item.type === "command_execution" || item.type === "dynamic_tool") {
      const input = item.input;
      const args = typeof input === "object" && input !== null ? input : null;
      if (
        /(?:^|[._:])skill$/i.test(name) &&
        args &&
        "skill" in args &&
        typeof args.skill === "string"
      )
        record(skills, args.skill, event);
      const path =
        typeof input === "string"
          ? input
          : args && "file_path" in args
            ? args.file_path
            : args && "path" in args
              ? args.path
              : null;
      if (typeof path === "string")
        for (const match of path.matchAll(/([^\\/\s"']+)[\\/]SKILL\.md\b/gi))
          if (match[1]) record(skills, match[1], event);
    }
  }
  for (const plan of Array.from(plans.values()).reverse())
    for (const step of plan.steps)
      tasks.push({
        id: plan.planId + ":" + step.id,
        text: step.text,
        done: step.status === "completed",
        running: step.status === "running",
        detail: format.format(DateTime.toEpochMillis(plan.startedAt ?? plan.updatedAt)),
      });
  tasks.sort((a, b) => Number(b.running) - Number(a.running) || Number(a.done) - Number(b.done));
  const done = tasks.filter((task) => task.done).length;
  const sections = [
    { id: "waiting", label: m(msg`Needs input`), rows: waiting },
    { id: "tasks", label: m(msg`Tasks`), rows: tasks },
    { id: "messages", label: m(msg`My messages`), rows: messages.reverse() },
    { id: "tools", label: m(msg`Tools`), rows: ranked(tools) },
    { id: "skills", label: m(msg`Skill references`), rows: ranked(skills) },
    { id: "files", label: m(msg`Files`), rows: ranked(files) },
    { id: "failures", label: m(msg`Failed actions`), rows: failures.reverse() },
  ] as const;
  return {
    anchors,
    sections,
    done,
    previews: sections.slice(0, 3).filter((s) => s.rows.length),
    links: sections.slice(3).filter((s) => s.rows.length),
  };
}

export function overviewPage(
  data: ReturnType<typeof threadOverview>,
  id: string,
  search: string,
  limit: number,
) {
  const section = data.sections.find((s) => s.id === id) ?? data.sections[0];
  const query = search.trim().toLowerCase();
  const rows = query
    ? section.rows.filter(
        (row) =>
          row.text.toLowerCase().includes(query) || row.detail?.toLowerCase().includes(query),
      )
    : section.rows;
  return {
    section,
    rows: id
      ? rows.slice(0, limit).map((row) => ({
          ...row,
          key: section.id + ":" + (row.id ?? row.text),
        }))
      : [],
    more: rows.length > limit,
  };
}

export function overviewHistory(history: ThreadHistoryMeta, anchors: readonly string[]) {
  const gap = history.gaps?.[0];
  if (gap) return [{ gapSeamItemId: gap.seamItemId }];
  if (history.hasMoreHistory) return [{}];
  return anchors.slice(0, 4).map((workAnchorId) => ({ workAnchorId }));
}
