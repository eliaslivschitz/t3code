import * as DateTime from "effect/DateTime";
import { msg, type M } from "gt-i18n";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { getQuestionAnswerHistory } from "./work-log/userInput.ts";
import {
  resolveThreadConnectionStatus,
  terminalRunStatus,
  type EnvironmentThreadShell,
  type ThreadStructure,
  type ThreadStructureTurnItem,
} from "./state/models.ts";
import {
  deriveThreadActivityRun,
  deriveThreadPendingBackgroundTasks,
  presentPendingBackgroundWork,
  presentProviderGoal,
  deriveProviderSubagentStatus,
} from "./state/threadExecution.ts";
import { linkedThreadActivityLabel } from "./state/threadStatus.ts";

export type WorkTone = "active" | "waiting" | "failed" | "done" | "neutral";
export interface WorkBranch {
  readonly id: string;
  readonly label: string;
  readonly text: string;
  readonly detail: string;
  readonly tone: WorkTone;
  readonly children: readonly WorkBranch[];
}
export type ThreadWorkTree = ReturnType<typeof threadWorkTree>;
type Run = ThreadStructure["runs"][number];
type Item = ThreadStructureTurnItem;
type TaskList = Extract<Item, { type: "todo_list" }>;

function branch(
  id: string,
  label: string,
  text: string,
  tone: WorkTone = "neutral",
  detail = "",
  children: readonly WorkBranch[] = [],
): WorkBranch {
  return { id, label, text, detail, tone, children };
}

function elapsed(runs: readonly Run[]) {
  const spans = runs
    .flatMap((run) =>
      run.startedAt && run.completedAt
        ? [
            {
              start: DateTime.toEpochMillis(run.startedAt),
              end: DateTime.toEpochMillis(run.completedAt),
            },
          ]
        : [],
    )
    .sort((a, b) => a.start - b.start);
  let end = 0,
    total = 0;
  for (const span of spans) {
    total += Math.max(0, span.end - Math.max(span.start, end));
    end = Math.max(end, span.end);
  }
  return total;
}

function runState(m: M, status: Run["status"] | "idle", ended = false): [string, WorkTone] {
  switch (status) {
    case "preparing":
    case "starting":
      return [m(msg`Starting`), "active"];
    case "running":
      return ended ? [m(msg`Finishing`), "neutral"] : [m(msg`Working`), "active"];
    case "queued":
      return [m(msg`Queued`), "waiting"];
    case "waiting":
      return [m(msg`Waiting`), "waiting"];
    case "failed":
      return [m(msg`Failed`), "failed"];
    case "cancelled":
      return [m(msg`Cancelled`), "neutral"];
    case "interrupted":
      return [m(msg`Interrupted`), "neutral"];
    case "rolled_back":
      return [m(msg`Rolled back`), "neutral"];
    case "completed":
      return [m(msg`Turn finished`), "neutral"];
    default:
      return [m(msg`Idle`), "neutral"];
  }
}

function fact(item: Item, m: M): [string, string] | null {
  switch (item.type) {
    case "command_execution":
      return [m(msg`Command`), item.description || item.title || m(msg`Command`)];
    case "file_change":
      return [
        m(msg`Files`),
        item.changes?.map((change) => change.path).join(", ") || item.fileName,
      ];
    case "dynamic_tool":
      return [m(msg`Tools`), item.title || item.toolName || m(msg`Action`)];
    case "file_search":
    case "web_search":
      return [m(msg`Search`), item.title || m(msg`Search`)];
    case "error":
      return [m(msg`Error`), item.failure.message];
    case "handoff":
      return [m(msg`Handoff`), item.title || item.toModel || item.toProviderInstanceId];
    case "checkpoint":
      return [m(msg`Checkpoint`), item.title || m(msg`Saved`)];
    case "run_interrupt_result":
      return [m(msg`Stopped`), item.message];
    case "compaction":
      return [
        m(msg`Context`),
        item.status === "completed"
          ? m(msg`Context compacted`)
          : item.status === "failed"
            ? m(msg`Context compaction failed`)
            : item.status === "running"
              ? m(msg`Compacting context`)
              : m(msg`Context compaction stopped`),
      ];
    case "subagent":
      return [m(msg`Agent`), item.title || item.progress || item.driver];
    default:
      return null;
  }
}

