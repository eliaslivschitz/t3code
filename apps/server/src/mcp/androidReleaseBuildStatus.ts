// oxlint-disable-next-line effecttsgo/node-builtin-import -- Reads local release state files and bounded log tails from the configured release directory.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Joins validated basenames inside releaseDir.
import * as NodePath from "node:path";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

// desktop-only: host service module, consumed by AndroidReleaseDelivery for the Android Plus mailbox.

const MAX_LOG_TAIL_BYTES = 16_384;
const MAX_LOG_LINES = 16;
const MAX_LINE_CHARS = 160;
const WATCHER_HEARTBEAT_FRESH_MS = 120_000;
const RECENT_WINDOW_MS = 24 * 3_600_000;
const RECENT_COMPLETE_DELIVERY_GRACE_MS = 5 * 60_000;
const SAFE_LOG_FILE_PATTERN = /^[0-9a-f]{10}-[a-zA-Z0-9_-]+\.log$/;
const ANSI_ESCAPE_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export interface AndroidReleaseBuildHeavyQueue {
  readonly state: "waiting" | "running";
  readonly label: string;
  readonly since: number;
  readonly waitingForMemory: boolean;
  readonly aheadCount: number;
  readonly running: ReadonlyArray<{
    readonly kind: string;
    readonly label: string;
    readonly minutes: number;
  }>;
}

export interface AndroidReleaseBuildJobStatus {
  readonly variant: "plus" | "lite";
  readonly action: "apk" | "ota" | "skip" | "fail";
  readonly status: string;
  readonly versionCode: number | null;
  readonly reason: string | null;
  readonly summary: string | null;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
  readonly deliveryState: string | null;
}

export interface AndroidReleaseBuildSnapshot {
  readonly state: "building" | "delivering" | "failed";
  readonly sourceSha: string;
  readonly shortSha: string;
  readonly commitSubject: string | null;
  readonly attempt: number;
  readonly stage: string;
  readonly stageStartedAt: number | null;
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly activeVariant: "plus" | "lite" | null;
  readonly currentTask: string | null;
  readonly heavyQueue: AndroidReleaseBuildHeavyQueue | null;
  readonly jobs: ReadonlyArray<AndroidReleaseBuildJobStatus>;
  readonly logUpdatedAt: number | null;
  readonly logTail: ReadonlyArray<string>;
  readonly error: { readonly stage: string; readonly message: string } | null;
}

export interface AndroidReleaseBuildStatusResponse {
  readonly configured: boolean;
  readonly watcherRunning: boolean;
  readonly lastCompletedSha: string | null;
  readonly lastCompletedShortSha: string | null;
  readonly build: AndroidReleaseBuildSnapshot | null;
}

export const UNCONFIGURED_BUILD_STATUS: AndroidReleaseBuildStatusResponse = {
  configured: false,
  watcherRunning: false,
  lastCompletedSha: null,
  lastCompletedShortSha: null,
  build: null,
};

const ProgressHeavyQueueRunningSchema = Schema.Struct({
  kind: Schema.String,
  label: Schema.String,
  minutes: Schema.Number,
});

const ProgressHeavyQueueSchema = Schema.Struct({
  state: Schema.Literals(["waiting", "running"]),
  label: Schema.String,
  since: Schema.Number,
  waitingForMemory: Schema.optional(Schema.Boolean),
  aheadCount: Schema.optional(Schema.Number),
  running: Schema.optional(Schema.Array(ProgressHeavyQueueRunningSchema)),
});

const ProgressJobSchema = Schema.Struct({
  variant: Schema.Literals(["plus", "lite"]),
  action: Schema.Literals(["apk", "ota", "skip", "fail"]),
  status: Schema.String,
  versionCode: Schema.optional(Schema.Int),
  reason: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
  startedAt: Schema.optional(Schema.Number),
  finishedAt: Schema.optional(Schema.Number),
  logFile: Schema.optional(Schema.String),
});

const BuildProgressSchema = Schema.Struct({
  version: Schema.Literal(1),
  state: Schema.Literals(["running", "completed", "failed", "skipped"]),
  sourceSha: Schema.NonEmptyString,
  commitSubject: Schema.optional(Schema.String),
  pid: Schema.Int,
  attemptId: Schema.optional(Schema.String),
  attempt: Schema.optional(Schema.Int),
  stage: Schema.String,
  stageStartedAt: Schema.optional(Schema.Number),
  startedAt: Schema.Number,
  updatedAt: Schema.Number,
  activeVariant: Schema.optional(Schema.Literals(["plus", "lite"])),
  activeLogFile: Schema.optional(Schema.String),
  heavyQueue: Schema.optional(ProgressHeavyQueueSchema),
  jobs: Schema.optional(Schema.Array(ProgressJobSchema)),
  error: Schema.optional(Schema.Struct({ stage: Schema.String, message: Schema.String })),
});

const WatcherStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  lastCompletedSha: Schema.optional(Schema.String),
  lastAttemptedSha: Schema.optional(Schema.String),
  lastExitCode: Schema.optional(Schema.NullOr(Schema.Int)),
  activeBuildPid: Schema.optional(Schema.Int),
  activeBuildSha: Schema.optional(Schema.String),
  activeBuildStartedAt: Schema.optional(Schema.Number),
  activeBuildAttemptId: Schema.optional(Schema.String),
  updatedAt: Schema.optional(Schema.String),
});

const WatcherHeartbeatSchema = Schema.Struct({
  at: Schema.Number,
  pid: Schema.Int,
  sha: Schema.NullOr(Schema.String),
});

const FailureRecordSchema = Schema.Struct({
  sourceSha: Schema.String,
  stage: Schema.String,
  message: Schema.String,
  recordedAt: Schema.optional(Schema.String),
  terminal: Schema.optional(Schema.Boolean),
});

const IntentItemSchema = Schema.Struct({
  sourceSha: Schema.NonEmptyString,
  variant: Schema.Literals(["plus", "lite"]),
  kind: Schema.Literals(["apk", "ota"]),
});

const BuildOutcomeSchema = Schema.Struct({
  sha: Schema.optional(Schema.String),
  pid: Schema.optional(Schema.Int),
  attemptId: Schema.optional(Schema.String),
  exitCode: Schema.optional(Schema.Int),
  skipped: Schema.optional(Schema.Boolean),
});

const decodeProgress = Schema.decodeUnknownOption(Schema.fromJsonString(BuildProgressSchema));
const decodeWatcherState = Schema.decodeUnknownOption(Schema.fromJsonString(WatcherStateSchema));
const decodeHeartbeat = Schema.decodeUnknownOption(Schema.fromJsonString(WatcherHeartbeatSchema));
const decodeFailureRecord = Schema.decodeUnknownOption(Schema.fromJsonString(FailureRecordSchema));
const decodeIntentItem = Schema.decodeUnknownOption(Schema.fromJsonString(IntentItemSchema));
const decodeBuildOutcome = Schema.decodeUnknownOption(Schema.fromJsonString(BuildOutcomeSchema));

const tryIo = <A>(read: () => Promise<A>) =>
  Effect.tryPromise({ try: read, catch: () => "io_unavailable" as const });

const readFileOpt = (filePath: string) =>
  tryIo(() => NodeFSP.readFile(filePath, "utf8")).pipe(Effect.option);

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function sanitizeBuildText(raw: string, maxChars = MAX_LINE_CHARS): string {
  const withoutAnsi = raw.replace(ANSI_ESCAPE_PATTERN, "").replace(/\r\n/g, "\n");
  const visible = withoutAnsi
    .split("\n")
    .map((line) => {
      const trimmedCr = line.replace(/\r+$/, "");
      const segments = trimmedCr.split("\r");
      return (segments[segments.length - 1] ?? "").trim();
    })
    .filter((line) => line.length > 0)
    .join(" ")
    .trim();
  if (!visible) return "";
  const redacted = visible
    .replace(
      /(?:[A-Za-z]:[\\/]|\/(?:Users|home|srv|tmp|var|opt|root|etc)[\\/])(?:[^\\/\s"'<>|:]+[\\/])+([^\\/\s"'<>|:]+)/g,
      "$1",
    )
    .replace(/\s+/g, " ")
    .trim();
  return redacted.length > maxChars ? `${redacted.slice(0, maxChars - 1)}…` : redacted;
}

export function extractBuildTaskFromLog(lines: ReadonlyArray<string>): string | null {
  let fallbackTask: string | null = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i] ?? "";
    const gradleTask = /^> Task\s+(:[^\s]+)(?:\s+(.*))?$/.exec(line);
    if (gradleTask?.[1]) {
      const suffix = gradleTask[2]?.trim() ?? "";
      const skipped = /^(?:UP-TO-DATE|NO-SOURCE|FROM-CACHE|SKIPPED)\b/.test(suffix);
      if (!skipped) return gradleTask[1];
      fallbackTask ??= gradleTask[1];
      continue;
    }
    if (/^(?:Running|Skipping) expo prebuild\b/i.test(line)) return line;
    if (/^(?:Verified:|Copied signed APK)/i.test(line)) return line;
    if (
      /^(?:Android Bundled\b|Starting Metro Bundler\b|Exporting\.\.\.|Bundling\.\.\.)/i.test(line)
    ) {
      return line;
    }
    if (/^(?:Progress:\s+resolved\b|Packages:\s+[+-]|Done in\s+)/i.test(line)) return line;
    if (/^(?:Updating files:\s+\d+%|HEAD is now at\b|Preparing worktree\b)/i.test(line)) {
      return line;
    }
    if (/^Heavy jobs on this PC take turns\b/i.test(line)) {
      return "Waiting in heavy-job queue";
    }
  }
  return fallbackTask;
}

