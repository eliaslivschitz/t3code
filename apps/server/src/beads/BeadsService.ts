// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-date -- supervises one `bd serve` child per project and calls its loopback HTTP API.
import * as NodeChildProcess from "node:child_process";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import {
  MessageId,
  ThreadId,
  TrimmedNonEmptyString,
  type ProjectId,
} from "@t3tools/contracts/baseSchemas";
import {
  BEADS_MESSAGE_KEY,
  BEADS_OWNER_CLOSES_LABEL,
  BEADS_THREAD_KEY,
  BEADS_WAITING_OWNER_LABEL,
  type BeadsBranchLink,
  BeadsError,
  type BeadsIssueBrief,
  type BeadsOwnerActionInput,
  type BeadsProjectStatus,
  type BeadsProjectSummary,
  type BeadsProjectTasks,
  type BeadsSettings,
  type BeadsState,
  type BeadsStatus,
  type BeadsTask,
  type BeadsThreadIssue,
  DEFAULT_BEADS_SETTINGS,
} from "@t3tools/contracts/beads";
import {
  ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveEffectiveMagicComposerForScope } from "@t3tools/shared/magicComposer";
import {
  backgroundWorkHoldsCompletion,
  backgroundWorkNeedsUserAction,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { windowsPowerShellPath, windowsSystem32Path } from "@t3tools/shared/windowsSystem";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Semaphore from "effect/Semaphore";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  beadsChildPath,
  type BeadsMode,
  findDolt,
  readBeadsMode,
  readProxyPid,
  resolveBeadsBinary,
} from "./binary.ts";

const START_TIMEOUT_MS = 30_000;
const START_POLL_MS = 250;
const REQUEST_TIMEOUT_MS = 30_000;
const MAGIC_COMPOSER_TITLE_MAX = 120;
const MAGIC_COMPOSER_METADATA_KEY = "t3_magic_composer";
const INIT_TIMEOUT_MS = 120_000;
const DOLT_STOP_TIMEOUT_MS = 15_000;
/** A failed start is retried on the next request after this long, not on every request. */
const RETRY_AFTER_MS = 15_000;
/** Each project's `bd serve` and Dolt server stop after this long without a call. */
export const IDLE_STOP_MS = 10 * 60_000;
export const IDLE_SWEEP_INTERVAL = Duration.minutes(1);
/** A command line whose program is `bd`, quoted or not. */
const BD_PROGRAM = /^\s*(?:"(?:[^"]*[\\/])?bd(?:\.exe)?"|(?:[^"\s]*[\\/])?bd(?:\.exe)?)(?:\s|$)/i;
const READY_PREVIEW_LIMIT = 8;
const IN_PROGRESS_COUNT_LIMIT = 100;
const THREAD_ISSUE_LIMIT = 30;
const THREAD_CLOSED_SHOWN = 5;
const THREAD_STATUSES = ["open", "in_progress", "blocked", "deferred", "closed"];
const isComposerIssueId = Schema.is(TrimmedNonEmptyString.check(Schema.isMaxLength(128)));
const TASK_OPEN_STATUSES = ["open", "in_progress", "blocked", "deferred"];
const TASK_OPEN_LIMIT = 200;
/** The most recently closed beads the tasks view shows, linked to a branch or not. */
const TASK_RECENT_CLOSED = 20;
/** Linked beads per `issues:query` read, and the longest query string one read sends. */
const TASK_QUERY_CHUNK = 50;
const TASK_QUERY_MAX_LENGTH = 2048;
/** Ids safe inside a quoted `issues:query` term; any other id is read on its own. */
const PLAIN_BEAD_ID = /^[\w.-]+$/;

export type BeadsQueryValue = string | number | boolean | ReadonlyArray<string> | undefined;

export interface BeadsHttpRequest {
  /** Automatic closes must still belong to the claimant seen when the work was evaluated. */
  readonly expectedAssignee?: string | null;
  readonly method: "GET" | "POST" | "PATCH";
  /** Under `/v0/beads`, e.g. `/issues/proj-1:claim`. */
  readonly path: string;
  readonly query?: Readonly<Record<string, BeadsQueryValue>>;
  readonly body?: unknown;
  /** Internal hint for a bare beads_create; explicit requests keep their normal semantics. */
  readonly dedupeMessageCreate?: boolean;
  /** An agent asked for this with its tools, so `agentsMayClose` applies to it. */
  readonly byAgent?: boolean;
}

export interface BeadsMagicComposerTaskInput {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly title: string;
}

export type BeadsMagicComposerTaskResult =
  | { readonly status: "created"; readonly issueId: string }
  | { readonly status: "not-created" }
  | { readonly status: "uncertain" };

type ServeState = "starting" | "running" | "failed" | "stopped";

interface Serve {
  readonly root: string;
  readonly binary: string;
  url: string | null;
  child: NodeChildProcess.ChildProcess | null;
  up: Promise<void>;
  state: ServeState;
  error: string | null;
  endedAt: number | null;
  usedAt: number;
}

export interface ProcessInfo {
  readonly commandLine: string;
  readonly parentCommandLine: string | null;
}

export interface BeadsRuntimeDeps {
  readonly resolveBinary: (explicitPath: string) => string | null;
  readonly findDolt: (binary: string | null) => string | null;
  readonly childPath: (binary: string) => string;
  readonly readMode: (root: string) => BeadsMode;
  readonly readProxyPid: (root: string) => number | null;
  /** A running process's command line and its running parent's; null when no process has that PID. */
  readonly processInfo: (pid: number) => Promise<ProcessInfo | null>;
  readonly freePort: () => Promise<number>;
  readonly spawn: (
    command: string,
    args: ReadonlyArray<string>,
    options: { readonly cwd: string; readonly pathEnv: string },
  ) => NodeChildProcess.ChildProcess;
  /** Ends `bd serve` and the proxy child it starts. */
  readonly killTree: (child: NodeChildProcess.ChildProcess) => Promise<void>;
  /** Ends a proxy that outlived the `bd serve` that started it. */
  readonly killPid: (pid: number) => Promise<void>;
  readonly fetch: typeof globalThis.fetch;
  readonly now: () => number;
  readonly wait: (ms: number) => Promise<void>;
}

/**
 * `bd` finds its database from its working directory, like `git`. A `BEADS_DIR` inherited from
 * the user's shell would send every project to that one database, so it never reaches `bd`.
 */
export const beadsChildEnv = (
  base: NodeJS.ProcessEnv,
  pathEnv: string,
): Record<string, string | undefined> => {
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(base)) {
    const upper = key.toUpperCase();
    if (upper === "BEADS_DIR" || upper === "BEADS_DB" || upper === "PATH") continue;
    env[key] = value;
  }
  return { ...env, PATH: pathEnv, BD_NON_INTERACTIVE: "1", NO_COLOR: "1" };
};

/** Windows paths differ in case and slash style for the same folder. */
const rootKey = (root: string, platform: NodeJS.Platform) =>
  platform === "win32"
    ? NodePath.win32.resolve(root).toLowerCase()
    : NodePath.posix.resolve(root).replace(/\/+$/, "") || "/";

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = NodeNet.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => (port > 0 ? resolve(port) : reject(new Error("No free port."))));
    });
  });

const exitOf = (child: NodeChildProcess.ChildProcess) =>
  new Promise<number | null>((resolve, reject) => {
    if (child.exitCode !== null) return resolve(child.exitCode);
    child.on("error", reject);
    child.on("exit", (code) => resolve(code));
  });

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

