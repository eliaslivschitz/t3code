import { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_GATE_TIMEOUT_SECONDS,
  DEFAULT_SCHEDULED_TASK_AFTER_RUN,
  reportedScheduledRunStatus,
  scheduledTaskThreadMode,
  ScheduledTaskUpsertInput,
  type ScheduledTask,
} from "@t3tools/contracts/scheduledTask";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { applyChanges, equalJson } from "./changes.ts";
import {
  Changes,
  command,
  configOf,
  defaultModel,
  first,
  follow,
  Paths,
  valueOf,
} from "./coreHandlers.ts";
import type { StudioChange, StudioValues } from "./coreProtocol.ts";
import {
  StudioError,
  type OpHandlers,
  type StudioCall,
  type StudioHost,
  type TopicHandlers,
} from "./host.ts";
import type { Json } from "./protocol.ts";
import type { StudioTaskOps, StudioTaskTopics } from "./tasksProtocol.ts";

const upsertInput = Schema.decodeUnknownSync(ScheduledTaskUpsertInput);

type Schedule = ScheduledTask["schedule"];
type Where = Pick<StudioCall, "host" | "environmentId">;

const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as Json;
const isWebhook = (schedule: Json): schedule is { readonly [key: string]: Json } =>
  schedule !== null &&
  typeof schedule === "object" &&
  !Array.isArray(schedule) &&
  "type" in schedule &&
  schedule.type === "webhook";

const shownSchedule = (schedule: Schedule) => {
  if (schedule.type !== "webhook") return schedule;
  const { signature, ...rest } = schedule;
  return { ...rest, signed: signature !== null };
};
/** Everything of a task that a person edits. The page never sees another part of it. */
const fieldsOf = (task: ScheduledTask) => ({
  title: plain(task.title),
  prompt: plain(task.prompt),
  enabled: plain(task.enabled),
  schedule: plain(shownSchedule(task.schedule)),
  gateScript: plain(task.gateScript ?? null),
  gateTimeoutSeconds: plain(task.gateTimeoutSeconds ?? DEFAULT_GATE_TIMEOUT_SECONDS),
  afterRun: plain(task.afterRun ?? DEFAULT_SCHEDULED_TASK_AFTER_RUN),
  projectId: plain(task.projectId),
  threadId: plain(task.threadId),
  threadMode: plain(scheduledTaskThreadMode(task)),
  sendMode: plain(task.sendMode),
  modelSelection: plain(task.modelSelection),
  runtimeMode: plain(task.runtimeMode),
  interactionMode: plain(task.interactionMode),
  workspaceStrategy: plain(task.workspaceStrategy),
});
type Field = keyof ReturnType<typeof fieldsOf>;
const FIELDS: ReadonlySet<string> = new Set<Field>([
  "title",
  "prompt",
  "enabled",
  "schedule",
  "gateScript",
  "gateTimeoutSeconds",
  "afterRun",
  "projectId",
  "threadId",
  "threadMode",
  "sendMode",
  "modelSelection",
  "runtimeMode",
  "interactionMode",
  "workspaceStrategy",
]);
const isField = (name: string): name is Field => FIELDS.has(name);

/** What a schedule says beyond its own fields of long ago, which an older server drops unsaid. */
const NEWER = ["graceMinutes", "maxPerMinute", "maxWaiting"];
const newerOf = (schedule: Json | undefined): Json => {
  if (schedule === null || typeof schedule !== "object" || Array.isArray(schedule)) return null;
  const { dedupe, ...fields } = schedule as { readonly [key: string]: Json };
  return plain([
    ...NEWER.map((name) => fields[name] ?? null),
    (dedupe as { readonly replayDays?: Json } | undefined)?.replayDays ?? null,
  ]);
};

/** An id can hold dots, and the name of a field cannot. */
function partsOf(path: string) {
  const end = path.lastIndexOf("."),
    field = path.slice(end + 1);
  if (!path.startsWith("task.") || end <= 5 || !isField(field))
    throw new StudioError("unsupported", `The studio does not open ${path}`);
  return { id: path.slice(5, end), field };
}
const live = ({ host, environmentId }: Where) =>
  host.server.scheduledTasksLive({ environmentId, input: {} });