function inferStageFromLogName(fileName: string): {
  readonly stage: string;
  readonly activeVariant: "plus" | "lite" | null;
} {
  const suffix = fileName.slice(11, -".log".length);
  if (suffix === "build-apk-plus" || suffix === "pack-ota-plus") {
    return { stage: "building", activeVariant: "plus" };
  }
  if (suffix === "build-apk-lite" || suffix === "pack-ota-lite") {
    return { stage: "building", activeVariant: "lite" };
  }
  if (suffix === "planner") return { stage: "planner", activeVariant: null };
  if (suffix === "install") return { stage: "install", activeVariant: null };
  if (suffix === "worktree" || suffix === "prune")
    return { stage: "worktree", activeVariant: null };
  return { stage: "building", activeVariant: null };
}

const findLatestLogForSha = Effect.fn("AndroidReleaseBuildStatus.findLatestLogForSha")(function* (
  releaseDir: string,
  shortSha: string,
) {
  const logsDir = NodePath.join(releaseDir, "logs");
  const entries = yield* tryIo(() => NodeFSP.readdir(logsDir)).pipe(
    Effect.orElseSucceed(() => [] as Array<string>),
  );
  const matching = entries.filter(
    (name) => name.startsWith(`${shortSha}-`) && SAFE_LOG_FILE_PATTERN.test(name),
  );
  let best: { readonly name: string; readonly mtimeMs: number } | undefined;
  for (const name of matching) {
    const stat = yield* tryIo(() => NodeFSP.stat(NodePath.join(logsDir, name))).pipe(Effect.option);
    if (Option.isNone(stat) || !stat.value.isFile()) continue;
    if (!best || stat.value.mtimeMs > best.mtimeMs) {
      best = { name, mtimeMs: stat.value.mtimeMs };
    }
  }
  return best?.name;
});

interface BoundedLogTail {
  readonly logUpdatedAt: number | null;
  readonly logTail: ReadonlyArray<string>;
  readonly currentTask: string | null;
}

const EMPTY_LOG_TAIL: BoundedLogTail = {
  logUpdatedAt: null,
  logTail: [],
  currentTask: null,
};

const readBoundedLogTail = Effect.fn("AndroidReleaseBuildStatus.readBoundedLogTail")(function* (
  releaseDir: string,
  logFileName: string | undefined,
): Effect.fn.Return<BoundedLogTail> {
  if (!logFileName || !SAFE_LOG_FILE_PATTERN.test(logFileName)) {
    return EMPTY_LOG_TAIL;
  }
  const fullPath = NodePath.join(releaseDir, "logs", logFileName);
  const result = yield* tryIo(async (): Promise<BoundedLogTail> => {
    const handle = await NodeFSP.open(fullPath, "r");
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) return EMPTY_LOG_TAIL;
      const toRead = Math.min(stat.size, MAX_LOG_TAIL_BYTES);
      const start = Math.max(0, stat.size - toRead);
      const buffer = Buffer.alloc(toRead);
      if (toRead > 0) await handle.read(buffer, 0, toRead, start);
      const text = buffer.toString("utf8");
      const rawLines = text.split(/\r?\n/);
      // Drop a partial first line when reading from the middle of a larger log.
      if (start > 0 && rawLines.length > 1) rawLines.shift();
      const lines = rawLines
        .map((line) => sanitizeBuildText(line))
        .filter((line) => line.length > 0);
      return {
        logUpdatedAt: Math.round(stat.mtimeMs),
        logTail: lines.slice(-MAX_LOG_LINES),
        currentTask: extractBuildTaskFromLog(lines),
      };
    } finally {
      await handle.close();
    }
  }).pipe(Effect.option);
  return Option.getOrElse(result, () => EMPTY_LOG_TAIL);
});