const capture = (command: string, args: ReadonlyArray<string>) =>
  new Promise<string | null>((resolve) => {
    NodeChildProcess.execFile(
      command,
      [...args],
      { encoding: "utf8", timeout: 10_000, windowsHide: true },
      (error, stdout) => resolve(error === null ? stdout.trim() || null : null),
    );
  });

/** Windows reuses PIDs, so a parent created after the process is not its parent. */
const windowsProcessInfoScript = (pid: number) =>
  [
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'`,
    "if ($p) {",
    '  $q = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ParentProcessId)"',
    "  $parent = if ($q -and $q.CreationDate -le $p.CreationDate) { $q.CommandLine } else { $null }",
    "  @{ commandLine = $p.CommandLine; parentCommandLine = $parent } | ConvertTo-Json -Compress",
    "}",
  ].join("\n");

const psProcess = async (pid: number) => {
  const match = /^(\d+)\s+(.+)$/s.exec(
    (await capture("ps", ["-o", "ppid=,command=", "-p", String(pid)])) ?? "",
  );
  return match === null ? null : { parentPid: Number(match[1]), commandLine: match[2] ?? "" };
};

const makeDefaultDeps = (platform: NodeJS.Platform): BeadsRuntimeDeps => {
  const env = () => ({ platform, pathEnv: process.env.PATH ?? process.env.Path ?? "" });
  const taskkillTree = (pid: number) =>
    exitOf(
      NodeChildProcess.spawn(
        windowsSystem32Path(process.env, "taskkill.exe"),
        ["/pid", String(pid), "/T", "/F"],
        { stdio: "ignore", windowsHide: true },
      ),
    ).catch(() => null);
  return {
    resolveBinary: (explicitPath) => resolveBeadsBinary(explicitPath, env()),
    findDolt: (binary) => findDolt(binary, env()),
    childPath: (binary) => beadsChildPath(binary, env()),
    readMode: readBeadsMode,
    readProxyPid,
    processInfo: async (pid) => {
      if (!isRunning(pid)) return null;
      if (platform !== "win32") {
        const self = await psProcess(pid);
        if (self === null) return null;
        // An orphan's parent becomes init (or a subreaper), never a reused PID.
        const parent = self.parentPid > 1 ? await psProcess(self.parentPid) : null;
        return { commandLine: self.commandLine, parentCommandLine: parent?.commandLine ?? null };
      }
      const output = await capture(windowsPowerShellPath(process.env), [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        windowsProcessInfoScript(pid),
      ]);
      try {
        const parsed = asRecord(JSON.parse(output ?? ""));
        const commandLine = parsed?.commandLine;
        const parentCommandLine = parsed?.parentCommandLine;
        return typeof commandLine === "string"
          ? {
              commandLine,
              parentCommandLine: typeof parentCommandLine === "string" ? parentCommandLine : null,
            }
          : null;
      } catch {
        return null;
      }
    },
    freePort,
    spawn: (command, args, options) =>
      NodeChildProcess.spawn(command, [...args], {
        cwd: options.cwd,
        env: beadsChildEnv(process.env, options.pathEnv),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        // `bd.cmd` (the npm shim) only runs through a shell on Windows.
        shell: platform === "win32" && command.toLowerCase().endsWith(".cmd"),
      }),
    killTree: async (child) => {
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
      if (platform !== "win32") {
        // bd serve shuts down gracefully, with its proxy child, on SIGTERM.
        child.kill("SIGTERM");
        return;
      }
      if ((await taskkillTree(child.pid)) !== 0) child.kill();
    },
    killPid: async (pid) => {
      if (platform === "win32") {
        await taskkillTree(pid);
        return;
      }
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // Already gone.
      }
    },
    fetch: globalThis.fetch,
    now: () => Date.now(),
    wait: (ms) =>
      new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        timer.unref?.();
      }),
  };
};

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The first lines of `bd` output that say what went wrong, without its usage text. */
const summarizeOutput = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("-"))
    .filter((line) => !/^(Usage:|Flags:|Global Flags:|bd \w+ \[flags\])/.test(line))
    .slice(0, 2)
    .join(" ")
    .slice(0, 400);

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** Problem+json from `bd serve`, read as one line for an agent or the screen. */
const problemMessage = (status: number, body: unknown): string => {
  const record = asRecord(body);
  if (record === null) return `Beads answered HTTP ${status}.`;
  const title = typeof record.title === "string" ? record.title : `HTTP ${status}`;
  const detail = typeof record.detail === "string" ? record.detail : "";
  const param = typeof record.param === "string" ? ` (${record.param})` : "";
  return detail === "" ? `${title}${param}` : `${title}: ${detail}${param}`;
};

const buildUrl = (base: string, request: BeadsHttpRequest) => {
  const url = new URL(`/v0/beads${request.path}`, base);
  for (const [key, value] of Object.entries(request.query ?? {})) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) url.searchParams.append(key, item);
    } else {
      url.searchParams.set(key, String(value));
    }
  }
  return url;
};

const toBrief = (item: unknown): BeadsIssueBrief | null => {
  const record = asRecord(item);
  if (record === null || typeof record.id !== "string" || typeof record.title !== "string") {
    return null;
  }
  return {
    id: record.id,
    title: record.title,
    status: typeof record.status === "string" ? record.status : "open",
    priority: typeof record.priority === "number" ? record.priority : 2,
    issueType: typeof record.issue_type === "string" ? record.issue_type : null,
    assignee: typeof record.assignee === "string" ? record.assignee : null,
  };
};

type BeadRow = Record<string, unknown> & {
  readonly id: string;
  readonly title: string;
  readonly status: string;
};

/** A row the tasks read takes as a bead: an id, a title and a status. */
const isBeadRow = (record: Record<string, unknown> | null): record is BeadRow =>
  typeof record?.id === "string" &&
  typeof record.title === "string" &&
  typeof record.status === "string";

const itemsOf = (page: unknown): ReadonlyArray<unknown> => {
  const items = asRecord(page)?.items;
  return Array.isArray(items) ? items : [];
};

const isMessageId = Schema.is(MessageId);
const SOURCE_MESSAGE_LINE = /^source_message:\s*(\S+)/m;

/** The `t3_message` stamp, else a `source_message:` line an agent wrote into the description. */
const sourceMessageOf = (record: Record<string, unknown>): MessageId | null => {
  const stamped = asRecord(record.metadata)?.[BEADS_MESSAGE_KEY];
  if (isMessageId(stamped)) return stamped;
  const description = typeof record.description === "string" ? record.description : "";
  const written = SOURCE_MESSAGE_LINE.exec(description)?.[1];
  return isMessageId(written) ? written : null;
};

const OPEN_RANK: Readonly<Record<string, number>> = {
  in_progress: 0,
  open: 1,
  blocked: 2,
  deferred: 3,
};

const closedAtOf = (record: Record<string, unknown>) => {
  const at = typeof record.closed_at === "string" ? record.closed_at : record.updated_at;
  return typeof at === "string" ? Date.parse(at) || 0 : 0;
};

/** `owner-closes` keeps its meaning beside the owner's word, so changing the word frees no bead. */
export const isOwnerLabel = (ownerLabel: string) => (label: unknown) => {
  if (typeof label !== "string") return false;
  const name = label.trim().toLowerCase();
  return name === BEADS_OWNER_CLOSES_LABEL || name === ownerLabel.toLowerCase();
};

const hasOwnerLabel = (record: Record<string, unknown> | null, ownerLabel: string) =>
  Array.isArray(record?.labels) && record.labels.some(isOwnerLabel(ownerLabel));

const hasWaitingOwner = (record: Record<string, unknown> | null) =>
  Array.isArray(record?.labels) &&
  record.labels.some(
    (label) =>
      typeof label === "string" && label.trim().toLowerCase() === BEADS_WAITING_OWNER_LABEL,
  );