/** The schedule in the words of a save, which must neither drop nor touch the signature. */
function savedSchedule(next: Json, task: ScheduledTask | undefined) {
  if (!isWebhook(next)) return next;
  const now = task?.schedule.type === "webhook" ? task.schedule : undefined,
    { signed: _signed, dedupe, filters, ...rest } = next,
    same = (was: unknown, is: Json | undefined) => equalJson(plain(was ?? null), is ?? null);
  return {
    ...rest,
    // Without it the server would forget the signing secret for good.
    signature: now?.signature ?? null,
    // What is left out stays as it is, and an empty one clears it.
    ...(same(now?.dedupe, dedupe) ? {} : { dedupe: dedupe ?? {} }),
    ...(same(now?.filters, filters) ? {} : { filters: filters ?? [] }),
  };
}

async function saveTask(call: StudioCall, changes: readonly StudioChange[]): Promise<StudioValues> {
  const targets = changes.map(({ path }) => partsOf(path)),
    id = targets[0]?.id;
  if (id === undefined || targets.some((target) => target.id !== id))
    throw new StudioError("unsupported", "One save is about one task");
  const { host } = call,
    { tasks } = await first(call, live(call), valueOf),
    task = tasks.find((item) => item.id === id),
    saved: Readonly<Partial<Record<Field, Json>>> = task ? fieldsOf(task) : {},
    asked = (fields: Readonly<Partial<Record<Field, Json>>>): StudioValues =>
      Object.fromEntries(
        targets.map(({ field }, index) => [changes[index]!.path, fields[field] ?? null]),
      ),
    current = asked(saved),
    merged = applyChanges(current, changes);
  if (merged.conflicts)
    throw new StudioError("conflict", "Someone changed this meanwhile", current);
  const next = {
      ...saved,
      ...Object.fromEntries(
        targets.map(({ field }, index) => [field, merged.values[changes[index]!.path] ?? null]),
      ),
    } as Readonly<Record<Field, Json>>,
    changed = (field: Field) => !equalJson(saved[field] ?? null, next[field] ?? null),
    taskId = ScheduledTaskId.make(id);

  if ((next.title ?? null) === null) {
    if (task) await command(call, host.server.deleteScheduledTask, { id: taskId });
    return asked({});
  }
  const moved = [...FIELDS].filter((field) => isField(field) && changed(field));
  if (task && !moved.length) return current;
  if (task && moved.length === 1 && moved[0] === "enabled") {
    const done = await command(call, host.server.setScheduledTaskEnabled, {
      id: taskId,
      enabled: next.enabled === true,
    });
    return asked(fieldsOf(done.task));
  }

  const { threadId, threadMode, sendMode, gateScript } = next,
    able = configOf(call)?.environment.capabilities,
    newer =
      !equalJson(newerOf(saved.schedule), newerOf(next.schedule)) ||
      changed("gateTimeoutSeconds") ||
      changed("afterRun"),
    once = !isWebhook(next.schedule) && (next.schedule as { type?: Json } | null)?.type === "once";
  // An older server refuses the first and quietly drops the others.
  if (
    (once && !able?.oneTimeSchedules) ||
    (newer && !able?.studioSettings?.includes("tasks")) ||
    (changed("gateScript") && gateScript !== null && !able?.scheduledTaskGateScripts) ||
    (changed("sendMode") && sendMode !== "queue" && !able?.scheduledTaskSendMode) ||
    (changed("threadMode") &&
      threadMode !== (threadId === null ? "new_thread" : "continue") &&
      !able?.scheduledTaskThreadModes)
  )
    throw new StudioError("outdated", "That computer runs an older T3 Code without this option");
  let input: ScheduledTaskUpsertInput;
  try {
    input = upsertInput({
      id,
      ...(task ? { requireExisting: true } : {}),
      title: next.title,
      prompt: next.prompt,
      enabled: next.enabled,
      schedule: savedSchedule(next.schedule, task),
      projectId: next.projectId,
      threadId,
      ...(task?.threadId && threadId === null ? { unbindThread: true } : {}),
      ...(changed("threadMode") ? { threadMode } : {}),
      ...(changed("sendMode") ? { sendMode } : {}),
      ...(changed("gateScript") ? { gateScript } : {}),
      ...(changed("gateTimeoutSeconds") ? { gateTimeoutSeconds: next.gateTimeoutSeconds } : {}),
      ...(changed("afterRun") ? { afterRun: next.afterRun } : {}),
      workspaceStrategy: next.workspaceStrategy,
      modelSelection: next.modelSelection ?? (await defaultModel(call, next.projectId)),
      runtimeMode: next.runtimeMode,
      interactionMode: next.interactionMode,
      creationSource: task?.creationSource ?? (host.phone ? "mobile" : "web"),
    });
  } catch (error) {
    if (error instanceof StudioError) throw error;
    throw new StudioError("failed", error instanceof Error ? error.message : String(error));
  }
  const done = await command(call, host.server.upsertScheduledTask, input);
  return asked(fieldsOf(done.task));
}