const hasMatchingOutcome = Effect.fn("AndroidReleaseBuildStatus.hasMatchingOutcome")(function* (
  releaseDir: string,
  sha: string,
  pid: number,
  attemptId: string | undefined,
) {
  const outcomePath = NodePath.join(releaseDir, "builds", `${sha}-${pid}.json`);
  const raw = yield* readFileOpt(outcomePath);
  if (Option.isNone(raw)) return false;
  const parsed = decodeBuildOutcome(raw.value);
  if (Option.isNone(parsed)) return false;
  const outcome = parsed.value;
  if (outcome.attemptId && attemptId && outcome.attemptId !== attemptId) return false;
  return outcome.skipped === true || typeof outcome.exitCode === "number";
});

const readLatestFailureForSha = Effect.fn("AndroidReleaseBuildStatus.readLatestFailureForSha")(
  function* (releaseDir: string, sha: string) {
    const failuresDir = NodePath.join(releaseDir, "failures");
    const prefix = sha.slice(0, 12);
    const entries = yield* tryIo(() => NodeFSP.readdir(failuresDir)).pipe(
      Effect.orElseSucceed(() => [] as Array<string>),
    );
    const matching = entries.filter((name) => name.startsWith(prefix) && name.endsWith(".json"));
    let newest:
      | { readonly mtimeMs: number; readonly stage: string; readonly message: string }
      | undefined;
    for (const name of matching) {
      const fullPath = NodePath.join(failuresDir, name);
      const stat = yield* tryIo(() => NodeFSP.stat(fullPath)).pipe(Effect.option);
      if (Option.isNone(stat) || !stat.value.isFile()) continue;
      const raw = yield* readFileOpt(fullPath);
      if (Option.isNone(raw)) continue;
      const parsed = decodeFailureRecord(raw.value);
      if (Option.isNone(parsed)) continue;
      if (parsed.value.sourceSha !== sha || parsed.value.terminal === false) continue;
      if (!newest || stat.value.mtimeMs > newest.mtimeMs) {
        newest = {
          mtimeMs: stat.value.mtimeMs,
          stage: parsed.value.stage,
          message: sanitizeBuildText(parsed.value.message, 260) || parsed.value.stage,
        };
      }
    }
    return newest ? { stage: newest.stage, message: newest.message } : null;
  },
);

interface DeliveryIntentSummary {
  readonly variant: "plus" | "lite";
  readonly kind: "apk" | "ota";
  readonly sourceSha: string;
  readonly state: string;
  readonly versionCode: number | null;
  readonly since: number;
  readonly reason: string | null;
  readonly jobState: string | null;
}

const readDeliveryIntents = Effect.fn("AndroidReleaseBuildStatus.readDeliveryIntents")(function* (
  sql: SqlClient.SqlClient,
) {
  const rows = yield* sql<{
    target: string;
    state: string;
    version: number | null;
    since: number;
    reason: string | null;
    item: string;
    job_state: string | null;
  }>`SELECT i.target, i.state, i.version, i.since, i.reason, i.item, j.state AS job_state
     FROM android_release_intent i
     LEFT JOIN android_update_mailbox_jobs j ON j.job_id = i.job
     WHERE (i.target IN ('plus', 'lite') AND i.winner = 1)
        OR (i.target IN ('plus-ota', 'lite-ota') AND i.state IN ('pending', 'offered', 'imported', 'failed', 'held'))
     ORDER BY i.since DESC`.pipe(Effect.orElseSucceed(() => []));

  const byVariant = new Map<"plus" | "lite", DeliveryIntentSummary>();
  for (const row of rows) {
    const decoded = decodeIntentItem(row.item);
    if (Option.isNone(decoded)) continue;
    const { variant, kind, sourceSha } = decoded.value;
    const existing = byVariant.get(variant);
    if (existing && existing.since >= row.since) continue;
    byVariant.set(variant, {
      variant,
      kind,
      sourceSha,
      state: row.state,
      versionCode: row.version,
      since: row.since,
      reason: row.reason ? sanitizeBuildText(row.reason, 200) || null : null,
      jobState: row.job_state,
    });
  }
  return byVariant;
});

function deliveryPhaseForIntent(intent: DeliveryIntentSummary): string | null {
  if (intent.state === "installed" || intent.state === "imported" || intent.state === "staged") {
    return intent.state;
  }
  if (intent.state === "offered") {
    return intent.jobState === "downloaded" ? "downloading" : "offered";
  }
  if (intent.state === "pending") return "verifying";
  if (intent.state === "failed" || intent.state === "held") return intent.state;
  return null;
}

