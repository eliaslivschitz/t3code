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
  attemptId: Schema.optional(Schema.String),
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
  reason: Schema.optional(Schema.String),
  startedAt: Schema.optional(Schema.String),
  finishedAt: Schema.optional(Schema.String),
});

type DecodedProgress = typeof BuildProgressSchema.Type;
type DecodedProgressJob = typeof ProgressJobSchema.Type;
type DecodedBuildOutcome = typeof BuildOutcomeSchema.Type;

const MAX_RECENT_STATE_FILES = 50;
const FAILURE_STAMP_PATTERN = /^[0-9a-f]{12}-(\d{10,16})-/;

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

interface ParsedBuildOutcome {
  readonly sha: string | null;
  readonly pid: number | null;
  readonly attemptId: string | null;
  readonly exitCode: number | null;
  readonly skipped: boolean;
  readonly reason: string | null;
  readonly finishedAtMs: number;
}

function isBusyOrDrySkipOutcome(outcome: {
  readonly skipped?: boolean | undefined;
  readonly reason?: string | null | undefined;
}): boolean {
  return (
    outcome.skipped === true &&
    (outcome.reason === "lock-busy" ||
      outcome.reason === "worktree-busy" ||
      outcome.reason === "dry-run")
  );
}

function isSuccessfulOutcome(outcome: {
  readonly skipped?: boolean | undefined;
  readonly reason?: string | null | undefined;
  readonly exitCode?: number | null | undefined;
}): boolean {
  return (
    (outcome.skipped !== true && outcome.exitCode === 0) ||
    (outcome.skipped === true && outcome.reason === "irrelevant")
  );
}