const OneTask = Schema.Struct({ id: Schema.String });

export const taskOps: OpHandlers<StudioTaskOps> = {
  "tasks.save": { input: Changes, run: (call, { changes }) => saveTask(call, changes) },
  "tasks.run": {
    input: OneTask,
    run: async (call, { id }) => {
      const { task } = await command(call, call.host.server.runScheduledTaskNow, {
        id: ScheduledTaskId.make(id),
      });
      // A message that could not be sent still counts as a run that ended.
      if (task.lastRunStatus === "failed") throw new StudioError("failed", task.lastRunError ?? "");
      return null;
    },
  },
  "tasks.deliveries": {
    input: OneTask,
    run: async (call, { id }) => {
      const { host, environmentId } = call,
        atom = host.server.scheduledTaskWebhookDeliveries({
          environmentId,
          input: { id: ScheduledTaskId.make(id), acceptAnyOutcome: true },
        });
      // Nothing tells the app about a new request, so an answer from before says too little.
      host.registry.refresh(atom);
      const result = await first(call, atom, (now) =>
        now.waiting || AsyncResult.isInitial(now) ? null : now,
      );
      if (AsyncResult.isFailure(result)) throw result.cause;
      return result.value.deliveries.map((delivery) => ({
        id: delivery.id,
        at: delivery.receivedAt,
        outcome: delivery.outcome,
        error: delivery.error,
        waiting: delivery.pendingWindow === true,
        missing: delivery.missingFields,
      }));
    },
  },
};

const listAtom = (where: Where) =>
  Atom.make((get) => {
    const titles = new Map(
      get(where.host.threads.threadShellsAtom)
        .filter((t) => t.environmentId === where.environmentId && t.archivedAt === null)
        .map((thread) => [thread.id, thread.title]),
    );
    return valueOf(get(live(where)))?.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      on: task.enabled,
      request: task.schedule.type === "webhook",
      nextRunAt: task.nextRunAt,
      lastRunAt: task.lastRunAt,
      status: reportedScheduledRunStatus(task),
      error: task.lastRunError,
      runCount: task.runCount,
      threadId: task.threadId,
      threadTitle: (task.threadId !== null && titles.get(task.threadId)) || null,
      blocked: task.blockedByPolicy ?? null,
    }));
  });

export const taskTopics: TopicHandlers<StudioTaskTopics> = {
  tasks: {
    input: Paths,
    watch: ({ host, environmentId }, { paths }, emit) => {
      const targets = paths.map((path) => (path === "zone" ? undefined : partsOf(path)));
      return follow(host, live({ host, environmentId }), emit, (result) => {
        const list = valueOf(result);
        if (!list) return null;
        const fields = new Map(list.tasks.map((task) => [task.id as string, fieldsOf(task)]));
        return Object.fromEntries(
          paths.map((path, index) => {
            const target = targets[index];
            return [
              path,
              target ? (fields.get(target.id)?.[target.field] ?? null) : (list.timeZone ?? null),
            ];
          }),
        );
      });
    },
  },
  "tasks.list": {
    input: Schema.Null,
    watch: (call: Where & { readonly host: StudioHost }, _input, emit) =>
      follow(call.host, listAtom(call), emit, (tasks) => tasks),
  },
};