const ISSUE_PATH = /^\/issues\/([^/:]+)(:close)?$/;
/** Statuses an `owner-closes` bead may still move between; any other one may count as done. */
const WORKING_STATUSES = new Set(["open", "in_progress", "blocked", "deferred"]);
/** Batch routes such as `/issues:batchClose`; no tool uses them, so none may write. */
const BATCH_PATH = /^\/issues[:.]/;
/**
 * The only write routes agents and the judge use. Anything else is refused, because bd decodes
 * and normalizes a path (and the URL parser drops tabs and spaces), so a denylist can miss a gated
 * route written another way.
 */
const WRITE_PATH =
  /^\/(?:issues|dependencies:(?:add|remove)|issues\/[A-Za-z0-9._%-]+(?::(?:claim|close|reopen)|\/comments)?)$/;
const NON_CANONICAL_PATH = /%(?:2f|3a|5c|2e|3f|23)|(?:^|\/)\.{1,2}(?:\/|$)/i;

/** The bead a request would close, or give a status that may count as done. */
const closingTarget = (request: BeadsHttpRequest): string | null => {
  const match = ISSUE_PATH.exec(request.path);
  if (match?.[1] === undefined) return null;
  const id = decodeURIComponent(match[1]);
  if (match[2] === ":close") return request.method === "POST" ? id : null;
  if (request.method !== "PATCH") return null;
  const status = asRecord(asRecord(request.body)?.patch)?.status;
  return typeof status === "string" && !WORKING_STATUSES.has(status.trim().toLowerCase())
    ? id
    : null;
};

/** The bead a request would close or strip of the owner's label, which the gate checks first. */
export const ownerOnlyTarget = (
  request: BeadsHttpRequest,
  ownerLabel: string = BEADS_OWNER_CLOSES_LABEL,
): string | null => {
  const closing = closingTarget(request);
  if (closing !== null || request.method !== "PATCH") return closing;
  const id = ISSUE_PATH.exec(request.path)?.[1];
  const removed = asRecord(asRecord(request.body)?.patch)?.remove_labels;
  return id !== undefined && Array.isArray(removed) && removed.some(isOwnerLabel(ownerLabel))
    ? decodeURIComponent(id)
    : null;
};

const OWNER_ACTOR = "t3:owner";

export const hasUnfinishedWork = (shell: OrchestrationV2ThreadShell) =>
  shell.activeRunId !== null ||
  shell.activityRunStatus != null ||
  shell.handoffBlocked === true ||
  ORCHESTRATION_V2_HANDOFF_BLOCKING_RUN_STATUSES.some((status) => shell.status === status) ||
  shell.blockedOnThreadWait === true ||
  shell.pendingRuntimeRequest !== null ||
  (shell.runningSubagentCount ?? 0) > 0 ||
  backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []) ||
  backgroundWorkNeedsUserAction(shell.pendingBackgroundTasks ?? []);

export const AUTO_CLOSE_SKIPPED = Symbol("auto-close-skipped");

/**
 * A thread's beads in the order clients show them: in progress, open by priority, blocked,
 * deferred, then the newest few closed.
 */
export const toThreadIssues = (
  items: ReadonlyArray<unknown>,
  ownerLabel: string = BEADS_OWNER_CLOSES_LABEL,
): ReadonlyArray<BeadsThreadIssue> => {
  const live: Array<{ readonly issue: BeadsThreadIssue; readonly rank: number }> = [];
  const closed: Array<{ readonly issue: BeadsThreadIssue; readonly at: number }> = [];
  for (const item of items) {
    const record = asRecord(item);
    const brief = toBrief(item);
    if (record === null || brief === null) continue;
    const issue = {
      ...brief,
      sourceMessageId: sourceMessageOf(record),
      ownerCloses: hasOwnerLabel(record, ownerLabel),
      waitingOwner: hasWaitingOwner(record),
    };
    if (brief.status === "closed") closed.push({ issue, at: closedAtOf(record) });
    const rank = OPEN_RANK[brief.status];
    if (rank !== undefined) live.push({ issue, rank });
  }
  live.sort((a, b) => a.rank - b.rank || a.issue.priority - b.issue.priority);
  closed.sort((a, b) => b.at - a.at);
  return [
    ...live.map((entry) => entry.issue),
    ...closed.slice(0, THREAD_CLOSED_SHOWN).map((entry) => entry.issue),
  ];
};

const toTask = (item: unknown, ownerLabel: string): BeadsTask | null => {
  const brief = toBrief(item);
  const record = asRecord(item);
  return brief === null
    ? null
    : {
        ...brief,
        ownerCloses: hasOwnerLabel(record, ownerLabel),
        waitingOwner: hasWaitingOwner(record),
      };
};

/**
 * `issues:query` leaves closed beads out unless the expression names a status, so this one names
 * every status, then the ids.
 */
export const beadsByIdQuery = (ids: ReadonlyArray<string>) =>
  `(status=closed OR status!=closed) AND (${ids.map((id) => `id="${id}"`).join(" OR ")})`;

const lookupQuery = (ids: ReadonlyArray<string>) => ({
  q: beadsByIdQuery(ids),
  limit: ids.length,
});

/** The query string `buildUrl` sends for a lookup. */
const lookupLength = (ids: ReadonlyArray<string>) =>
  new URLSearchParams({ q: beadsByIdQuery(ids), limit: String(ids.length) }).toString().length;

/**
 * Ids in groups one `issues:query` read carries, a few dozen in a short query string, and the
 * ids no such read can carry, which are read one at a time.
 */
const lookupPlan = (ids: ReadonlyArray<string>) => {
  const chunks: Array<Array<string>> = [];
  const single: Array<string> = [];
  for (const id of ids) {
    if (!PLAIN_BEAD_ID.test(id) || lookupLength([id]) > TASK_QUERY_MAX_LENGTH) {
      single.push(id);
      continue;
    }
    const last = chunks.at(-1);
    const fits =
      last !== undefined &&
      last.length < TASK_QUERY_CHUNK &&
      lookupLength([...last, id]) <= TASK_QUERY_MAX_LENGTH;
    if (fits) last.push(id);
    else chunks.push([id]);
  }
  return { chunks, single };
};

const isBeadsError = Schema.is(BeadsError);
const isThreadId = Schema.is(ThreadId);

interface Project {
  readonly projectId: ProjectId;
  readonly name: string;
  readonly root: string;
  readonly beadsDir: string;
}

const notInitializedMessage = (project: Project) =>
  `Project "${project.name}" has no Beads database yet. Create it in Settings → Beads.`;

const embeddedMessage = (project: Project) =>
  `The Beads database in ${project.beadsDir} uses embedded Dolt, and bd serve needs Dolt server mode. Re-create it with \`bd init --server\` to use it from T3.`;

