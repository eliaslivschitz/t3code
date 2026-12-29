import type {
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const RESET_EPOCH_FLOOR = Date.UTC(2020, 0, 1);
const FIVE_HOURS = 5 * 60;
const WEEK = 7 * 24 * 60;

const Bucket = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  window: Schema.optional(Schema.String),
  remaining_fraction: Schema.optional(Schema.Number),
  disabled: Schema.optional(Schema.Boolean),
  reset_time: Schema.optional(Schema.Union([Schema.String, Schema.Null])),
});
const Group = Schema.Struct({
  name: Schema.optional(Schema.String),
  buckets: Schema.optional(Schema.Array(Bucket)),
});
const UsageReport = Schema.Struct({
  status: Schema.optional(Schema.String),
  command: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      data: Schema.optional(
        Schema.Struct({
          groups: Schema.optional(Schema.Array(Group)),
          buckets: Schema.optional(Schema.Array(Bucket)),
        }),
      ),
    }),
  ),
});
const decodeUsageReport = Schema.decodeUnknownOption(UsageReport);
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/** Launching the managed one-file bundle rewrites it, and T3 then refuses the install. */
export function pathIsInside(child: string, parent: string, caseInsensitive: boolean): boolean {
  const normalize = (value: string) => {
    const slashed = value.replaceAll("\\", "/").replace(/\/+$/u, "");
    return caseInsensitive ? slashed.toLowerCase() : slashed;
  };
  const normalizedChild = normalize(child);
  const normalizedParent = normalize(parent);
  return normalizedChild === normalizedParent || normalizedChild.startsWith(`${normalizedParent}/`);
}

export function selectExternalAgy(
  candidates: readonly { readonly path: string; readonly realPath: string }[],
  managedDirectory: string,
  caseInsensitive: boolean,
): string | null {
  for (const candidate of candidates) {
    if (pathIsInside(candidate.realPath, managedDirectory, caseInsensitive)) continue;
    if (pathIsInside(candidate.path, managedDirectory, caseInsensitive)) continue;
    return candidate.realPath;
  }
  return null;
}

export function externalAgyCandidates(input: {
  readonly platform: string;
  readonly pathValue: string | undefined;
  readonly localAppData: string | undefined;
  readonly home: string;
}): readonly string[] {
  const executable = input.platform === "win32" ? "agy.exe" : "agy";
  const separator = input.platform === "win32" ? ";" : ":";
  const slash = input.platform === "win32" ? "\\" : "/";
  const candidates: string[] = [];
  for (const entry of (input.pathValue ?? "").split(separator)) {
    const directory = entry.trim();
    if (directory.length > 0) candidates.push(`${directory}${slash}${executable}`);
  }
  if (input.platform === "win32" && input.localAppData && input.localAppData.trim().length > 0) {
    candidates.push(`${input.localAppData.trim()}${slash}agy${slash}bin${slash}agy.exe`);
  }
  if (input.platform !== "win32") {
    candidates.push(`${input.home}${slash}.local${slash}bin${slash}agy`);
  }
  return candidates;
}

function groupLabel(name: string): string {
  const lower = name.trim().toLowerCase();
  if (lower === "gemini models") return "Gemini";
  if (lower === "claude and gpt models") return "Claude/GPT";
  return name.replace(/ models$/iu, "").trim() || name;
}

function windowKind(window: string | undefined): ServerProviderUsageWindow["kind"] {
  const kind = window?.trim().toLowerCase();
  if (kind === "5h" || kind === "five-hour") return "session";
  if (kind === "weekly") return "weekly";
  if (kind === "monthly") return "monthly";
  return "other";
}

function windowSuffix(kind: ServerProviderUsageWindow["kind"], name: string | undefined): string {
  if (kind === "session") return "5h";
  if (kind === "weekly") return "Weekly";
  if (kind === "monthly") return "Monthly";
  return name?.replace(/ remaining$/iu, "").trim() || "Limit";
}