function itemState(item: Item, m: M, live: boolean): [string, WorkTone] {
  if (
    item.status === "failed" ||
    item.type === "error" ||
    (item.type === "command_execution" &&
      (item.outputIndicatesFailure || (item.exitCode ?? 0) !== 0))
  )
    return [m(msg`Failed`), "failed"];
  if (item.status === "completed") return [m(msg`Completed`), "done"];
  if (item.status === "interrupted" || item.status === "cancelled") return runState(m, item.status);
  if (!live) return [m(msg`Status unknown`), "neutral"];
  if (item.status === "pending") return [m(msg`Pending`), "waiting"];
  return runState(m, item.status);
}

export function threadWorkTree(
  thread: ThreadStructure,
  m: M,
  locale: string | undefined,
  partial: boolean,
  shell: EnvironmentThreadShell | null = null,
  cached = false,
) {
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
  const stamp = (at: DateTime.Utc) => date.format(DateTime.toEpochMillis(at));
  const run = deriveThreadActivityRun(thread);
  const native = run === null ? deriveProviderSubagentStatus(thread) : null;
  const background = presentPendingBackgroundWork(
    deriveThreadPendingBackgroundTasks(thread, shell),
    m,
  );
  const messages = new Map(thread.messages.map((x) => [x.id, x]));
  const pending = new Set(
    thread.runtimeRequests.filter((x) => x.status === "pending").map((x) => x.id),
  );
  const runs = new Map(thread.runs.map((r) => [r.id, r]));
  const requests: WorkBranch[] = [],
    input: WorkBranch[] = [],
    anchors: string[] = [],
    milestones: WorkBranch[] = [],
    actions: WorkBranch[] = [],
    agents: WorkBranch[] = [],
    boundaries: WorkBranch[] = [];

  const seen = new Set<string>();
  const children = new Map<string, WorkBranch[]>();
  const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" · ");
  const plans = new Map<string | undefined, TaskList>();
  let wait: WorkBranch | undefined;
  const decisions: WorkBranch[] = [];
  let latestBoundary: { source: string; rows: WorkBranch[] } | undefined;
  const logUpdate = (update: WorkBranch, source: string) => {
    milestones.push(update);
    if (latestBoundary?.source === source) {
      latestBoundary.rows.push(update);
      latestBoundary = undefined;
    }
  };
  for (const { item, sourceItemId, sourceThreadId } of thread.visibleTurnItems) {
    const id = sourceThreadId + "/" + sourceItemId;
    if (seen.has(id)) continue;
    seen.add(id);
    if (item.deferredWork) anchors.push(sourceItemId);
    if (item.type === "reasoning") continue;
    const at =
      item.completedAt ??
      item.startedAt ??
      (item.type === "assistant_message"
        ? messages.get(item.messageId)?.createdAt
        : item.updatedAt);
    const when = at ? stamp(at) : "";
    if (item.type === "user_message") {
      const message = messages.get(item.messageId);
      if (
        (message?.createdBy ?? item.createdBy) !== "user" ||
        item.scheduledTaskId ||
        item.senderThreadId ||
        item.linkedSender ||
        item.idleCompaction ||
        item.workflowScript ||
        message?.delegatedCompletion ||
        message?.notification
      )
        continue;
      const text = message?.text || item.text || item.attachments.map((a) => a.name).join(", ");
      if (text) requests.push(branch(id, m(msg`Request`), text, "neutral", when));
      continue;
    }
    if (item.type === "approval_request" && pending.has(item.requestId)) {
      input.push(
        branch(
          id,
          m(msg`Approval`),
          item.prompt || item.reason || item.title || item.requestKind,
          "waiting",
          when,
        ),
      );
      continue;
    }
    if (item.type === "user_input_request" && pending.has(item.requestId)) {
      for (const q of item.questions)
        input.push(branch(id + "/" + q.id, m(msg`Input`), q.question, "waiting", when));
      continue;
    }
    if (item.type === "user_input_request" && item.questionAnswer) {
      const answer = getQuestionAnswerHistory(item.questionAnswer, item.questions, m);
      for (const entry of answer.entries) {
        const value = entry.text || entry.attachments.map((file) => file.name).join(", ");
        if (!value) continue;
        const decision = branch(
          id + "/" + entry.id,
          entry.question ?? m(msg`Input`),
          value,
          "neutral",
          join(item.answeredBy ? item.answeredBy.title || m(msg`Agent`) : undefined, when),
        );
        decisions.push(decision);
        logUpdate(decision, sourceThreadId);
      }
      continue;
    }
    if (item.type === "todo_list") {
      plans.set(requests.at(-1)?.id, item);
      if (item.explanation) {
        const note = branch(id, m(msg`Plan update`), item.explanation, "neutral", when);
        decisions.push(note);
        logUpdate(note, sourceThreadId);
      }
      continue;
    }
    if (item.type === "proposed_plan" && !item.streaming) {
      logUpdate(branch(id, m(msg`Plan`), item.markdown, "neutral", when), sourceThreadId);
      continue;
    }
    if (item.type === "assistant_message") {
      const message = messages.get(item.messageId);
      if (
        !item.streaming &&
        message?.role === "assistant" &&
        !message.streaming &&
        message.text.trim()
      ) {
        logUpdate(branch(id, m(msg`Agent`), message.text, "neutral", when), sourceThreadId);
      }
      continue;
    }
    const info = fact(item, m);
    if (!info) continue;
    const owner = item.runId ? runs.get(item.runId) : undefined;
    const [state, tone] = itemState(item, m, !!owner && !terminalRunStatus(owner.status));
    const event = branch(id, info[0], info[1], tone, join(state, when));
    if (
      item.type === "dynamic_tool" &&
      item.runId === run?.runId &&
      (tone === "active" || tone === "waiting")
    ) {
      const tool = resolveT3McpToolId(item.toolName);
      const args = item.input;
      if (
        tool === "t3_thread_wait" ||
        (tool === "delegate_task" &&
          args &&
          typeof args === "object" &&
          "mode" in args &&
          args.mode === "wait")
      ) {
        const target =
          args &&
          typeof args === "object" &&
          "threadId" in args &&
          typeof args.threadId === "string"
            ? args.threadId
            : undefined;
        wait = branch(
          id,
          m(msg`Waiting on a thread`),
          item.title || target || info[1],
          "waiting",
          when,
        );
      }
    }
    if (
      item.type === "compaction" ||
      item.type === "handoff" ||
      item.type === "run_interrupt_result"
    ) {
      const prior = milestones.at(-1);
      const rows = prior?.id.startsWith(sourceThreadId + "/") ? [prior] : [];
      boundaries.push(branch(id, info[0], info[1], tone, join(state, when), rows));
      latestBoundary = { source: sourceThreadId, rows };
      continue;
    }
    if (item.type === "subagent") {
      const infoRows: WorkBranch[] = [];
      if (item.result)
        infoRows.push(branch(id + "/result", m(msg`Result`), item.result, tone, when));
      else if (item.progress && item.progress !== event.text)
        infoRows.push(branch(id + "/progress", m(msg`Progress`), item.progress, tone, when));
      children.set(sourceThreadId + "/" + item.id, infoRows);
      agents.push({ ...event, children: infoRows });
      continue;
    }
    const parent = item.parentItemId
      ? children.get(sourceThreadId + "/" + item.parentItemId)
      : undefined;
    if (parent) parent.push(event);
    else actions.push(event);
  }

  const branches: WorkBranch[] = [];
  const incomplete = partial || anchors.length > 0;
  const [runLabel, runTone] = runState(m, run?.status ?? "idle", run?.turnEnded);
  let status = runLabel,
    tone: WorkTone = runTone;
  const needsInput =
    pending.size > 0 ||
    shell?.hasPendingApprovals ||
    shell?.hasPendingUserInput ||
    shell?.pendingSubagentRequest ||
    background?.items.some((i) => i.needsUserAction);
  const activeAgents = agents.filter((a) => a.tone === "active" || a.tone === "waiting");
  if (needsInput) {
    status = m(msg`Waiting for you`);
    tone = "waiting";
  } else if (shell?.remoteWork === "waiting" || shell?.blockedOnThreadWait || wait) {
    status = m(msg`Waiting on a thread`);
    tone = "waiting";
  } else if (background && runTone !== "active") {
    status = background.title;
    tone = background.waiting ? "waiting" : "active";
  } else if (shell?.remoteWork === "working" || native?.status === "running") {
    status = m(msg`Working`);
    tone = "active";
  }
  const lastKnown =
    cached ||
    shell?.remoteWork === "cached" ||
    (shell !== null && resolveThreadConnectionStatus(shell) !== null);
  if (lastKnown) {
    status = m(msg`Last known state`);
    tone = "neutral";
  }
  const latest = requests.at(-1);
  if (input.length) branches.push(...input);
  if (background)
    branches.push(
      branch(
        "background",
        m(msg`Background tasks`),
        background.title,
        background.waiting ? "waiting" : "active",
        "",
        background.items.map((w) =>
          branch(
            "bg/" + w.taskId,
            m(msg`Action`),
            w.label,
            w.needsUserAction ? "waiting" : "active",
          ),
        ),
      ),
    );
  const goal =
    shell?.goal ??
    thread.providerThreads.find((t) => t.id === thread.thread.activeProviderThreadId)?.goal;
  if (goal) {
    const view = presentProviderGoal(goal, runTone === "active", m, locale);
    branches.push(
      branch(
        "goal",
        view.title,
        view.objective,
        goal.status === "complete" ? "done" : goal.status === "blocked" ? "waiting" : "neutral",
        view.usage ?? "",
      ),
    );
  }
  function planBranch(plan: TaskList, historical: boolean) {
    const live = !historical && runTone === "active" && plan.runId === run?.runId;
    const tasks = plan.steps.map((step, i) =>
      branch(
        plan.planId + "/" + step.id,
        String(i + 1),
        step.text,
        step.status === "completed"
          ? "done"
          : step.status === "running" && live
            ? "active"
            : "neutral",
        step.status === "completed"
          ? m(msg`Completed`)
          : historical
            ? ""
            : step.status === "running" && live
              ? m(msg`In progress`)
              : m(msg`Pending`),
      ),
    );
    const current = tasks.find((t) => t.tone === "active") ?? tasks.find((t) => t.tone !== "done");
    const count = tasks.filter((t) => t.tone === "done").length;
    return branch(
      "plan/" + plan.planId,
      current && !historical ? m(msg`Next steps`) : m(msg`Plan`),
      current ? current.label + ". " + current.text : plan.explanation || m(msg`Completed`),
      historical ? "neutral" : (current?.tone ?? "done"),
      join(count + " / " + tasks.length, stamp(plan.updatedAt)),
      tasks,
    );
  }
  if (latest) {
    const prior = requests
      .slice(0, -1)
      .reverse()
      .map((request) => {
        const previous = plans.get(request.id);
        return previous ? { ...request, children: [planBranch(previous, true)] } : request;
      });
    const earlier = plans.get(undefined);
    if (earlier) prior.push(planBranch(earlier, true));
    branches.push({
      ...latest,
      label: prior.length ? m(msg`Latest request`) : m(msg`Request`),
      children: prior,
    });
  }
  const currentPlan = plans.get(latest?.id);
  if (currentPlan) branches.push(planBranch(currentPlan, false));
  const latestFact = actions.at(-1);

  function group(id: string, label: string, rows: WorkBranch[]) {
    const head = rows.at(-1);
    if (head)
      branches.push(
        branch(
          id,
          label,
          head.text,
          head.tone,
          join(head.label, head.detail),
          rows.slice(0, -1).reverse(),
        ),
      );
  }
  if (agents.length) {
    const lead = activeAgents.at(-1) ?? agents.at(-1);
    if (lead)
      branches.push(
        branch(
          "agents",
          m(msg`Subagents`),
          lead.text,
          lead.tone,
          lead.detail,
          [...agents].reverse(),
        ),
      );
  }
  group("decisions", m(msg`Decision log`), decisions);
  const decisionIds = new Set(decisions.map((d) => d.id));
  group(
    "updates",
    m(msg`Updates`),
    milestones.filter((note) => !decisionIds.has(note.id)),
  );
  group("actions", m(msg`Activity history`), actions);
  const failures = actions.filter((a) => a.tone === "failed");
  if (failures.length && failures.at(-1) !== latestFact)
    group("errors", m(msg`Failed actions`), failures);
  const boundary = boundaries.at(-1);
  if (boundary)
    branches.push(
      branch(
        "resume",
        m(msg`History`),
        boundary.text,
        boundary.tone,
        boundary.detail,
        [...boundaries].reverse(),
      ),
    );
  const detailLabel =
    (shell?.remoteWork || shell?.blockedOnThreadWait) && (!run || run.status === "completed")
      ? linkedThreadActivityLabel(shell, m)
      : runLabel;
  const detail = join(
    detailLabel && status !== detailLabel && (lastKnown || runTone !== "active")
      ? detailLabel
      : undefined,
    needsInput
      ? input[0]?.text
      : wait
        ? join(wait.text, wait.detail)
        : background?.title !== status
          ? background?.title
          : undefined,
    runTone === "active" && !needsInput && !lastKnown && !wait && !shell?.blockedOnThreadWait
      ? activeAgents.at(-1)?.text || latestFact?.label
      : undefined,
    incomplete ? m(msg`Only loaded activity is shown`) : undefined,
  );
  const duration = elapsed(thread.runs);
  return {
    title: m(msg`Work tree`),
    status,
    tone,
    detail,
    stats: join(
      stamp(thread.thread.createdAt),
      duration > 0 ? formatDuration(duration, m) : undefined,
    ),
    method: m(
      msg`Thread start and time in finished runs. Overlapping time counts once. Cost unavailable here.`,
    ),
    branches,
    anchors,
    more: m(msg`Show more`),
    less: m(msg`Show less`),
  };
}