export class BeadsService extends Context.Service<
  BeadsService,
  {
    /** This server's `bd`, and each project's Beads state. Starts nothing. */
    readonly status: Effect.Effect<BeadsStatus>;
    /** The `dolt` that `bd` would run. */
    readonly dolt: Effect.Effect<{ readonly path: string | null; readonly version: string | null }>;
    /**
     * One project's database; starts its `bd serve` when it has one. With a thread, only that
     * thread's beads: no counts and no project ready list.
     */
    readonly projectStatus: (
      projectId: ProjectId,
      threadId?: ThreadId,
    ) => Effect.Effect<BeadsProjectStatus>;
    /**
     * True when a request would reach the project's `bd serve`: Beads on, `bd` found, and a
     * server-mode database. Starts nothing.
     */
    readonly canServe: (projectId: ProjectId) => Effect.Effect<boolean>;
    /** Creates or finds one approved Magic Composer task without starting unavailable Beads. */
    readonly createMagicComposerTask?: (
      input: BeadsMagicComposerTaskInput,
    ) => Effect.Effect<BeadsMagicComposerTaskResult>;
    /** Runs `bd init --server` in the project's root when it has no `.beads`, then starts it. */
    readonly initialize: (projectId: ProjectId) => Effect.Effect<BeadsProjectStatus, BeadsError>;
    readonly restart: (projectId: ProjectId) => Effect.Effect<BeadsProjectStatus>;
    /**
     * The project's beads for its tasks view, with `branches` (the project's branch links, read
     * alongside) deciding which closed beads to add. Starts its `bd serve` when it has one.
     */
    readonly projectTasks: (
      projectId: ProjectId,
      branches: Effect.Effect<ReadonlyArray<BeadsBranchLink>, BeadsError>,
    ) => Effect.Effect<BeadsProjectTasks>;
    /** The owner closes, reopens, keeps open, or releases a bead from `owner-closes`. */
    readonly ownerAction: (
      projectId: ProjectId,
      issueId: string,
      action: BeadsOwnerActionInput["action"],
    ) => Effect.Effect<void, BeadsError>;
    /**
     * One call to the project's `bd serve`, started on demand. Refuses to close an
     * `owner-closes` bead or remove that label; only `ownerAction` does that.
     */
    readonly request: (
      projectId: ProjectId,
      request: BeadsHttpRequest,
    ) => Effect.Effect<unknown, BeadsError>;
  }
>()("t3/beads/BeadsService") {}