/** `agy -p /usage --output-format json`, ignoring the epoch reset unused buckets report. */
export function antigravityQuotaFromUsageJson(
  raw: unknown,
  checkedAt: string,
): ServerProviderUsageLimits | null {
  const decoded = decodeUsageReport(raw);
  if (decoded._tag === "None") return null;
  const report = decoded.value;
  if (report.status !== "SUCCESS" || report.command?.name !== "usage") return null;
  const data = report.command.data;
  const groups = data?.groups?.length
    ? data.groups
    : [{ name: "Antigravity", buckets: data?.buckets }];
  const windows: ServerProviderUsageWindow[] = [];
  for (const group of groups) {
    for (const bucket of group.buckets ?? []) {
      if (bucket.disabled === true) continue;
      const remaining = bucket.remaining_fraction;
      if (typeof remaining !== "number" || !Number.isFinite(remaining)) continue;
      const kind = windowKind(bucket.window);
      const id = bucket.id?.trim() || `${group.name ?? "antigravity"}-${bucket.name ?? kind}`;
      const reset = Option.filter(
        Option.flatMap(Option.fromNullishOr(bucket.reset_time), DateTime.make),
        (value) => DateTime.toEpochMillis(value) >= RESET_EPOCH_FLOOR,
      );
      windows.push({
        id,
        kind,
        label: `${groupLabel(group.name ?? "Antigravity")} · ${windowSuffix(kind, bucket.name)}`,
        usedPercent: Math.round(clampPercent((1 - remaining) * 100)),
        ...(kind === "session" ? { windowDurationMins: FIVE_HOURS } : {}),
        ...(kind === "weekly" ? { windowDurationMins: WEEK } : {}),
        ...(Option.isSome(reset) ? { resetsAt: DateTime.formatIso(reset.value) } : {}),
      });
    }
  }
  return windows.length > 0 ? makeUsageLimits({ checkedAt, windows }) : null;
}

export const readAntigravityCliQuota = Effect.fn("readAntigravityCliQuota")(function* (input: {
  readonly managedDirectory: string;
  readonly environment: NodeJS.ProcessEnv;
}) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const unavailable = (message: string) =>
    Effect.logWarning(`Antigravity quota: ${message}`).pipe(
      Effect.as(makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed" })),
    );
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const pathKey = Object.entries(input.environment).findLast(
    ([key]) => key.toUpperCase() === "PATH",
  )?.[1];
  const listed = externalAgyCandidates({
    platform,
    pathValue: pathKey,
    localAppData: input.environment.LOCALAPPDATA,
    home,
  });
  const found: Array<{ path: string; realPath: string }> = [];
  for (const candidate of listed) {
    const resolved = path.resolve(candidate);
    const exists = yield* fileSystem.exists(resolved).pipe(Effect.orElseSucceed(() => false));
    if (!exists) continue;
    const realPath = yield* fileSystem
      .realPath(resolved)
      .pipe(Effect.orElseSucceed(() => resolved));
    found.push({ path: resolved, realPath });
  }
  const executable = selectExternalAgy(found, input.managedDirectory, platform === "win32");
  if (executable === null) {
    return yield* unavailable("Antigravity limits need the agy CLI installed outside T3 Code.");
  }
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const stdout = yield* spawner
    .string(
      ChildProcess.make(executable, ["-p", "/usage", "--output-format", "json"], {
        cwd: home,
        env: input.environment,
        stdin: "ignore",
        stderr: "ignore",
      }),
    )
    .pipe(
      Effect.timeout("12 seconds"),
      Effect.orElseSucceed(() => ""),
    );
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start < 0 || end < start) {
    return yield* unavailable("Antigravity CLI usage could not be read.");
  }
  const parsed = decodeJson(stdout.slice(start, end + 1));
  if (Option.isNone(parsed)) {
    return yield* unavailable("Antigravity CLI usage could not be read.");
  }
  const limits = antigravityQuotaFromUsageJson(parsed.value, checkedAt);
  if (limits === null) {
    return yield* unavailable("Antigravity CLI returned no quota windows.");
  }
  return limits;
});