function parseTimestampMs(
  iso: string | undefined,
  mtimeMs: number,
  nowMs: number,
  fileName?: string,
): number | null {
  if (iso) {
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (fileName) {
    const match = FAILURE_STAMP_PATTERN.exec(fileName);
    if (match?.[1]) {
      const stamp = Number(match[1]);
      if (Number.isFinite(stamp)) return stamp;
    }
  }
  if (Math.abs(nowMs - mtimeMs) < RECENT_WINDOW_MS) {
    return Math.round(mtimeMs);
  }
  return null;
}

function toParsedOutcome(
  outcome: DecodedBuildOutcome,
  mtimeMs: number,
  nowMs: number,
): ParsedBuildOutcome {
  return {
    sha: outcome.sha ?? null,
    pid: outcome.pid ?? null,
    attemptId: outcome.attemptId ?? null,
    exitCode: outcome.exitCode ?? null,
    skipped: outcome.skipped === true,
    reason: outcome.reason ?? null,
    finishedAtMs: parseTimestampMs(outcome.finishedAt, mtimeMs, nowMs) ?? nowMs,
  };
}

const readMatchingOutcome = Effect.fn("AndroidReleaseBuildStatus.readMatchingOutcome")(function* (
  releaseDir: string,
  sha: string,
  pid: number,
  attemptId: string | undefined,
  nowMs: number,
): Effect.fn.Return<ParsedBuildOutcome | null> {
  const outcomePath = NodePath.join(releaseDir, "builds", `${sha}-${pid}.json`);
  const stat = yield* tryIo(() => NodeFSP.stat(outcomePath)).pipe(Effect.option);
  if (Option.isNone(stat) || !stat.value.isFile()) return null;
  const raw = yield* readFileOpt(outcomePath);
  if (Option.isNone(raw)) return null;
  const parsed = decodeBuildOutcome(raw.value);
  if (Option.isNone(parsed)) return null;
  const outcome = parsed.value;
  if (outcome.attemptId && attemptId && outcome.attemptId !== attemptId) return null;
  if (outcome.skipped !== true && typeof outcome.exitCode !== "number") return null;
  return toParsedOutcome(outcome, stat.value.mtimeMs, nowMs);
});

const readRecentBuildOutcomes = Effect.fn("AndroidReleaseBuildStatus.readRecentBuildOutcomes")(
  function* (
    releaseDir: string,
    nowMs: number,
  ): Effect.fn.Return<ReadonlyArray<ParsedBuildOutcome>> {
    const buildsDir = NodePath.join(releaseDir, "builds");
    const entries = yield* tryIo(() => NodeFSP.readdir(buildsDir)).pipe(
      Effect.orElseSucceed(() => [] as Array<string>),
    );
    const jsonNames = entries.filter((name) => name.endsWith(".json"));
    const stats: Array<{ readonly name: string; readonly mtimeMs: number }> = [];
    for (const name of jsonNames) {
      const stat = yield* tryIo(() => NodeFSP.stat(NodePath.join(buildsDir, name))).pipe(
        Effect.option,
      );
      if (Option.isNone(stat) || !stat.value.isFile()) continue;
      if (nowMs - stat.value.mtimeMs >= RECENT_WINDOW_MS) continue;
      stats.push({ name, mtimeMs: stat.value.mtimeMs });
    }
    stats.sort((left, right) => right.mtimeMs - left.mtimeMs);
    const results: Array<ParsedBuildOutcome> = [];
    for (const item of stats.slice(0, MAX_RECENT_STATE_FILES)) {
      const raw = yield* readFileOpt(NodePath.join(buildsDir, item.name));
      if (Option.isNone(raw)) continue;
      const parsed = decodeBuildOutcome(raw.value);
      if (Option.isNone(parsed)) continue;
      const outcome = parsed.value;
      if (outcome.skipped !== true && typeof outcome.exitCode !== "number") continue;
      const summary = toParsedOutcome(outcome, item.mtimeMs, nowMs);
      if (nowMs - summary.finishedAtMs >= RECENT_WINDOW_MS) continue;
      results.push(summary);
    }
    return results;
  },
);

const readLatestSuccessAtForSha = Effect.fn("AndroidReleaseBuildStatus.readLatestSuccessAtForSha")(
  function* (releaseDir: string, sha: string, nowMs: number): Effect.fn.Return<number | null> {
    const buildsDir = NodePath.join(releaseDir, "builds");
    const prefix = `${sha}-`;
    const entries = yield* tryIo(() => NodeFSP.readdir(buildsDir)).pipe(
      Effect.orElseSucceed(() => [] as Array<string>),
    );
    const matching = entries.filter((name) => name.startsWith(prefix) && name.endsWith(".json"));
    let latest: number | null = null;
    for (const name of matching) {
      const fullPath = NodePath.join(buildsDir, name);
      const stat = yield* tryIo(() => NodeFSP.stat(fullPath)).pipe(Effect.option);
      if (Option.isNone(stat) || !stat.value.isFile()) continue;
      const raw = yield* readFileOpt(fullPath);
      if (Option.isNone(raw)) continue;
      const parsed = decodeBuildOutcome(raw.value);
      if (Option.isNone(parsed)) continue;
      if (!isSuccessfulOutcome(parsed.value)) continue;
      const finishedAt = parsed.value.finishedAt ? Date.parse(parsed.value.finishedAt) : Number.NaN;
      const at = Number.isFinite(finishedAt)
        ? finishedAt
        : Math.abs(nowMs - stat.value.mtimeMs) < 365 * 24 * 3_600_000
          ? Math.round(stat.value.mtimeMs)
          : null;
      if (at !== null && (latest === null || at > latest)) {
        latest = at;
      }
    }
    return latest;
  },
);

interface TerminalFailureSummary {
  readonly sourceSha: string;
  readonly stage: string;
  readonly message: string;
  readonly attemptId: string | null;
  readonly at: number | null;
  readonly mtimeMs: number;
}

const readRecentTerminalFailures = Effect.fn(
  "AndroidReleaseBuildStatus.readRecentTerminalFailures",
)(function* (
  releaseDir: string,
  nowMs: number,
): Effect.fn.Return<ReadonlyArray<TerminalFailureSummary>> {
  const failuresDir = NodePath.join(releaseDir, "failures");
  const entries = yield* tryIo(() => NodeFSP.readdir(failuresDir)).pipe(
    Effect.orElseSucceed(() => [] as Array<string>),
  );
  const jsonNames = entries.filter((name) => name.endsWith(".json"));
  const stats: Array<{ readonly name: string; readonly mtimeMs: number }> = [];
  for (const name of jsonNames) {
    const stat = yield* tryIo(() => NodeFSP.stat(NodePath.join(failuresDir, name))).pipe(
      Effect.option,
    );
    if (Option.isNone(stat) || !stat.value.isFile()) continue;
    if (nowMs - stat.value.mtimeMs >= RECENT_WINDOW_MS) continue;
    stats.push({ name, mtimeMs: stat.value.mtimeMs });
  }
  stats.sort((left, right) => right.mtimeMs - left.mtimeMs);
  const results: Array<TerminalFailureSummary> = [];
  for (const item of stats.slice(0, MAX_RECENT_STATE_FILES)) {
    const raw = yield* readFileOpt(NodePath.join(failuresDir, item.name));
    if (Option.isNone(raw)) continue;
    const parsed = decodeFailureRecord(raw.value);
    if (Option.isNone(parsed)) continue;
    if (parsed.value.terminal === false) continue;
    const at = parseTimestampMs(parsed.value.recordedAt, item.mtimeMs, nowMs, item.name);
    if (at !== null && nowMs - at >= RECENT_WINDOW_MS) continue;
    results.push({
      sourceSha: parsed.value.sourceSha,
      stage: parsed.value.stage,
      message: sanitizeBuildText(parsed.value.message, 260) || parsed.value.stage,
      attemptId: parsed.value.attemptId ?? null,
      at,
      mtimeMs: item.mtimeMs,
    });
  }
  results.sort((left, right) => {
    const leftKey = left.at ?? left.mtimeMs;
    const rightKey = right.at ?? right.mtimeMs;
    return rightKey - leftKey;
  });
  return results;
});

interface DeliveryIntentSummary {
  readonly digest: string;
  readonly variant: "plus" | "lite";
  readonly kind: "apk" | "ota";
  readonly sourceSha: string;
  readonly state: string;
  readonly versionCode: number | null;
  readonly since: number;
  readonly reason: string | null;
  readonly jobState: string | null;
  readonly reoffered: boolean;
}

const readDeliveryIntents = Effect.fn("AndroidReleaseBuildStatus.readDeliveryIntents")(function* (
  sql: SqlClient.SqlClient,
) {
  const [rows, reofferedRows] = yield* Effect.all([
    sql<{
      digest: string;
      target: string;
      state: string;
      version: number | null;
      since: number;
      reason: string | null;
      item: string;
      job_state: string | null;
    }>`SELECT i.digest, i.target, i.state, i.version, i.since, i.reason, i.item, j.state AS job_state
       FROM android_release_intent i
       LEFT JOIN android_update_mailbox_jobs j ON j.job_id = i.job
       WHERE (i.target IN ('plus', 'lite') AND i.winner = 1)
          OR (i.target IN ('plus-ota', 'lite-ota') AND i.state IN ('pending', 'offered', 'imported', 'failed', 'held'))
       ORDER BY i.since DESC`.pipe(Effect.orElseSucceed(() => [])),
    sql<{ digest: string }>`SELECT digest FROM android_release_reoffered`.pipe(
      Effect.orElseSucceed(() => []),
    ),
  ]);
  const reofferedDigests = new Set(reofferedRows.map((row) => row.digest));

  const byVariant = new Map<"plus" | "lite", DeliveryIntentSummary>();
  for (const row of rows) {
    const decoded = decodeIntentItem(row.item);
    if (Option.isNone(decoded)) continue;
    const { variant, kind, sourceSha } = decoded.value;
    const existing = byVariant.get(variant);
    if (existing && existing.since >= row.since) continue;
    byVariant.set(variant, {
      digest: row.digest,
      variant,
      kind,
      sourceSha,
      state: row.state,
      versionCode: row.version,
      since: row.since,
      reason: row.reason ? sanitizeBuildText(row.reason, 200) || null : null,
      jobState: row.job_state,
      reoffered: reofferedDigests.has(row.digest),
    });
  }
  return byVariant;
});

function intentMatchesBuildJob(
  intent: DeliveryIntentSummary,
  job: DecodedProgressJob,
  sourceSha: string,
  progressStartedAt: number,
  nowMs: number,
): boolean {
  if (intent.sourceSha !== sourceSha || intent.variant !== job.variant) return false;
  if (job.status === "skipped") {
    return isInFlightDelivery(intent, nowMs);
  }
  if (job.action !== "apk" && job.action !== "ota") return false;
  if (intent.kind !== job.action) return false;
  if (job.versionCode !== undefined && intent.versionCode !== null) {
    if (intent.versionCode !== job.versionCode) return false;
  }
  if (intent.state === "failed" || intent.state === "held") {
    const attemptStart = job.startedAt ?? progressStartedAt;
    if (intent.since < attemptStart) return false;
  }
  return true;
}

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

    const [progressRaw, watcherRaw, heartbeatRaw, intents, recentOutcomes, recentFailures] =
      yield* Effect.all([
        readFileOpt(NodePath.join(input.releaseDir, "build-progress.json")),
        readFileOpt(NodePath.join(input.releaseDir, "watcher-state.json")),
        readFileOpt(NodePath.join(input.releaseDir, "watcher-heartbeat.json")),
        readDeliveryIntents(input.sql),
        readRecentBuildOutcomes(input.releaseDir, nowMs),
        readRecentTerminalFailures(input.releaseDir, nowMs),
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

    const progressOutcome = Option.isSome(progress)
      ? yield* readMatchingOutcome(
          input.releaseDir,
          progress.value.sourceSha,
          progress.value.pid,
          progress.value.attemptId,
          nowMs,
        )
      : null;

    // Covered by the outer AndroidReleaseDelivery.readBuildStatus span.
    const isLiveBuildProcess = Effect.fnUntraced(function* (
      sha: string,
      pid: number,
      startedAt: number | undefined,
      attemptId: string | undefined,
      knownOutcome?: ParsedBuildOutcome | null,
    ) {
      if (!isPidAlive(pid)) return false;
      if (startedAt !== undefined && startedAt + 5_000 < bootMs) return false;
      const outcome =
        knownOutcome !== undefined
          ? knownOutcome
          : yield* readMatchingOutcome(input.releaseDir, sha, pid, attemptId, nowMs);
      if (outcome !== null) return false;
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
        progressOutcome,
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
        const matchingIntent =
          intent && intentMatchesBuildJob(intent, job, p.sourceSha, p.startedAt, nowMs)
            ? intent
            : undefined;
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

    // If the runner already wrote a successful outcome (exitCode 0) while still cleaning up
    // the worktree, treat progress as completed/no-op so an older failure never flashes.
    const effectiveProgress: DecodedProgress | undefined = Option.isSome(progress)
      ? progress.value.state === "running" &&
        progressOutcome !== null &&
        isSuccessfulOutcome(progressOutcome)
        ? {
            ...progress.value,
            state: (progress.value.jobs ?? []).some((job) => job.status === "published")
              ? "completed"
              : "skipped",
            updatedAt: Math.max(progress.value.updatedAt, progressOutcome.finishedAtMs),
          }
        : progress.value
      : undefined;

    const progressIsCleanSuccess = (() => {
      if (!effectiveProgress) return false;
      if (effectiveProgress.state === "completed") {
        return !(progressOutcome !== null && isBusyOrDrySkipOutcome(progressOutcome));
      }
      if (effectiveProgress.state === "skipped") {
        if (progressOutcome !== null) {
          return isSuccessfulOutcome(progressOutcome);
        }
        return effectiveProgress.stage !== "lock" && effectiveProgress.stage !== "worktree";
      }
      return false;
    })();

    const watcherUpdatedAt =
      Option.isSome(watcher) && watcher.value.updatedAt
        ? Date.parse(watcher.value.updatedAt)
        : Number.NaN;

    // Ground-truth completion time of lastCompletedSha so a newer manual retry failure on the
    // same SHA is never hidden, while failures older than that completion stay suppressed.
    let lastCompletedSuccessAt: number | null = null;
    if (lastCompletedSha !== null) {
      const outcomeAt = yield* readLatestSuccessAtForSha(input.releaseDir, lastCompletedSha, nowMs);
      if (outcomeAt !== null) {
        lastCompletedSuccessAt = outcomeAt;
      } else if (
        Option.isSome(watcher) &&
        Number.isFinite(watcherUpdatedAt) &&
        (watcher.value.lastExitCode === 0 ||
          (watcher.value.lastAttemptedSha === lastCompletedSha &&
            watcher.value.lastExitCode !== 1) ||
          (watcher.value.lastAttemptedSha === undefined &&
            watcher.value.lastExitCode === undefined))
      ) {
        lastCompletedSuccessAt = watcherUpdatedAt;
      }
    }

    let latestCleanSuccessAt: number | null = lastCompletedSuccessAt;
    for (const outcome of recentOutcomes) {
      if (!isSuccessfulOutcome(outcome)) continue;
      if (latestCleanSuccessAt === null || outcome.finishedAtMs > latestCleanSuccessAt) {
        latestCleanSuccessAt = outcome.finishedAtMs;
      }
    }
    if (
      progressIsCleanSuccess &&
      effectiveProgress &&
      (latestCleanSuccessAt === null || effectiveProgress.updatedAt > latestCleanSuccessAt)
    ) {
      latestCleanSuccessAt = effectiveProgress.updatedAt;
    }

    const isFailureSuperseded = (failureAt: number): boolean =>
      latestCleanSuccessAt !== null && latestCleanSuccessAt >= failureAt;

    // Resolve the newest unresolved build failure across build-progress.json and terminal
    // failures/*.json using actual failure timestamps (never mutable watcher.updatedAt).
    let progressFailure: {
      readonly at: number;
      readonly attemptId: string | null;
      readonly snapshot: AndroidReleaseBuildSnapshot;
    } | null = null;
    if (
      effectiveProgress &&
      effectiveProgress.state === "failed" &&
      nowMs - effectiveProgress.updatedAt < RECENT_WINDOW_MS &&
      !isFailureSuperseded(effectiveProgress.updatedAt)
    ) {
      const p = effectiveProgress;
      const matchingFailureRecord = recentFailures.find(
        (record) =>
          record.sourceSha === p.sourceSha &&
          (!p.attemptId || !record.attemptId || record.attemptId === p.attemptId),
      );
      const error = p.error
        ? {
            stage: p.error.stage,
            message: sanitizeBuildText(p.error.message, 260) || p.error.stage,
          }
        : matchingFailureRecord
          ? { stage: matchingFailureRecord.stage, message: matchingFailureRecord.message }
          : null;
      const jobs: Array<AndroidReleaseBuildJobStatus> = (p.jobs ?? []).map((job) => {
        const intent = intents.get(job.variant);
        const matchingIntent =
          intent && intentMatchesBuildJob(intent, job, p.sourceSha, p.startedAt, nowMs)
            ? intent
            : undefined;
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
      progressFailure = {
        at: p.updatedAt,
        attemptId: p.attemptId ?? null,
        snapshot: {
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
        },
      };
    }

    const watcherFailedSha =
      Option.isSome(watcher) &&
      watcher.value.lastAttemptedSha &&
      typeof watcher.value.lastExitCode === "number" &&
      watcher.value.lastExitCode !== 0
        ? watcher.value.lastAttemptedSha
        : null;

    let recordFailure: {
      readonly at: number;
      readonly attemptId: string | null;
      readonly snapshot: AndroidReleaseBuildSnapshot;
    } | null = null;
    for (const record of recentFailures) {
      const effectiveAt =
        record.at ??
        (watcherFailedSha === record.sourceSha && Number.isFinite(watcherUpdatedAt)
          ? watcherUpdatedAt
          : null);
      if (effectiveAt === null || nowMs - effectiveAt >= RECENT_WINDOW_MS) continue;
      if (isFailureSuperseded(effectiveAt)) continue;
      if (recordFailure === null || effectiveAt > recordFailure.at) {
        recordFailure = {
          at: effectiveAt,
          attemptId: record.attemptId,
          snapshot: {
            state: "failed",
            sourceSha: record.sourceSha,
            shortSha: record.sourceSha.slice(0, 10),
            commitSubject: null,
            attempt: 1,
            stage: record.stage,
            stageStartedAt: null,
            startedAt: effectiveAt,
            updatedAt: effectiveAt,
            activeVariant: null,
            currentTask: null,
            heavyQueue: null,
            jobs: [],
            logUpdatedAt: null,
            logTail: [],
            error: { stage: record.stage, message: record.message },
          },
        };
      }
    }

    let recentBuildFailure: AndroidReleaseBuildSnapshot | null = null;
    if (progressFailure && recordFailure) {
      const sameAttempt =
        recordFailure.snapshot.sourceSha === progressFailure.snapshot.sourceSha &&
        progressFailure.attemptId !== null &&
        recordFailure.attemptId === progressFailure.attemptId;
      recentBuildFailure =
        !sameAttempt && recordFailure.at > progressFailure.at
          ? recordFailure.snapshot
          : progressFailure.snapshot;
    } else {
      recentBuildFailure = progressFailure?.snapshot ?? recordFailure?.snapshot ?? null;
    }

    // An unresolved build failure is never masked by a partial same-SHA delivery,
    // an older delivery, or a reoffered older artifact (since any newer completed build
    // already superseded recentBuildFailure above).
    if (recentBuildFailure) {
      return {
        configured: true,
        watcherRunning,
        lastCompletedSha,
        lastCompletedShortSha,
        build: recentBuildFailure,
      };
    }

    // 3. Build finished and artifacts are currently being verified or offered for download.
    const activeDeliveries = [...intents.values()]
      .filter((intent) => isInFlightDelivery(intent, nowMs))
      .toSorted(
        (left, right) =>
          Number(left.reoffered) - Number(right.reoffered) || right.since - left.since,
      );
    const newestDelivery = activeDeliveries[0];

    const completedAwaitingDrain =
      effectiveProgress &&
      effectiveProgress.state === "completed" &&
      nowMs - effectiveProgress.updatedAt < RECENT_COMPLETE_DELIVERY_GRACE_MS
        ? (effectiveProgress.jobs ?? []).filter((job) => {
            if (job.status !== "published") return false;
            const intent = intents.get(job.variant);
            return (
              !intent ||
              !intentMatchesBuildJob(
                intent,
                job,
                effectiveProgress.sourceSha,
                effectiveProgress.startedAt,
                nowMs,
              )
            );
          })
        : [];
    const preferAwaitingDrainOverOlderDelivery =
      completedAwaitingDrain.length > 0 &&
      effectiveProgress !== undefined &&
      newestDelivery !== undefined &&
      newestDelivery.sourceSha !== effectiveProgress.sourceSha &&
      (newestDelivery.reoffered || effectiveProgress.updatedAt > newestDelivery.since);

    if (newestDelivery && !preferAwaitingDrainOverOlderDelivery) {
      const deliverySha = newestDelivery.sourceSha;
      const intentsForSha = [...intents.values()].filter(
        (intent) => intent.sourceSha === deliverySha,
      );
      const matchingProgress =
        effectiveProgress &&
        effectiveProgress.sourceSha === deliverySha &&
        effectiveProgress.state === "completed"
          ? effectiveProgress
          : undefined;

      const jobs: Array<AndroidReleaseBuildJobStatus> = [];
      const seenVariants = new Set<"plus" | "lite">();
      const matchedIntents: Array<DeliveryIntentSummary> = [];
      if (matchingProgress?.jobs && matchingProgress.jobs.length > 0) {
        for (const job of matchingProgress.jobs) {
          seenVariants.add(job.variant);
          const intent = intentsForSha.find(
            (candidate) =>
              candidate.variant === job.variant &&
              intentMatchesBuildJob(candidate, job, deliverySha, matchingProgress.startedAt, nowMs),
          );
          if (intent) matchedIntents.push(intent);
          const deliveryFailed = intent?.state === "failed" || intent?.state === "held";
          jobs.push({
            variant: job.variant,
            action: intent?.kind ?? job.action,
            status: intent ? "published" : job.status,
            versionCode: job.versionCode ?? intent?.versionCode ?? null,
            reason:
              (deliveryFailed ? intent.reason : null) ??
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
          });
        }
        for (const intent of intentsForSha) {
          if (seenVariants.has(intent.variant)) continue;
          matchedIntents.push(intent);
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
      } else {
        for (const intent of intentsForSha) {
          matchedIntents.push(intent);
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
      }

      const failedDelivery = matchedIntents.find(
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
      effectiveProgress &&
      effectiveProgress.state === "completed" &&
      nowMs - effectiveProgress.updatedAt < RECENT_COMPLETE_DELIVERY_GRACE_MS
    ) {
      const p = effectiveProgress;
      const published = (p.jobs ?? []).filter((job) => job.status === "published");
      const awaitingDrain = published.filter((job) => {
        const intent = intents.get(job.variant);
        return !intent || !intentMatchesBuildJob(intent, job, p.sourceSha, p.startedAt, nowMs);
      });
      if (awaitingDrain.length > 0) {
        const matchedIntents: Array<DeliveryIntentSummary> = [];
        for (const job of p.jobs ?? []) {
          const intent = intents.get(job.variant);
          if (intent && intentMatchesBuildJob(intent, job, p.sourceSha, p.startedAt, nowMs)) {
            matchedIntents.push(intent);
          }
        }
        const failedDelivery = matchedIntents.find(
          (intent) => intent.state === "failed" || intent.state === "held",
        );
        const intentByVariant = new Map(matchedIntents.map((intent) => [intent.variant, intent]));
        const jobs: Array<AndroidReleaseBuildJobStatus> = failedDelivery
          ? (p.jobs ?? []).map((job) => {
              const intent = intentByVariant.get(job.variant);
              const isFailedIntent = intent?.state === "failed" || intent?.state === "held";
              return {
                variant: job.variant,
                action: intent?.kind ?? job.action,
                status: job.status,
                versionCode: job.versionCode ?? intent?.versionCode ?? null,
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

    return {
      configured: true,
      watcherRunning,
      lastCompletedSha,
      lastCompletedShortSha,
      build: null,
    };
  },
);