function isInFlightDelivery(intent: DeliveryIntentSummary, nowMs: number): boolean {
  if (nowMs - intent.since >= RECENT_WINDOW_MS) return false;
  if (intent.state === "pending") return true;
  if (intent.state === "offered") {
    return ![
      "staged_notified",
      "notifications_disabled",
      "imported",
      "already_imported",
      "failed",
      "revoked",
      "expired",
    ].includes(intent.jobState ?? "");
  }
  return false;
}

export const readAndroidReleaseBuildStatus = Effect.fn("AndroidReleaseDelivery.readBuildStatus")(
  function* (input: {
    readonly releaseDir: string;
    readonly sql: SqlClient.SqlClient;
    readonly isPidAlive?: ((pid: number) => boolean) | undefined;
    readonly systemUptimeMs?: number | undefined;
  }): Effect.fn.Return<AndroidReleaseBuildStatusResponse> {
    const nowMs = yield* Clock.currentTimeMillis;
    const isPidAlive = input.isPidAlive ?? defaultIsPidAlive;
    const bootMs = nowMs - (input.systemUptimeMs ?? NodeOS.uptime() * 1000);

    const [progressRaw, watcherRaw, heartbeatRaw, intents] = yield* Effect.all([
      readFileOpt(NodePath.join(input.releaseDir, "build-progress.json")),
      readFileOpt(NodePath.join(input.releaseDir, "watcher-state.json")),
      readFileOpt(NodePath.join(input.releaseDir, "watcher-heartbeat.json")),
      readDeliveryIntents(input.sql),
    ]);

    const progress = Option.flatMap(progressRaw, decodeProgress);
    const watcher = Option.flatMap(watcherRaw, decodeWatcherState);
    const heartbeat = Option.flatMap(heartbeatRaw, decodeHeartbeat);

    const watcherRunning =
      Option.isSome(heartbeat) &&
      nowMs - heartbeat.value.at < WATCHER_HEARTBEAT_FRESH_MS &&
      isPidAlive(heartbeat.value.pid);

    const lastCompletedSha = Option.isSome(watcher)
      ? (watcher.value.lastCompletedSha ?? null)
      : null;
    const lastCompletedShortSha = lastCompletedSha ? lastCompletedSha.slice(0, 10) : null;

    // Covered by the outer AndroidReleaseDelivery.readBuildStatus span.
    const isLiveBuildProcess = Effect.fnUntraced(function* (
      sha: string,
      pid: number,
      startedAt: number | undefined,
      attemptId: string | undefined,
    ) {
      if (!isPidAlive(pid)) return false;
      if (startedAt !== undefined && startedAt + 5_000 < bootMs) return false;
      if (yield* hasMatchingOutcome(input.releaseDir, sha, pid, attemptId)) return false;
      return true;
    });

    // 1. Live running build from build-progress.json.
    if (
      Option.isSome(progress) &&
      progress.value.state === "running" &&
      (yield* isLiveBuildProcess(
        progress.value.sourceSha,
        progress.value.pid,
        progress.value.startedAt,
        progress.value.attemptId,
      ))
    ) {
      const p = progress.value;
      const shortSha = p.sourceSha.slice(0, 10);
      const activeLog =
        p.activeLogFile && SAFE_LOG_FILE_PATTERN.test(p.activeLogFile)
          ? p.activeLogFile
          : yield* findLatestLogForSha(input.releaseDir, shortSha);
      const log = yield* readBoundedLogTail(input.releaseDir, activeLog);

      const jobs: Array<AndroidReleaseBuildJobStatus> = (p.jobs ?? []).map((job) => {
        const intent = intents.get(job.variant);
        const deliveryState =
          intent && intent.sourceSha === p.sourceSha ? deliveryPhaseForIntent(intent) : null;
        return {
          variant: job.variant,
          action: job.action,
          status: job.status,
          versionCode:
            job.versionCode ?? (intent?.sourceSha === p.sourceSha ? intent.versionCode : null),
          reason: job.reason ? sanitizeBuildText(job.reason, 200) || null : null,
          summary: job.summary ? sanitizeBuildText(job.summary, 200) || null : null,
          startedAt: job.startedAt ?? null,
          finishedAt: job.finishedAt ?? null,
          deliveryState,
        };
      });

      return {
        configured: true,
        watcherRunning,
        lastCompletedSha,
        lastCompletedShortSha,
        build: {
          state: "building",
          sourceSha: p.sourceSha,
          shortSha,
          commitSubject: p.commitSubject ? sanitizeBuildText(p.commitSubject, 140) || null : null,
          attempt: p.attempt ?? 1,
          stage: p.stage,
          stageStartedAt: p.stageStartedAt ?? null,
          startedAt: p.startedAt,
          updatedAt: Math.max(p.updatedAt, log.logUpdatedAt ?? 0),
          activeVariant: p.activeVariant ?? null,
          currentTask: log.currentTask,
          heavyQueue: p.heavyQueue
            ? {
                state: p.heavyQueue.state,
                label: sanitizeBuildText(p.heavyQueue.label, 80) || p.heavyQueue.label,
                since: p.heavyQueue.since,
                waitingForMemory: p.heavyQueue.waitingForMemory === true,
                aheadCount: p.heavyQueue.aheadCount ?? 0,
                running: (p.heavyQueue.running ?? []).map((row) => ({
                  kind: row.kind,
                  label: sanitizeBuildText(row.label, 80) || row.kind,
                  minutes: row.minutes,
                })),
              }
            : null,
          jobs,
          logUpdatedAt: log.logUpdatedAt,
          logTail: log.logTail,
          error: null,
        },
      };
    }

    // 2. Fallback live running build from watcher-state.json (works even with older runner scripts).
    if (
      Option.isSome(watcher) &&
      watcher.value.activeBuildPid !== undefined &&
      watcher.value.activeBuildSha &&
      (yield* isLiveBuildProcess(
        watcher.value.activeBuildSha,
        watcher.value.activeBuildPid,
        watcher.value.activeBuildStartedAt,
        watcher.value.activeBuildAttemptId,
      ))
    ) {
      const sha = watcher.value.activeBuildSha;
      const shortSha = sha.slice(0, 10);
      const activeLog = yield* findLatestLogForSha(input.releaseDir, shortSha);
      const inferred = activeLog
        ? inferStageFromLogName(activeLog)
        : { stage: "starting", activeVariant: null };
      const log = yield* readBoundedLogTail(input.releaseDir, activeLog);
      const startedAt = watcher.value.activeBuildStartedAt ?? nowMs;
      return {
        configured: true,
        watcherRunning,
        lastCompletedSha,
        lastCompletedShortSha,
        build: {
          state: "building",
          sourceSha: sha,
          shortSha,
          commitSubject: null,
          attempt: 1,
          stage: inferred.stage,
          stageStartedAt: null,
          startedAt,
          updatedAt: log.logUpdatedAt ?? startedAt,
          activeVariant: inferred.activeVariant,
          currentTask: log.currentTask,
          heavyQueue: null,
          jobs: [],
          logUpdatedAt: log.logUpdatedAt,
          logTail: log.logTail,
          error: null,
        },
      };
    }

    // Resolve any recent unresolved build failure first so an in-flight delivery
    // from the same commit (partial failure) or an older commit cannot mask it.
    let recentBuildFailure: AndroidReleaseBuildSnapshot | null = null;
    if (
      Option.isSome(progress) &&
      progress.value.state === "failed" &&
      progress.value.sourceSha !== lastCompletedSha &&
      nowMs - progress.value.updatedAt < RECENT_WINDOW_MS
    ) {
      const p = progress.value;
      const error = p.error
        ? {
            stage: p.error.stage,
            message: sanitizeBuildText(p.error.message, 260) || p.error.stage,
          }
        : yield* readLatestFailureForSha(input.releaseDir, p.sourceSha);
      const jobs: Array<AndroidReleaseBuildJobStatus> = (p.jobs ?? []).map((job) => {
        const intent = intents.get(job.variant);
        const matchingIntent = intent && intent.sourceSha === p.sourceSha ? intent : undefined;
        return {
          variant: job.variant,
          action: job.action,
          status: job.status,
          versionCode: job.versionCode ?? matchingIntent?.versionCode ?? null,
          reason: job.reason ? sanitizeBuildText(job.reason, 200) || null : null,
          summary: job.summary ? sanitizeBuildText(job.summary, 200) || null : null,
          startedAt: job.startedAt ?? null,
          finishedAt: job.finishedAt ?? null,
          deliveryState: matchingIntent ? deliveryPhaseForIntent(matchingIntent) : null,
        };
      });
      recentBuildFailure = {
        state: "failed",
        sourceSha: p.sourceSha,
        shortSha: p.sourceSha.slice(0, 10),
        commitSubject: p.commitSubject ? sanitizeBuildText(p.commitSubject, 140) || null : null,
        attempt: p.attempt ?? 1,
        stage: error?.stage ?? p.stage,
        stageStartedAt: p.stageStartedAt ?? null,
        startedAt: p.startedAt,
        updatedAt: p.updatedAt,
        activeVariant: null,
        currentTask: null,
        heavyQueue: null,
        jobs,
        logUpdatedAt: null,
        logTail: [],
        error,
      };
    } else if (
      Option.isSome(watcher) &&
      watcher.value.lastAttemptedSha &&
      watcher.value.lastAttemptedSha !== lastCompletedSha &&
      typeof watcher.value.lastExitCode === "number" &&
      watcher.value.lastExitCode !== 0
    ) {
      const updatedAt = watcher.value.updatedAt ? Date.parse(watcher.value.updatedAt) : Number.NaN;
      // A newer completed/skipped progress (same SHA retried or a newer commit) supersedes an older watcher failure.
      const supersededByProgress =
        Option.isSome(progress) &&
        (progress.value.state === "completed" || progress.value.state === "skipped") &&
        Number.isFinite(updatedAt) &&
        progress.value.updatedAt >= updatedAt;
      if (
        Number.isFinite(updatedAt) &&
        !supersededByProgress &&
        nowMs - updatedAt < RECENT_WINDOW_MS
      ) {
        const sha = watcher.value.lastAttemptedSha;
        const error = yield* readLatestFailureForSha(input.releaseDir, sha);
        if (error) {
          recentBuildFailure = {
            state: "failed",
            sourceSha: sha,
            shortSha: sha.slice(0, 10),
            commitSubject: null,
            attempt: 1,
            stage: error.stage,
            stageStartedAt: null,
            startedAt: updatedAt,
            updatedAt,
            activeVariant: null,
            currentTask: null,
            heavyQueue: null,
            jobs: [],
            logUpdatedAt: null,
            logTail: [],
            error,
          };
        }
      }
    }

    // 3. Build finished and artifacts are currently being verified or offered for download.
    const activeDeliveries = [...intents.values()]
      .filter((intent) => isInFlightDelivery(intent, nowMs))
      .toSorted((left, right) => right.since - left.since);
    const newestDelivery = activeDeliveries[0];

    if (
      recentBuildFailure &&
      (!newestDelivery ||
        recentBuildFailure.sourceSha === newestDelivery.sourceSha ||
        recentBuildFailure.updatedAt >= newestDelivery.since)
    ) {
      return {
        configured: true,
        watcherRunning,
        lastCompletedSha,
        lastCompletedShortSha,
        build: recentBuildFailure,
      };
    }

    if (newestDelivery) {
      const deliverySha = newestDelivery.sourceSha;
      const intentsForSha = [...intents.values()].filter(
        (intent) => intent.sourceSha === deliverySha,
      );
      const intentByVariant = new Map(intentsForSha.map((intent) => [intent.variant, intent]));
      const matchingProgress =
        Option.isSome(progress) && progress.value.sourceSha === deliverySha
          ? progress.value
          : undefined;

      const jobs: Array<AndroidReleaseBuildJobStatus> = [];
      const seenVariants = new Set<"plus" | "lite">();
      for (const job of matchingProgress?.jobs ?? []) {
        seenVariants.add(job.variant);
        const intent = intentByVariant.get(job.variant);
        const deliveryFailed = intent?.state === "failed" || intent?.state === "held";
        jobs.push({
          variant: job.variant,
          action: intent?.kind ?? job.action,
          status: intent ? "published" : job.status,
          versionCode: intent?.versionCode ?? job.versionCode ?? null,
          reason:
            (deliveryFailed ? intent.reason : null) ??
            (job.reason ? sanitizeBuildText(job.reason, 200) || null : null) ??
            intent?.reason ??
            null,
          summary: job.summary ? sanitizeBuildText(job.summary, 200) || null : null,
          startedAt: job.startedAt ?? null,
          finishedAt: job.finishedAt ?? intent?.since ?? null,
          deliveryState: intent ? deliveryPhaseForIntent(intent) : null,
        });
      }
      for (const intent of intentsForSha) {
        if (seenVariants.has(intent.variant)) continue;
        jobs.push({
          variant: intent.variant,
          action: intent.kind,
          status: "published",
          versionCode: intent.versionCode,
          reason: intent.reason,
          summary: null,
          startedAt: null,
          finishedAt: intent.since,
          deliveryState: deliveryPhaseForIntent(intent),
        });
      }

      const failedDelivery = intentsForSha.find(
        (intent) => intent.state === "failed" || intent.state === "held",
      );
      return {
        configured: true,
        watcherRunning,
        lastCompletedSha,
        lastCompletedShortSha,
        build: {
          state: failedDelivery ? "failed" : "delivering",
          sourceSha: deliverySha,
          shortSha: deliverySha.slice(0, 10),
          commitSubject: matchingProgress?.commitSubject
            ? sanitizeBuildText(matchingProgress.commitSubject, 140) || null
            : null,
          attempt: matchingProgress?.attempt ?? 1,
          stage: failedDelivery ? `deliver-${failedDelivery.variant}` : "delivering",
          stageStartedAt: newestDelivery.since,
          startedAt: matchingProgress?.startedAt ?? newestDelivery.since,
          updatedAt: nowMs,
          activeVariant: null,
          currentTask: null,
          heavyQueue: null,
          jobs,
          logUpdatedAt: null,
          logTail: [],
          error: failedDelivery
            ? {
                stage: `deliver-${failedDelivery.variant}`,
                message: failedDelivery.reason ?? `Delivery ${failedDelivery.state}`,
              }
            : null,
        },
      };
    }

    // Bridge the brief gap between publishRelease and the server's 45s delivery drain.
    if (
      Option.isSome(progress) &&
      progress.value.state === "completed" &&
      nowMs - progress.value.updatedAt < RECENT_COMPLETE_DELIVERY_GRACE_MS
    ) {
      const published = (progress.value.jobs ?? []).filter((job) => job.status === "published");
      const awaitingDrain = published.filter((job) => {
        const intent = intents.get(job.variant);
        return !intent || intent.sourceSha !== progress.value.sourceSha;
      });
      if (awaitingDrain.length > 0) {
        const p = progress.value;
        const intentsForSha = [...intents.values()].filter(
          (intent) => intent.sourceSha === p.sourceSha,
        );
        const failedDelivery = intentsForSha.find(
          (intent) => intent.state === "failed" || intent.state === "held",
        );
        const intentByVariant = new Map(intentsForSha.map((intent) => [intent.variant, intent]));
        const jobs: Array<AndroidReleaseBuildJobStatus> = failedDelivery
          ? (p.jobs ?? []).map((job) => {
              const intent = intentByVariant.get(job.variant);
              const isFailedIntent = intent?.state === "failed" || intent?.state === "held";
              return {
                variant: job.variant,
                action: intent?.kind ?? job.action,
                status: job.status,
                versionCode: intent?.versionCode ?? job.versionCode ?? null,
                reason:
                  (isFailedIntent ? intent.reason : null) ??
                  (job.reason ? sanitizeBuildText(job.reason, 200) || null : null) ??
                  intent?.reason ??
                  null,
                summary: job.summary ? sanitizeBuildText(job.summary, 200) || null : null,
                startedAt: job.startedAt ?? null,
                finishedAt: job.finishedAt ?? intent?.since ?? null,
                deliveryState: intent
                  ? deliveryPhaseForIntent(intent)
                  : job.status === "published"
                    ? "verifying"
                    : null,
              };
            })
          : awaitingDrain.map((job) => ({
              variant: job.variant,
              action: job.action,
              status: "published",
              versionCode: job.versionCode ?? null,
              reason: job.reason ? sanitizeBuildText(job.reason, 200) || null : null,
              summary: job.summary ? sanitizeBuildText(job.summary, 200) || null : null,
              startedAt: job.startedAt ?? null,
              finishedAt: job.finishedAt ?? null,
              deliveryState: "verifying",
            }));
        return {
          configured: true,
          watcherRunning,
          lastCompletedSha,
          lastCompletedShortSha,
          build: {
            state: failedDelivery ? "failed" : "delivering",
            sourceSha: p.sourceSha,
            shortSha: p.sourceSha.slice(0, 10),
            commitSubject: p.commitSubject ? sanitizeBuildText(p.commitSubject, 140) || null : null,
            attempt: p.attempt ?? 1,
            stage: failedDelivery ? `deliver-${failedDelivery.variant}` : "delivering",
            stageStartedAt: p.updatedAt,
            startedAt: p.startedAt,
            updatedAt: p.updatedAt,
            activeVariant: null,
            currentTask: null,
            heavyQueue: null,
            jobs,
            logUpdatedAt: null,
            logTail: [],
            error: failedDelivery
              ? {
                  stage: `deliver-${failedDelivery.variant}`,
                  message: failedDelivery.reason ?? `Delivery ${failedDelivery.state}`,
                }
              : null,
          },
        };
      }
    }

    if (recentBuildFailure) {
      return {
        configured: true,
        watcherRunning,
        lastCompletedSha,
        lastCompletedShortSha,
        build: recentBuildFailure,
      };
    }

    return {
      configured: true,
      watcherRunning,
      lastCompletedSha,
      lastCompletedShortSha,
      build: null,
    };
  },
);