export const makeBeadsService = Effect.fn("BeadsService.make")(function* (
  customDeps?: BeadsRuntimeDeps,
) {
  const platform = yield* HostProcess.Platform;
  const deps = customDeps ?? makeDefaultDeps(platform);
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  /** Keyed by `rootKey`, one per project in use. */
  const serves = new Map<string, Serve>();
  const issueCreateLock = yield* Semaphore.make(1);
  /** Keyed by `rootKey`: a root's teardown still in flight. Its next start waits for it. */
  const stopping = new Map<string, Promise<void>>();
  let closing = false;

  const toProject = (row: ProjectStore.ProjectRow): Project => ({
    projectId: row.projectId,
    name: row.title,
    root: row.workspaceRoot,
    beadsDir: NodePath.join(row.workspaceRoot, ".beads"),
  });

  /** A thread in a worktree still names its project, so it lands on the project root's database. */
  const findProject = (projectId: ProjectId) =>
    projects.get(projectId).pipe(
      Effect.map(Option.map(toProject)),
      Effect.orElseSucceed(() => Option.none<Project>()),
    );

  const isAlive = (child: NodeChildProcess.ChildProcess | null) =>
    child !== null && child.exitCode === null && child.signalCode === null;

  const runBd = async (
    binary: string,
    root: string,
    args: ReadonlyArray<string>,
    timeoutMs: number,
  ) => {
    let output = "";
    const child = deps.spawn(binary, args, { cwd: root, pathEnv: deps.childPath(binary) });
    const collect = (chunk: Buffer | string) => {
      output = (output + chunk.toString()).slice(-4_000);
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    const timer = setTimeout(() => child.kill(), timeoutMs);
    timer.unref?.();
    const code = await exitOf(child).finally(() => clearTimeout(timer));
    return { code, output };
  };

  const stopDolt = (binary: string, root: string) =>
    runBd(binary, root, ["dolt", "stop"], DOLT_STOP_TIMEOUT_MS).catch(() => undefined);

  /** Only `bd db-proxy-child` for this root's database, never a process that reused its PID. */
  const isProxyOf = (commandLine: string, root: string) => {
    const fold = (text: string) => (platform === "win32" ? text.toLowerCase() : text);
    const path = platform === "win32" ? NodePath.win32 : NodePath.posix;
    // Go quotes `--root` when the path has a space.
    const line = fold(` ${commandLine.replaceAll('"', "").replaceAll("--root=", "--root ")} `);
    return (
      line.includes(" db-proxy-child ") &&
      line.includes(` --root ${fold(path.join(root, ".beads", "dolt"))} `)
    );
  };

  /**
   * Ends the root's proxy once no `bd` that started it runs: a hard-killed T3 leaves it, and a
   * serve that adopted it does not take it down. A live parent `bd`, such as another T3's
   * serve, still uses it. True when there was one.
   */
  const clearProxy = async (root: string) => {
    const pid = deps.readProxyPid(root);
    const info = pid === null ? null : await deps.processInfo(pid);
    if (pid === null || info === null || !isProxyOf(info.commandLine, root)) return false;
    if (info.parentCommandLine !== null && BD_PROGRAM.test(info.parentCommandLine)) return false;
    await deps.killPid(pid);
    return true;
  };

  /** Ends what a serve started, in the background; the root's next start waits for it. */
  const teardown = (serve: Serve): Promise<void> => {
    const key = rootKey(serve.root, platform);
    const done = (stopping.get(key) ?? Promise.resolve())
      .then(async () => {
        // bd leaves a server-mode database's `dolt sql-server` running after bd serve exits.
        await stopDolt(serve.binary, serve.root);
        if (isAlive(serve.child) && serve.child !== null) await deps.killTree(serve.child);
        await clearProxy(serve.root);
      })
      .catch(() => undefined)
      .finally(() => {
        if (stopping.get(key) === done) stopping.delete(key);
      });
    stopping.set(key, done);
    return done;
  };

  /** Takes the serve out of the map at once; the processes end in the background. */
  const stopServe = (serve: Serve): Promise<void> => {
    const key = rootKey(serve.root, platform);
    if (serves.get(key) === serve) serves.delete(key);
    serve.state = "stopped";
    return teardown(serve);
  };

  /** Turning Beads off or pointing at another `bd` ends every server it started. */
  const reconcile = (settings: BeadsSettings) => {
    if (serves.size === 0) return;
    const binary = settings.enabled ? deps.resolveBinary(settings.binaryPath) : null;
    for (const serve of serves.values()) {
      if (serve.binary !== binary) void stopServe(serve);
    }
  };

  const readSettings: Effect.Effect<BeadsSettings> = serverSettings.getSettings.pipe(
    Effect.map((settings) => settings.beads),
    Effect.orElseSucceed(() => DEFAULT_BEADS_SETTINGS),
    Effect.tap((settings) => Effect.sync(() => reconcile(settings))),
  );
  const magicComposerCanDeduplicate = (projectId: ProjectId) =>
    serverSettings.getSettings.pipe(
      Effect.map((settings) => {
        const mc = resolveEffectiveMagicComposerForScope(settings, {
          projectId,
          lockedPaths: serverSettings.managedPolicy?.lockedSettings,
        }).settings;
        return mc.enabled || mc.newThreadEnabled;
      }),
      Effect.orElseSucceed(() => false),
    );

  const stopAll = () => Promise.all([...serves.values()].map(stopServe)).then(() => undefined);

  const start = (binary: string, root: string): Serve => {
    let output = "";
    const next: Serve = {
      root,
      binary,
      url: null,
      child: null,
      up: Promise.resolve(),
      state: "starting",
      error: null,
      endedAt: null,
      usedAt: deps.now(),
    };
    // A function, so the loop rereads what `stopServe` and the exit handler set meanwhile.
    const ended = () => closing || next.state === "stopped";
    // bd serve refuses a live proxy that fronts another Dolt server, such as one a hard-killed
    // T3 left behind after its Dolt server went away.
    const clearLeftovers = async () => {
      if (await clearProxy(root)) await stopDolt(binary, root);
    };
    const launch = async () => {
      // A `bd serve` started while this root's last one and its Dolt server are still being
      // stopped loses its database connection and exits.
      await stopping.get(rootKey(root, platform));
      await clearLeftovers();
      try {
        await attempt();
      } catch (error) {
        if (ended() || !/fronts upstream/.test(output)) throw error;
        await clearLeftovers();
        output = "";
        next.state = "starting";
        next.error = null;
        next.endedAt = null;
        await attempt();
      }
    };
    const attempt = async () => {
      const startedAt = deps.now();
      const port = await deps.freePort();
      if (ended()) throw new Error("Beads stopped.");
      const url = `http://127.0.0.1:${port}`;
      const child = deps.spawn(binary, ["serve", "--addr", `127.0.0.1:${port}`], {
        cwd: root,
        pathEnv: deps.childPath(binary),
      });
      next.url = url;
      next.child = child;
      const collect = (chunk: Buffer | string) => {
        output = (output + chunk.toString()).slice(-4_000);
      };
      child.stdout?.on("data", collect);
      child.stderr?.on("data", collect);
      child.on("error", (error) => {
        output = `${output}\n${error.message}`;
      });
      child.on("exit", (code) => {
        next.endedAt = deps.now();
        if (next.state === "stopped") return;
        next.state = "failed";
        next.error =
          summarizeOutput(output) || `bd serve exited${code === null ? "" : ` with code ${code}`}.`;
      });
      while (deps.now() - startedAt < START_TIMEOUT_MS) {
        if (ended()) throw new Error("Beads stopped.");
        if (!isAlive(child) || next.endedAt !== null) {
          throw new Error(next.error ?? (summarizeOutput(output) || "bd serve exited."));
        }
        try {
          // 503 until the database answers; /healthz is up before that.
          const response = await deps.fetch(`${url}/v0/beads/ready:count`, {
            signal: AbortSignal.timeout(2_000),
          });
          if (response.ok) {
            next.state = "running";
            next.error = null;
            return;
          }
        } catch {
          // Not listening yet.
        }
        await deps.wait(START_POLL_MS);
      }
      throw new Error("bd serve did not become ready in time.");
    };
    next.up = launch().catch((error: unknown) => {
      if (next.state !== "stopped") {
        next.state = "failed";
        next.error = next.error ?? errorMessage(error);
        next.endedAt = next.endedAt ?? deps.now();
        // So repeated failed starts do not each leave a Dolt server and proxy running.
        void teardown(next);
      }
      throw error;
    });
    next.up.catch(() => {});
    serves.set(rootKey(root, platform), next);
    return next;
  };

  type Resolved =
    | { readonly kind: "blocked"; readonly state: BeadsState; readonly error: string | null }
    | { readonly kind: "ready"; readonly binary: string };

  /** `known` is a binary already resolved for these settings, so a list resolves it once. */
  const resolve = (settings: BeadsSettings, project: Project, known?: string | null): Resolved => {
    if (!settings.enabled) return { kind: "blocked", state: "off", error: null };
    const binary = known === undefined ? deps.resolveBinary(settings.binaryPath) : known;
    if (binary === null) {
      return {
        kind: "blocked",
        state: "no-binary",
        error:
          settings.binaryPath.trim() === ""
            ? "`bd` was not found on PATH. Install Beads or set its path in Settings → Beads."
            : "No `bd` executable was found at the configured path.",
      };
    }
    const mode = deps.readMode(project.root);
    if (mode === "none") return { kind: "blocked", state: "not-initialized", error: null };
    if (mode === "embedded") {
      return { kind: "blocked", state: "embedded", error: embeddedMessage(project) };
    }
    return { kind: "ready", binary };
  };

  const serveOf = (project: Project) => serves.get(rootKey(project.root, platform)) ?? null;

  const ensure = (binary: string, project: Project): Serve => {
    const current = serveOf(project);
    if (current !== null) {
      const keep =
        current.binary === binary &&
        ((current.state === "running" && isAlive(current.child)) ||
          current.state === "starting" ||
          (current.state === "failed" && deps.now() - (current.endedAt ?? 0) < RETRY_AFTER_MS));
      if (keep) {
        current.usedAt = deps.now();
        return current;
      }
      void stopServe(current);
    }
    return start(binary, project.root);
  };

  /** With `missing`, a 404 answers `missing` instead of failing. */
  const call = async (
    target: Serve,
    request: BeadsHttpRequest,
    missing?: symbol,
  ): Promise<unknown> => {
    await target.up;
    // `up` stays resolved after the child dies; its state says whether it still answers.
    if (target.state !== "running" || target.url === null) {
      throw new Error(target.error ?? "bd serve is not running.");
    }
    target.usedAt = deps.now();
    const response = await deps.fetch(buildUrl(target.url, request), {
      method: request.method,
      headers: request.body === undefined ? {} : { "content-type": "application/json" },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = text === "" ? null : JSON.parse(text);
    } catch {
      // Not JSON; keep the text.
    }
    if (response.status === 404 && missing !== undefined) return missing;
    if (!response.ok) throw new BeadsError({ message: problemMessage(response.status, body) });
    return body;
  };

  /** `bd version` and `dolt version` need no workspace. */
  const versionOf = (binary: string, name: "bd" | "dolt") =>
    Effect.promise(() =>
      runBd(binary, process.cwd(), ["version"], 15_000)
        .then(({ output }) => new RegExp(`${name} version (\\S+)`).exec(output)?.[1] ?? null)
        .catch(() => null),
    );

  const binaryOf = Effect.fn("BeadsService.binaryOf")(function* (settings: BeadsSettings) {
    const binary = deps.resolveBinary(settings.binaryPath);
    if (binary === null) return { path: null, version: null, doltFound: false };
    const version = yield* versionOf(binary, "bd");
    return { path: binary, version, doltFound: deps.findDolt(binary) !== null };
  });

  const dolt = Effect.gen(function* () {
    const settings = yield* readSettings;
    const path = deps.findDolt(deps.resolveBinary(settings.binaryPath));
    return { path, version: path === null ? null : yield* versionOf(path, "dolt") };
  }).pipe(Effect.withSpan("BeadsService.dolt"));

  const summaryOf = (
    settings: BeadsSettings,
    project: Project,
    binary: string | null,
  ): BeadsProjectSummary => {
    const resolved = resolve(settings, project, binary);
    const current = serveOf(project);
    return {
      projectId: project.projectId,
      name: project.name,
      beadsDir: project.beadsDir,
      state: resolved.kind === "blocked" ? resolved.state : (current?.state ?? "stopped"),
      error: resolved.kind === "blocked" ? resolved.error : (current?.error ?? null),
    };
  };

  const status = Effect.gen(function* () {
    const settings = yield* readSettings;
    const binary = yield* binaryOf(settings);
    const rows = yield* projects.list().pipe(Effect.orElseSucceed(() => []));
    return {
      enabled: settings.enabled,
      binary,
      projects: rows
        .filter((row) => row.archivedAt === null && row.deletedAt === null)
        .map((row) => summaryOf(settings, toProject(row), binary.path)),
    } satisfies BeadsStatus;
  }).pipe(Effect.withSpan("BeadsService.status"));

  const unknownProject = (projectId: ProjectId): BeadsProjectStatus => ({
    projectId,
    state: "not-initialized",
    error: "This project is not on this server.",
    beadsDir: null,
    counts: null,
    ready: [],
    thread: [],
  });

  const projectStatus = Effect.fn("BeadsService.projectStatus")(function* (
    projectId: ProjectId,
    threadId?: ThreadId,
  ) {
    const found = yield* findProject(projectId);
    if (Option.isNone(found)) return unknownProject(projectId);
    const project = found.value;
    const settings = yield* readSettings;
    const resolved = resolve(settings, project);
    const base = { projectId, beadsDir: project.beadsDir, counts: null, ready: [], thread: [] };
    if (resolved.kind === "blocked") {
      return { ...base, state: resolved.state, error: resolved.error };
    }
    const target = ensure(resolved.binary, project);
    return yield* Effect.promise(async (): Promise<BeadsProjectStatus> => {
      try {
        await target.up;
        if (threadId !== undefined) {
          // Not brief: bd 1.3.4's brief rows keep metadata but drop the description, which can
          // hold the source message.
          const page = await call(target, {
            method: "GET",
            path: "/issues",
            query: {
              metadata_field: [`${BEADS_THREAD_KEY}=${threadId}`],
              status: THREAD_STATUSES,
              limit: THREAD_ISSUE_LIMIT,
            },
          });
          return {
            ...base,
            state: "running",
            error: null,
            thread: toThreadIssues(itemsOf(page), settings.ownerLabel),
          };
        }
        const [readyCount, readyPage, inProgressPage, stats] = await Promise.all([
          call(target, { method: "GET", path: "/ready:count" }),
          call(target, {
            method: "GET",
            path: "/ready",
            query: { limit: READY_PREVIEW_LIMIT, brief: true, sort: "priority" },
          }),
          call(target, {
            method: "GET",
            path: "/issues",
            query: { status: ["in_progress"], limit: IN_PROGRESS_COUNT_LIMIT, brief: true },
          }),
          // An older bd has no totals, and the rest still counts.
          call(target, { method: "GET", path: "/stats" }).catch(() => null),
        ]);
        const total = asRecord(readyCount)?.total;
        const { open_issues: open, closed_issues: closed } =
          asRecord(asRecord(stats)?.summary) ?? {};
        return {
          ...base,
          state: "running",
          error: null,
          counts: {
            ready: typeof total === "number" ? total : 0,
            inProgress: itemsOf(inProgressPage).length,
            ...(typeof open === "number" ? { open } : {}),
            ...(typeof closed === "number" ? { closed } : {}),
          },
          ready: itemsOf(readyPage).flatMap((item) => {
            const brief = toBrief(item);
            return brief === null ? [] : [brief];
          }),
        };
      } catch (error) {
        return { ...base, state: target.state, error: target.error ?? errorMessage(error) };
      }
    });
  });

  const canServe = Effect.fn("BeadsService.canServe")(function* (projectId: ProjectId) {
    const found = yield* findProject(projectId);
    return Option.isSome(found) && resolve(yield* readSettings, found.value).kind === "ready";
  });

  const projectTasks = Effect.fn("BeadsService.projectTasks")(function* (
    projectId: ProjectId,
    branchesRead: Effect.Effect<ReadonlyArray<BeadsBranchLink>, BeadsError>,
  ) {
    const empty = {
      projectId,
      tasks: [],
      truncated: false,
      branches: [],
      branchesError: null,
      closedError: null,
    };
    const found = yield* findProject(projectId);
    if (Option.isNone(found)) {
      const { state, error } = unknownProject(projectId);
      return { ...empty, state, error } satisfies BeadsProjectTasks;
    }
    const settings = yield* readSettings;
    const resolved = resolve(settings, found.value);
    if (resolved.kind === "blocked") {
      return { ...empty, state: resolved.state, error: resolved.error } satisfies BeadsProjectTasks;
    }
    const target = ensure(resolved.binary, found.value);
    const read = (path: string, query: NonNullable<BeadsHttpRequest["query"]>) =>
      Effect.promise(() =>
        call(target, { method: "GET", path, query }).then(
          (page) => {
            const items = asRecord(page)?.items;
            const more = asRecord(page)?.has_more;
            return Array.isArray(items)
              ? { items, more: more === true, whole: more === false, error: null }
              : {
                  items: null,
                  more: false,
                  whole: false,
                  error: "Beads answered without a list of issues.",
                };
          },
          (error: unknown) => ({
            items: null,
            more: false,
            whole: false,
            error: errorMessage(error),
          }),
        ),
      );
    const [links, open, recent] = yield* Effect.all(
      [
        Effect.result(branchesRead),
        read("/issues", { status: TASK_OPEN_STATUSES, limit: TASK_OPEN_LIMIT, sort: "priority" }),
        read("/issues:query", { q: "status=closed", sort: "closed", limit: TASK_RECENT_CLOSED }),
      ],
      { concurrency: "unbounded" },
    );
    if (open.items === null) {
      return {
        ...empty,
        state: target.state,
        error: target.error ?? open.error,
      } satisfies BeadsProjectTasks;
    }
    const branches = Result.isSuccess(links) ? links.success : [];
    const listed = open.items
      .flatMap((item) => {
        const task = toTask(item, settings.ownerLabel);
        return task === null ? [] : [task];
      })
      .sort(
        (a, b) =>
          (OPEN_RANK[a.status] ?? 0) - (OPEN_RANK[b.status] ?? 0) || a.priority - b.priority,
      );
    const listedIds = new Set(listed.map((task) => task.id));
    const closed = new Map<string, Record<string, unknown>>();
    // The open and closed reads run together, so a bead closed between them is in both: open wins.
    const keepClosed = (record: Record<string, unknown> | null) => {
      if (isBeadRow(record) && record.status === "closed" && !listedIds.has(record.id)) {
        closed.set(record.id, record);
      }
    };
    for (const item of recent.items ?? []) keepClosed(asRecord(item));
    const known = new Set([...listedIds, ...closed.keys()]);
    // A closed bead a branch still holds is waiting, and one with an abandoned branch is where
    // Restore lives, so both show however long ago they closed.
    const held = new Set(
      branches
        .filter((link) => link.state === "open" || link.state === "abandoned")
        .map((link) => link.issueId)
        .filter((id) => !known.has(id)),
    );
    // Other beads on a branch that will show are read only to learn whether they were deleted.
    const near = new Set(
      branches
        .filter((link) => known.has(link.issueId) || held.has(link.issueId))
        .map((link) => link.branch),
    );
    const toRead = [
      ...held,
      ...new Set(
        branches
          .filter((link) => near.has(link.branch))
          .map((link) => link.issueId)
          .filter((id) => !known.has(id) && !held.has(id)),
      ),
    ];
    const plan = lookupPlan(toRead);
    const missing = Symbol("missing");
    const [linked, single] = yield* Effect.all([
      Effect.forEach(plan.chunks, (ids) => read("/issues:query", lookupQuery(ids)), {
        concurrency: 4,
      }),
      Effect.forEach(
        plan.single,
        (id) =>
          Effect.promise(() =>
            call(
              target,
              { method: "GET", path: `/issues/${encodeURIComponent(id)}` },
              missing,
            ).then(
              (item) => ({ id, item, error: null }),
              (error: unknown) => ({ id, item: null, error: errorMessage(error) }),
            ),
          ),
        { concurrency: 4 },
      ),
    ]);
    const gone = new Set<string>();
    let closedError = recent.error;
    linked.forEach((result, index) => {
      if (result.items === null) {
        closedError ??= result.error;
        return;
      }
      const asked = new Set(plan.chunks[index]);
      const rows = result.items.map(asRecord);
      // A row this lookup did not ask for, or one that is no bead, says nothing about its beads.
      if (!rows.every((row): row is BeadRow => isBeadRow(row) && asked.has(row.id))) {
        closedError ??= "Beads answered a lookup with rows that do not match it.";
        return;
      }
      for (const row of rows) if (held.has(row.id)) keepClosed(row);
      // Only an answer that says it is whole shows which of the rest were deleted.
      if (!result.whole) {
        closedError ??= result.more
          ? "Beads answered only part of a lookup."
          : "Beads did not say whether it answered all of a lookup.";
        return;
      }
      const answered = new Set(rows.map((row) => row.id));
      for (const id of asked) if (!answered.has(id)) gone.add(id);
    });
    for (const { id, item, error } of single) {
      const record = asRecord(item);
      if (error !== null) closedError ??= error;
      else if (item === missing) gone.add(id);
      else if (!isBeadRow(record) || record.id !== id) {
        closedError ??= `Beads answered the lookup of ${id} without it.`;
      } else if (held.has(id)) keepClosed(record);
    }
    const tasks = [
      ...listed,
      ...[...closed.values()]
        .sort((a, b) => closedAtOf(b) - closedAtOf(a))
        .flatMap((record) => {
          const task = toTask(record, settings.ownerLabel);
          return task === null ? [] : [task];
        }),
    ];
    // A bead deleted since it was linked is gone, and so are its links, so no shared branch names it.
    const live = branches.filter((link) => !gone.has(link.issueId));
    const shown = new Set(tasks.map((task) => task.id));
    const shownBranches = new Set(
      live.filter((link) => shown.has(link.issueId)).map((link) => link.branch),
    );
    return {
      projectId,
      state: "running",
      error: null,
      tasks,
      truncated: open.more,
      branches: live.filter((link) => shownBranches.has(link.branch)),
      branchesError: Result.isFailure(links) ? links.failure.message : null,
      closedError,
    } satisfies BeadsProjectTasks;
  });

  const restart = Effect.fn("BeadsService.restart")(function* (projectId: ProjectId) {
    const found = yield* findProject(projectId);
    if (Option.isSome(found)) {
      const current = serveOf(found.value);
      if (current !== null) yield* Effect.promise(() => stopServe(current));
    }
    return yield* projectStatus(projectId);
  });

  const blockedMessage = (state: BeadsState, error: string | null, project: Project) =>
    state === "off"
      ? "Beads is off on this environment. Turn it on in Settings → Beads."
      : state === "not-initialized"
        ? notInitializedMessage(project)
        : (error ?? "Beads is unavailable.");

  const initialize = Effect.fn("BeadsService.initialize")(function* (projectId: ProjectId) {
    const found = yield* findProject(projectId);
    if (Option.isNone(found)) {
      return yield* new BeadsError({ message: "This project is not on this server." });
    }
    const project = found.value;
    const settings = yield* readSettings;
    const resolved = resolve(settings, project);
    if (resolved.kind === "blocked" && resolved.state !== "not-initialized") {
      return yield* new BeadsError({
        message: blockedMessage(resolved.state, resolved.error, project),
      });
    }
    if (resolved.kind === "blocked") {
      const binary = deps.resolveBinary(settings.binaryPath);
      if (binary === null) return yield* new BeadsError({ message: "`bd` was not found." });
      if (deps.findDolt(binary) === null) {
        return yield* new BeadsError({
          message:
            "`bd serve` needs Dolt server mode, and `dolt` was not found. Install Dolt (docs.dolthub.com) or put `dolt` next to `bd`.",
        });
      }
      yield* Effect.tryPromise({
        try: async () => {
          // Beads' own prefix (the folder name); T3 delivers the tools over MCP, so no agent
          // files or git hooks.
          const { code, output } = await runBd(
            binary,
            project.root,
            ["init", "--server", "--non-interactive", "--skip-agents", "--skip-hooks", "--quiet"],
            INIT_TIMEOUT_MS,
          );
          if (code !== 0 || deps.readMode(project.root) !== "server") {
            throw new Error(summarizeOutput(output) || `bd init exited with code ${code}.`);
          }
        },
        catch: (cause) => new BeadsError({ message: `bd init failed: ${errorMessage(cause)}` }),
      });
    }
    return yield* projectStatus(projectId);
  });

  /** Agents and the turn judge reach `bd serve` only through here. */
  const guardedCall = async (
    target: Serve,
    httpRequest: BeadsHttpRequest,
    { agentsMayClose, ownerLabel }: BeadsSettings,
  ) => {
    if (httpRequest.method !== "GET" && BATCH_PATH.test(httpRequest.path)) {
      throw new BeadsError({ message: "Batch changes to Beads issues are not available here." });
    }
    if (
      httpRequest.method !== "GET" &&
      (!WRITE_PATH.test(httpRequest.path) || NON_CANONICAL_PATH.test(httpRequest.path))
    ) {
      throw new BeadsError({ message: "That Beads request path is not available here." });
    }
    if (httpRequest.byAgent === true && !agentsMayClose && closingTarget(httpRequest) !== null) {
      throw new BeadsError({
        message:
          "The owner does not let agents close Beads issues, so it stays open. Do not close it any other way, including the bd CLI. Add a note saying what is done, and tell the owner it is ready to close.",
      });
    }
    const issueId = ownerOnlyTarget(httpRequest, ownerLabel);
    if (issueId !== null) {
      const issue = asRecord(
        await call(target, {
          method: "GET",
          path: `/issues/${encodeURIComponent(issueId)}`,
          ...(httpRequest.expectedAssignee === undefined ? {} : { query: { brief_deps: true } }),
        }),
      );
      // Unreadable is refused rather than let through, since the label decides.
      if (issue?.id !== issueId) {
        throw new BeadsError({ message: `Could not read ${issueId} to check who may close it.` });
      }
      if (httpRequest.expectedAssignee !== undefined) {
        const dependencies = Array.isArray(issue.dependencies) ? issue.dependencies : [];
        if (
          (issue.status !== "open" && issue.status !== "in_progress") ||
          (issue.assignee || null) !== (httpRequest.expectedAssignee || null) ||
          hasWaitingOwner(issue) ||
          dependencies.some((entry: unknown) => {
            const dependency = asRecord(entry);
            return dependency?.dependency_type === "blocks" && dependency.status !== "closed";
          })
        )
          return AUTO_CLOSE_SKIPPED;
      }
      const label = Array.isArray(issue.labels) && issue.labels.find(isOwnerLabel(ownerLabel));
      if (label) {
        throw new BeadsError({
          message: `${issueId} is labeled ${label}: only the owner closes it, from T3. Do not close it or remove the label any other way, including the bd CLI. Add a note saying what is done and what is still missing instead.`,
        });
      }
    }
    return call(target, httpRequest);
  };

  const targetOf = Effect.fn("BeadsService.targetOf")(function* (projectId: ProjectId) {
    const found = yield* findProject(projectId);
    if (Option.isNone(found)) {
      return yield* new BeadsError({ message: "This thread's project is not on this server." });
    }
    const project = found.value;
    const settings = yield* readSettings;
    const resolved = resolve(settings, project);
    if (resolved.kind === "blocked") {
      return yield* new BeadsError({
        message: blockedMessage(resolved.state, resolved.error, project),
      });
    }
    return ensure(resolved.binary, project);
  });

  const send = (target: Serve, run: () => Promise<unknown>) =>
    Effect.tryPromise({
      try: run,
      catch: (cause) =>
        isBeadsError(cause)
          ? cause
          : new BeadsError({
              message: `Beads is not running: ${target.error ?? errorMessage(cause)}`,
            }),
    });

  const rawRequest = Effect.fn("BeadsService.requestRaw")(function* (
    projectId: ProjectId,
    httpRequest: BeadsHttpRequest,
  ) {
    const target = yield* targetOf(projectId);
    const settings = yield* readSettings;
    return yield* send(target, () => guardedCall(target, httpRequest, settings));
  });

  const messageReferenceOf = (httpRequest: BeadsHttpRequest) => {
    if (httpRequest.method !== "POST" || httpRequest.path !== "/issues") return undefined;
    const metadata = asRecord(asRecord(httpRequest.body)?.metadata);
    const threadId = metadata?.[BEADS_THREAD_KEY];
    const messageId = metadata?.[BEADS_MESSAGE_KEY];
    return isThreadId(threadId) && isMessageId(messageId) ? { threadId, messageId } : undefined;
  };

  const queryMessageIssues = (projectId: ProjectId, threadId: ThreadId, messageId: MessageId) =>
    rawRequest(projectId, {
      method: "GET",
      path: "/issues",
      query: {
        metadata_field: [`${BEADS_THREAD_KEY}=${threadId}`, `${BEADS_MESSAGE_KEY}=${messageId}`],
        status: THREAD_STATUSES,
        limit: 30,
      },
    });

  const exactMessageIssues = (page: unknown, threadId: ThreadId, messageId: MessageId) =>
    (() => {
      const response = asRecord(page);
      if (response?.has_more !== false || !Array.isArray(response.items)) return undefined;
      const exact: Array<Record<string, unknown>> = [];
      for (const item of response.items) {
        const record = asRecord(item);
        const metadata = asRecord(record?.metadata);
        if (record === null || metadata === null) return undefined;
        if (metadata[BEADS_THREAD_KEY] === threadId && metadata[BEADS_MESSAGE_KEY] === messageId) {
          if (!isComposerIssueId(record.id)) return undefined;
          exact.push(record);
        }
      }
      return exact;
    })();

  const request = Effect.fn("BeadsService.request")(function* (
    projectId: ProjectId,
    httpRequest: BeadsHttpRequest,
  ) {
    const message = messageReferenceOf(httpRequest);
    if (message === undefined || httpRequest.dedupeMessageCreate !== true) {
      return yield* rawRequest(projectId, httpRequest);
    }
    const composerEnabled = yield* magicComposerCanDeduplicate(projectId);
    if (!composerEnabled || !(yield* canServe(projectId))) {
      return yield* rawRequest(projectId, httpRequest);
    }
    return yield* issueCreateLock.withPermits(1)(
      Effect.gen(function* () {
        if (!(yield* magicComposerCanDeduplicate(projectId)) || !(yield* canServe(projectId))) {
          return yield* rawRequest(projectId, httpRequest);
        }
        const page = yield* queryMessageIssues(projectId, message.threadId, message.messageId);
        const existing = exactMessageIssues(page, message.threadId, message.messageId);
        if (existing === undefined || existing.length > 1) {
          return yield* new BeadsError({
            message:
              "Could not safely verify an existing Beads task for this message; no task was created.",
          });
        }
        return existing[0] ?? (yield* rawRequest(projectId, httpRequest));
      }),
    );
  });

  const createMagicComposerTask = Effect.fn("BeadsService.createMagicComposerTask")(function* (
    input: BeadsMagicComposerTaskInput,
  ): Effect.fn.Return<BeadsMagicComposerTaskResult> {
    if (!(yield* canServe(input.projectId))) return { status: "not-created" };
    const title = input.title.trim().slice(0, MAGIC_COMPOSER_TITLE_MAX);
    if (title === "") return { status: "uncertain" };
    const outcome = yield* Effect.exit(
      issueCreateLock.withPermits(1)(
        Effect.gen(function* () {
          if (!(yield* canServe(input.projectId))) return { status: "not-created" } as const;
          const page = yield* queryMessageIssues(input.projectId, input.threadId, input.messageId);
          const existing = exactMessageIssues(page, input.threadId, input.messageId);
          if (existing === undefined || existing.length > 1)
            return { status: "uncertain" } as const;
          const existingId = asRecord(existing[0])?.id;
          if (isComposerIssueId(existingId)) {
            return { status: "created", issueId: existingId } as const;
          }
          if (existing.length > 0) return { status: "uncertain" } as const;
          const created = yield* rawRequest(input.projectId, {
            method: "POST",
            path: "/issues",
            body: {
              actor: "t3",
              title,
              issue_type: "task",
              priority: 2,
              metadata: {
                [BEADS_THREAD_KEY]: input.threadId,
                [BEADS_MESSAGE_KEY]: input.messageId,
                [MAGIC_COMPOSER_METADATA_KEY]: "created",
              },
            },
          });
          const issueId = asRecord(created)?.id;
          return isComposerIssueId(issueId)
            ? ({ status: "created", issueId } as const)
            : ({ status: "uncertain" } as const);
        }),
      ),
    );
    return outcome._tag === "Success" ? outcome.value : { status: "uncertain" };
  });

  const ownerAction = Effect.fn("BeadsService.ownerAction")(function* (
    projectId: ProjectId,
    issueId: string,
    action: BeadsOwnerActionInput["action"],
  ) {
    const { ownerLabel } = yield* readSettings;
    const target = yield* targetOf(projectId);
    const path = `/issues/${encodeURIComponent(issueId)}`;
    const dropWaiting = async () => {
      const labels = asRecord(await call(target, { method: "GET", path }))?.labels;
      const waiting = Array.isArray(labels)
        ? labels.filter((label) => hasWaitingOwner({ labels: [label] }))
        : [];
      if (waiting.length === 0) return null;
      return call(target, {
        method: "PATCH",
        path,
        body: { actor: OWNER_ACTOR, patch: { remove_labels: waiting } },
      });
    };
    yield* send(target, async () => {
      if (action === "keep") return dropWaiting();
      if (action === "release") {
        // bd matches a label by its exact spelling, so remove it the way the issue spells it.
        const labels = asRecord(await call(target, { method: "GET", path }))?.labels;
        const spelled = Array.isArray(labels) ? labels.filter(isOwnerLabel(ownerLabel)) : [];
        return call(target, {
          method: "PATCH",
          path,
          body: {
            actor: OWNER_ACTOR,
            patch: { remove_labels: spelled.length > 0 ? spelled : [BEADS_OWNER_CLOSES_LABEL] },
          },
        });
      }
      const result = await call(target, {
        method: "POST",
        path: `${path}:${action}`,
        body: {
          actor: OWNER_ACTOR,
          reason: action === "close" ? "Closed by the owner" : "Reopened by the owner",
        },
      });
      // The owner answered; a later reopen must not show it as waiting again.
      if (action === "close") await dropWaiting();
      return result;
    });
  });

  const stopIdle = Effect.sync(() => {
    const now = deps.now();
    for (const serve of serves.values()) {
      if (now - serve.usedAt >= IDLE_STOP_MS) void stopServe(serve);
    }
  });
  yield* Effect.sleep(IDLE_SWEEP_INTERVAL).pipe(
    Effect.andThen(stopIdle),
    Effect.forever,
    Effect.forkScoped,
  );

  // Also on every call, so a change is applied even if this stream is not running.
  yield* serverSettings.streamChanges.pipe(
    Stream.runForEach((settings) => Effect.sync(() => reconcile(settings.beads))),
    Effect.forkScoped,
  );

  yield* Effect.addFinalizer(() =>
    Effect.promise(() => {
      closing = true;
      return stopAll();
    }).pipe(Effect.timeout(Duration.seconds(20)), Effect.ignore),
  );

  return BeadsService.of({
    status,
    dolt,
    projectStatus,
    canServe,
    createMagicComposerTask,
    initialize,
    restart,
    projectTasks,
    ownerAction,
    request,
  });
});

export const layer = Layer.effect(BeadsService, makeBeadsService());
