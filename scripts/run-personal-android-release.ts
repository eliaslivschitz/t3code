#!/usr/bin/env node
// @effect-diagnostics-next-line nodeBuiltinImport:off -- SHA-256 artifact hashing requires node:crypto.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  measureCandidateProof,
  type PersonalAndroidVariant,
} from "./lib/android-candidate-proof.ts";
import {
  callAcpMcpTool,
  drainDeliveryQueue,
  enqueueDeliveryItem,
  makeMcpAndroidBridgeClient,
} from "./lib/android-delivery-queue.ts";
import {
  allocateAndroidVersionCode,
  defaultAndroidReleaseStateDir,
} from "./lib/android-version-allocator.ts";

const DEFAULT_ESCALATION_THREAD_ID =
  "mcp:launch:ce0609857a22ed79f3ba196fdbaa9068879802d8da941cacb59cca69d89738ba";
const MAX_LOG_TAIL_CHARS = 4_000;

export class PipelineError extends Schema.TaggedError<PipelineError>()("PipelineError", {
  stage: Schema.String,
  message: Schema.String,
  logTail: Schema.optional(Schema.String),
}) {}

const PlanJob = Schema.Struct({
  jobId: Schema.NonEmptyString,
  sourceSha: Schema.NonEmptyString,
  variant: Schema.Literals(["plus", "lite"]),
  package: Schema.NonEmptyString,
  action: Schema.Literals(["apk", "ota", "skip"]),
  reason: Schema.NullOr(Schema.String),
});

const PlannerOutput = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("none"),
      reason: Schema.String,
    }),
    Schema.Struct({
      plan: Schema.Struct({
        approvalId: Schema.String,
        sourceSha: Schema.String,
        clientRequestId: Schema.String,
        jobs: Schema.Array(PlanJob),
      }),
    }),
  ]),
);

const PackUpdateOutput = Schema.fromJsonString(
  Schema.Struct({
    output: Schema.NonEmptyString,
    variant: Schema.Literals(["plus", "lite"]),
    runtimeVersion: Schema.NonEmptyString,
    updateId: Schema.NonEmptyString,
    sha256: Schema.NonEmptyString,
    updateCertificate: Schema.NonEmptyString,
    sizeBytes: Schema.Number,
  }),
);

const decodePlannerOutput = Schema.decodeEffect(PlannerOutput);
const decodePackUpdateOutput = Schema.decodeEffect(PackUpdateOutput);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const isPipelineError = Schema.is(PipelineError);

export function defaultWorktreeRoot(): string {
  return HostProcess.Platform.defaultValue() === "win32" ? "C:/t3rel" : `${NodeOS.tmpdir()}/t3rel`;
}

const INSTALLED_MODULE_DIRS = ["scripts", "apps/mobile"] as const;

// A junction into the main checkout is the same directory. pnpm rewrites those
// workspace links in place, so the main install starts pointing at the release tree.
export const retargetInstalledPath = (
  repoRoot: string,
  worktreeDir: string,
  linkTarget: string,
): string => {
  const root = NodePath.resolve(repoRoot);
  const absolute = NodePath.resolve(linkTarget);
  const relative = NodePath.relative(root, absolute);
  if (relative.startsWith("..") || NodePath.isAbsolute(relative)) return absolute;
  const storePrefix = `node_modules${NodePath.sep}`;
  if (relative === "node_modules" || relative.toLowerCase().startsWith(storePrefix.toLowerCase())) {
    return absolute;
  }
  return NodePath.join(worktreeDir, relative);
};

const rewriteCopiedModuleText = (repoRoot: string, worktreeDir: string, filePath: string) => {
  const bytes = NodeFS.readFileSync(filePath);
  if (bytes.includes(0)) return;
  const text = bytes.toString("utf8");
  const rootVariants = [
    NodePath.resolve(repoRoot),
    NodePath.resolve(repoRoot).replaceAll("\\", "/"),
  ];
  let next = text;
  for (const root of rootVariants) {
    const needle = root;
    let cursor = 0;
    let rebuilt = "";
    const lower = next.toLowerCase();
    const lowerNeedle = needle.toLowerCase();
    while (cursor < next.length) {
      const found = lower.indexOf(lowerNeedle, cursor);
      if (found < 0) {
        rebuilt += next.slice(cursor);
        break;
      }
      rebuilt += next.slice(cursor, found);
      const rest = next.slice(found + needle.length);
      const keepsStore =
        rest.startsWith("\\node_modules") ||
        rest.startsWith("/node_modules") ||
        rest.toLowerCase().startsWith("\\node_modules") ||
        rest.toLowerCase().startsWith("/node_modules");
      rebuilt += keepsStore ? next.slice(found, found + needle.length) : worktreeDir;
      cursor = found + needle.length;
    }
    next = rebuilt;
  }
  if (next !== text) NodeFS.writeFileSync(filePath, next);
};

const copyInstalledEntry = (repoRoot: string, worktreeDir: string, from: string, to: string) => {
  const stat = NodeFS.lstatSync(from);
  if (stat.isSymbolicLink()) {
    const link = NodeFS.readlinkSync(from);
    const absolute = NodePath.isAbsolute(link)
      ? link
      : NodePath.resolve(NodePath.dirname(from), link);
    const next = retargetInstalledPath(repoRoot, worktreeDir, absolute);
    const followed = NodeFS.statSync(absolute);
    NodeFS.symlinkSync(next, to, followed.isDirectory() ? "junction" : "file");
    return;
  }
  if (stat.isDirectory()) {
    NodeFS.mkdirSync(to, { recursive: true });
    for (const name of NodeFS.readdirSync(from)) {
      copyInstalledEntry(repoRoot, worktreeDir, NodePath.join(from, name), NodePath.join(to, name));
    }
    return;
  }
  NodeFS.copyFileSync(from, to);
  rewriteCopiedModuleText(repoRoot, worktreeDir, to);
};

const materializeInstalledModules = (
  repoRoot: string,
  worktreeDir: string,
  relativeDir: string,
) => {
  const source = NodePath.join(repoRoot, relativeDir, "node_modules");
  const target = NodePath.join(worktreeDir, relativeDir, "node_modules");
  if (!NodeFS.existsSync(source)) return;
  if (NodeFS.existsSync(target)) {
    if (!NodeFS.lstatSync(target).isSymbolicLink()) return;
    NodeFS.unlinkSync(target);
  }
  NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
  copyInstalledEntry(repoRoot, worktreeDir, source, target);
};

export const linkInstalledModules = Effect.fn("linkInstalledModules")(function* (
  repoRoot: string,
  worktreeDir: string,
) {
  yield* Effect.try({
    try: () => {
      for (const relativeDir of INSTALLED_MODULE_DIRS) {
        materializeInstalledModules(repoRoot, worktreeDir, relativeDir);
      }
    },
    catch: (error) =>
      new PipelineError({
        stage: "worktree",
        message: `Could not copy installed modules into the build worktree: ${
          error instanceof Error ? error.message : String(error)
        }`,
      }),
  });
});

export function resolveVariantUpdateKeyPath(variant: PersonalAndroidVariant): string {
  const envKey =
    variant === "lite"
      ? process.env.T3CODE_LITE_UPDATE_KEY?.trim()
      : process.env.T3CODE_PLUS_UPDATE_KEY?.trim();
  if (envKey) return envKey;
  const subdir = variant === "lite" ? "t3code-lite" : "t3code-plus";
  return `${NodeOS.homedir()}/.t3/signing/${subdir}/expo-updates/private-key.pem`;
}

export interface EscalationPayload {
  readonly sourceSha: string;
  readonly stage: string;
  readonly message: string;
  readonly logTail?: string;
}

const SILENT_RETRY_STAGES = new Set(["worktree", "resolve-main", "unexpected"]);

function isSilentRetryStage(stage: string): boolean {
  return (
    SILENT_RETRY_STAGES.has(stage) ||
    stage.startsWith("version-alloc:") ||
    stage.startsWith("enqueue:") ||
    stage.startsWith("measure-apk:") ||
    stage.startsWith("build-apk:") ||
    stage.startsWith("pack-ota:")
  );
}

export function releaseFailureDisposition(input: {
  readonly attempt: number;
  readonly stage: string;
  readonly repairThreadId?: string;
}): "retry-silently" | "repair-quietly" | "alert-owner" {
  if (input.attempt < 2 && isSilentRetryStage(input.stage)) return "retry-silently";
  if (input.repairThreadId !== undefined && input.repairThreadId.trim().length > 0) {
    return "repair-quietly";
  }
  return "alert-owner";
}

const VERSION_FLOOR_PATTERNS = {
  lite: /APP_VARIANT === "lite"\s*\?\s*\{[^}]*versionCode:\s*(?:resolvePersonalAndroidVersionCode\()?\s*(\d+)/,
  plus: /isPlusVariant\s*\?\s*\{[^}]*versionCode:\s*(?:resolvePersonalAndroidVersionCode\()?\s*(\d+)/,
} as const;

export function readCommittedAndroidVersionFloor(
  appConfigSource: string,
  variant: PersonalAndroidVariant,
): number | undefined {
  const match = VERSION_FLOOR_PATTERNS[variant].exec(appConfigSource);
  if (match?.[1] === undefined) return undefined;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function ownerAlertText(payload: EscalationPayload, recordPath: string): string {
  return [
    "בניית האנדרואיד נכשלה.",
    `SHA: ${payload.sourceSha}`,
    `שלב: ${payload.stage}`,
    `שגיאה: ${payload.message}`,
    `רשומה: ${recordPath}`,
    ...(payload.logTail ? ["", "זנב הלוג:", "```", payload.logTail, "```"] : []),
  ].join("\n");
}

function repairRequestText(
  payload: EscalationPayload,
  recordPath: string,
  ownerThreadId: string | undefined,
): string {
  const owner = ownerThreadId?.trim();
  return [
    "Internal Android release repair. Do not message Elias when you fix this, and do not report success.",
    owner
      ? `Message thread ${owner} only if you cannot fix it. One short alert: SHA, stage, and what is still broken.`
      : "If you cannot fix it, stop after the local failure record. Do not send a success note.",
    `SHA: ${payload.sourceSha}`,
    `Stage: ${payload.stage}`,
    `Error: ${payload.message}`,
    `Failure record: ${recordPath}`,
    ...(payload.logTail ? ["", "Log tail:", "```", payload.logTail, "```"] : []),
  ].join("\n");
}

export const escalateReleaseFailure = Effect.fn("escalateReleaseFailure")(function* (options: {
  readonly stateDir: string;
  readonly payload: EscalationPayload;
  readonly webhookUrl?: string;
  readonly threadId?: string;
  readonly repairThreadId?: string;
  readonly notify?: "owner" | "repair";
  readonly mcpCallCommand?: string;
  readonly fetchImpl?: typeof fetch;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const now = DateTime.formatIso(yield* DateTime.now);
  const stamp = yield* Clock.currentTimeMillis;
  const failuresDir = path.join(options.stateDir, "failures");
  yield* fs.makeDirectory(failuresDir, { recursive: true });
  const recordPath = path.join(
    failuresDir,
    `${options.payload.sourceSha.slice(0, 12)}-${stamp}.json`,
  );
  const record = { ...options.payload, recordedAt: now };
  yield* fs.writeFileString(recordPath, `${yield* encodeJson(record)}\n`);

  const alertText = ownerAlertText(options.payload, recordPath);
  const notify = options.notify ?? "owner";
  const repairThreadId = options.repairThreadId?.trim();

  if (notify === "repair" && repairThreadId) {
    const sent = yield* callAcpMcpTool(
      "t3_thread_send",
      {
        threadId: repairThreadId,
        message: repairRequestText(options.payload, recordPath, options.threadId),
        mode: "queue",
        clientRequestId: `android-release-repair:${options.payload.sourceSha}:${options.payload.stage}`,
      },
      options.mcpCallCommand,
    ).pipe(Effect.option);
    if (Option.isSome(sent)) {
      return { escalated: true, channel: "repair-thread" as const, recordPath };
    }
  }

  if (options.threadId && notify === "owner") {
    const sent = yield* callAcpMcpTool(
      "t3_thread_send",
      {
        threadId: options.threadId,
        message: alertText,
        mode: "queue",
        clientRequestId: `android-release-failure:${options.payload.sourceSha}:${options.payload.stage}`,
      },
      options.mcpCallCommand,
    ).pipe(Effect.option);
    if (Option.isSome(sent)) {
      return { escalated: true, channel: "t3_thread_send" as const, recordPath };
    }
  }

  if (options.webhookUrl) {
    const doFetch = options.fetchImpl ?? fetch;
    const webhookBody = yield* encodeJson({
      event: "android_release_failed",
      ...record,
      messageText: alertText,
    });
    const response = yield* Effect.tryPromise({
      try: () =>
        doFetch(options.webhookUrl!, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: webhookBody,
        }),
      catch: (error) =>
        new PipelineError({
          stage: "escalation",
          message: `Webhook POST failed: ${error instanceof Error ? error.message : String(error)}`,
        }),
    }).pipe(Effect.option);
    if (Option.isSome(response) && response.value.ok) {
      return { escalated: true, channel: "webhook" as const, recordPath };
    }
  }

  if (options.threadId && notify === "repair") {
    const sent = yield* callAcpMcpTool(
      "t3_thread_send",
      {
        threadId: options.threadId,
        message: alertText,
        mode: "queue",
        clientRequestId: `android-release-failure:${options.payload.sourceSha}:${options.payload.stage}`,
      },
      options.mcpCallCommand,
    ).pipe(Effect.option);
    if (Option.isSome(sent)) {
      return { escalated: true, channel: "t3_thread_send" as const, recordPath };
    }
  }

  return { escalated: false, channel: "local-record-only" as const, recordPath };
});

const runCommandCapture = Effect.fn("runCommandCapture")(function* (
  stage: string,
  command: string,
  args: ReadonlyArray<string>,
  options?: { readonly cwd?: string; readonly env?: Record<string, string> },
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner
    .string(
      ChildProcess.make(command, [...args], {
        ...(options?.cwd ? { cwd: options.cwd } : {}),
        ...(options?.env ? { env: options.env } : {}),
        stdout: "pipe",
        stderr: "pipe",
        extendEnv: true,
      }),
    )
    .pipe(
      Effect.mapError((error) => {
        const text = error instanceof Error ? error.message : String(error);
        return new PipelineError({
          stage,
          message: `${command} ${args.join(" ")} failed`,
          logTail: text.slice(-MAX_LOG_TAIL_CHARS),
        });
      }),
    );
});

const sha256File = Effect.fn("sha256File")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  const bytes = yield* fs.readFile(filePath);
  return NodeCrypto.createHash("sha256").update(bytes).digest("hex");
});

const runPipeline = Effect.fn("runPersonalAndroidReleasePipeline")(function* (options: {
  readonly repoRoot: string;
  readonly sourceSha: string;
  readonly stateDir: string;
  readonly worktreeRoot: string;
  readonly dryRun: boolean;
  readonly skipDelivery: boolean;
  readonly keepWorktree: boolean;
  readonly preferredClientId?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(options.stateDir, { recursive: true });
  const receiptsPath = path.join(options.stateDir, "installed.json");
  const ledgerDir = path.join(options.stateDir, "ledger");
  const artifactsDir = path.join(options.stateDir, "artifacts");
  const releasesDir = path.join(options.stateDir, "releases");

  if (!(yield* fs.exists(receiptsPath))) {
    return yield* new PipelineError({
      stage: "preflight",
      message: `Missing installed receipts file at ${receiptsPath}. Seed it before running the release pipeline.`,
    });
  }

  const shortSha = options.sourceSha.slice(0, 10);
  const worktreeDir = path.join(options.worktreeRoot, shortSha);
  yield* fs.makeDirectory(options.worktreeRoot, { recursive: true });

  const createdWorktree = !(yield* fs.exists(worktreeDir));
  if (createdWorktree) {
    yield* runCommandCapture(
      "worktree",
      "git",
      ["worktree", "add", "--detach", worktreeDir, options.sourceSha],
      { cwd: options.repoRoot },
    );
  }

  yield* linkInstalledModules(options.repoRoot, worktreeDir);

  const executeInWorktree = Effect.gen(function* () {
    const plannerStdout = yield* runCommandCapture(
      "planner",
      "node",
      [
        path.join(worktreeDir, "scripts", "personal-android-release.ts"),
        "--source",
        options.sourceSha,
        "--receipts",
        receiptsPath,
        "--ledger",
        ledgerDir,
        "--measure-candidates",
        "--repo-root",
        worktreeDir,
        ...(options.dryRun ? ["--dry-run"] : []),
      ],
      { cwd: worktreeDir },
    );
    if (plannerStdout.trim().length === 0) {
      return yield* new PipelineError({
        stage: "planner",
        message:
          "Planner produced no JSON. The detached build worktree could not load the installed script dependencies.",
      });
    }

    const parsedPlan = yield* decodePlannerOutput(plannerStdout.trim()).pipe(
      Effect.mapError(
        (error) =>
          new PipelineError({
            stage: "planner",
            message: `Invalid planner JSON output: ${error instanceof Error ? error.message : String(error)}`,
            logTail: plannerStdout.slice(-MAX_LOG_TAIL_CHARS),
          }),
      ),
    );

    if ("kind" in parsedPlan) {
      return { status: "no-op" as const, reason: parsedPlan.reason, sourceSha: options.sourceSha };
    }

    if (options.dryRun) {
      return { status: "dry-run" as const, plan: parsedPlan.plan };
    }

    yield* fs.makeDirectory(artifactsDir, { recursive: true });
    yield* fs.makeDirectory(releasesDir, { recursive: true });

    const appConfigPath = path.join(worktreeDir, "apps", "mobile", "app.config.ts");
    const appConfigSource = (yield* fs.exists(appConfigPath))
      ? yield* fs.readFileString(appConfigPath)
      : "";
    const builtJobs: Array<Record<string, unknown>> = [];

    for (const job of parsedPlan.plan.jobs) {
      if (job.action === "skip") {
        builtJobs.push({
          jobId: job.jobId,
          variant: job.variant,
          action: "skip",
          reason: job.reason,
        });
        continue;
      }

      if (job.action === "ota") {
        const keyPath = resolveVariantUpdateKeyPath(job.variant);
        const outPath = path.join(artifactsDir, `${shortSha}-${job.variant}.t3update`);
        const packStdout = yield* runCommandCapture(
          `pack-ota:${job.variant}`,
          "node",
          [
            path.join(worktreeDir, "scripts", "pack-plus-update.ts"),
            "--variant",
            job.variant,
            "--key",
            keyPath,
            "--output",
            outPath,
            "--json",
          ],
          { cwd: worktreeDir },
        );
        const packed = yield* decodePackUpdateOutput(packStdout.trim()).pipe(
          Effect.mapError(
            (error) =>
              new PipelineError({
                stage: `pack-ota:${job.variant}`,
                message: `Invalid pack-plus-update JSON: ${error instanceof Error ? error.message : String(error)}`,
                logTail: packStdout.slice(-MAX_LOG_TAIL_CHARS),
              }),
          ),
        );
        const releaseRecord = {
          sourceSha: job.sourceSha,
          variant: job.variant,
          package: job.package,
          action: "ota" as const,
          runtimeVersion: packed.runtimeVersion,
          updateId: packed.updateId,
          updateCertificate: packed.updateCertificate,
          artifactPath: packed.output,
          artifactSha256: packed.sha256,
          sizeBytes: packed.sizeBytes,
          recordedAt: DateTime.formatIso(yield* DateTime.now),
        };
        yield* fs.writeFileString(
          path.join(releasesDir, `${job.sourceSha}-${job.variant}.json`),
          `${yield* encodeJson(releaseRecord)}\n`,
        );
        yield* enqueueDeliveryItem(options.stateDir, {
          jobId: job.jobId,
          sourceSha: job.sourceSha,
          variant: job.variant,
          package: job.package,
          kind: "ota",
          artifactPath: packed.output,
          artifactSha256: packed.sha256,
          runtimeVersion: packed.runtimeVersion,
          updateCertificate: packed.updateCertificate,
          updateId: packed.updateId,
        }).pipe(
          Effect.mapError(
            (error) =>
              new PipelineError({ stage: `enqueue:${job.variant}`, message: error.message }),
          ),
        );
        builtJobs.push(releaseRecord);
        continue;
      }

      const floorVersionCode = readCommittedAndroidVersionFloor(appConfigSource, job.variant);
      const allocation = yield* allocateAndroidVersionCode({
        stateDir: options.stateDir,
        packageName: job.package,
        sourceSha: job.sourceSha,
        ...(floorVersionCode !== undefined ? { floorVersionCode } : {}),
      }).pipe(
        Effect.mapError(
          (error) =>
            new PipelineError({ stage: `version-alloc:${job.variant}`, message: error.message }),
        ),
      );
      const outApk = path.join(
        artifactsDir,
        `${shortSha}-${job.variant}-vc${allocation.versionCode}.apk`,
      );
      yield* runCommandCapture(
        `build-apk:${job.variant}`,
        "powershell",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          path.join(worktreeDir, "apps", "mobile", "scripts", "build-android-plus.ps1"),
          "-Variant",
          job.variant,
          "-VersionCode",
          String(allocation.versionCode),
          "-OutApk",
          outApk,
        ],
        { cwd: worktreeDir },
      );
      const candidate = yield* measureCandidateProof({
        repoRoot: worktreeDir,
        variant: job.variant,
      }).pipe(
        Effect.mapError(
          (error) =>
            new PipelineError({ stage: `measure-apk:${job.variant}`, message: error.message }),
        ),
      );
      const artifactSha256 = yield* sha256File(outApk);
      const releaseRecord = {
        sourceSha: job.sourceSha,
        variant: job.variant,
        package: job.package,
        action: "apk" as const,
        versionCode: allocation.versionCode,
        runtimeVersion: candidate.runtime,
        updateCertificate: candidate.updateCertificate,
        artifactPath: outApk,
        artifactSha256,
        recordedAt: DateTime.formatIso(yield* DateTime.now),
      };
      yield* fs.writeFileString(
        path.join(releasesDir, `${job.sourceSha}-${job.variant}.json`),
        `${yield* encodeJson(releaseRecord)}\n`,
      );
      yield* enqueueDeliveryItem(options.stateDir, {
        jobId: job.jobId,
        sourceSha: job.sourceSha,
        variant: job.variant,
        package: job.package,
        kind: "apk",
        artifactPath: outApk,
        artifactSha256,
        runtimeVersion: candidate.runtime,
        updateCertificate: candidate.updateCertificate,
        versionCode: allocation.versionCode,
      }).pipe(
        Effect.mapError(
          (error) => new PipelineError({ stage: `enqueue:${job.variant}`, message: error.message }),
        ),
      );
      builtJobs.push(releaseRecord);
    }

    const delivery = options.skipDelivery
      ? { skipped: true }
      : yield* Effect.gen(function* () {
          const bridge = yield* makeMcpAndroidBridgeClient();
          return yield* drainDeliveryQueue({
            stateDir: options.stateDir,
            bridge,
            ...(options.preferredClientId ? { preferredClientId: options.preferredClientId } : {}),
          });
        }).pipe(
          Effect.catch((error) => Effect.succeed({ deviceConnected: false, error: error.message })),
        );

    return {
      status: "completed" as const,
      sourceSha: options.sourceSha,
      jobs: builtJobs,
      delivery,
    };
  });

  return yield* executeInWorktree.pipe(
    Effect.ensuring(
      createdWorktree && !options.keepWorktree
        ? runCommandCapture(
            "cleanup-worktree",
            "git",
            ["worktree", "remove", "--force", worktreeDir],
            {
              cwd: options.repoRoot,
            },
          ).pipe(Effect.ignore)
        : Effect.void,
    ),
  );
});

const command = Command.make(
  "run-personal-android-release",
  {
    source: Flag.String("source").pipe(Flag.optional),
    stateDir: Flag.String("state-dir").pipe(Flag.withDefault(defaultAndroidReleaseStateDir())),
    worktreeRoot: Flag.String("worktree-root").pipe(Flag.withDefault(defaultWorktreeRoot())),
    dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
    skipDelivery: Flag.Boolean("skip-delivery").pipe(Flag.withDefault(false)),
    keepWorktree: Flag.Boolean("keep-worktree").pipe(Flag.withDefault(false)),
    clientId: Flag.String("client-id").pipe(Flag.optional),
    escalateWebhook: Flag.String("escalate-webhook").pipe(Flag.optional),
    escalateThread: Flag.String("escalate-thread").pipe(
      Flag.withDefault(process.env.T3_ANDROID_ESCALATION_THREAD_ID ?? DEFAULT_ESCALATION_THREAD_ID),
    ),
    repairThread: Flag.String("repair-thread").pipe(Flag.optional),
    noEscalate: Flag.Boolean("no-escalate").pipe(Flag.withDefault(false)),
  },
  ({
    source,
    stateDir,
    worktreeRoot,
    dryRun,
    skipDelivery,
    keepWorktree,
    clientId,
    escalateWebhook,
    escalateThread,
    repairThread,
    noEscalate,
  }) =>
    Effect.gen(function* () {
      const repoRoot = process.cwd();
      const sourceSha = Option.isSome(source)
        ? source.value.trim()
        : (yield* runCommandCapture("resolve-main", "git", ["rev-parse", "refs/heads/main"], {
            cwd: repoRoot,
          })).trim();

      const envWebhook = yield* Config.option(
        Config.String("T3_ANDROID_ESCALATION_WEBHOOK_URL"),
      ).pipe(Effect.orElseSucceed(() => Option.none<string>()));
      const webhookUrl =
        Option.getOrUndefined(escalateWebhook) ?? Option.getOrUndefined(envWebhook)?.trim();
      const envRepair = yield* Config.option(Config.String("T3_ANDROID_REPAIR_THREAD_ID")).pipe(
        Effect.orElseSucceed(() => Option.none<string>()),
      );
      const repairThreadId = (
        Option.getOrUndefined(repairThread) ?? Option.getOrUndefined(envRepair)
      )?.trim();

      const pipelineOptions = {
        repoRoot,
        sourceSha,
        stateDir,
        worktreeRoot,
        dryRun,
        skipDelivery,
        keepWorktree,
        ...(Option.isSome(clientId) ? { preferredClientId: clientId.value } : {}),
      };

      let attempt = 0;
      while (true) {
        const outcome = yield* Effect.result(runPipeline(pipelineOptions));
        if (outcome._tag === "Success") {
          yield* Console.log(yield* encodeJson(outcome.success));
          return;
        }

        attempt += 1;
        const error = outcome.failure;
        const payload: EscalationPayload = isPipelineError(error)
          ? {
              sourceSha,
              stage: error.stage,
              message: error.message,
              ...(error.logTail ? { logTail: error.logTail } : {}),
            }
          : {
              sourceSha,
              stage: "unexpected",
              message: error instanceof Error ? error.message : String(error),
            };
        const disposition = releaseFailureDisposition({
          attempt,
          stage: payload.stage,
          ...(repairThreadId ? { repairThreadId } : {}),
        });
        if (disposition === "retry-silently") {
          yield* Console.error(yield* encodeJson({ status: "retrying", attempt, ...payload }));
          continue;
        }

        const escalation = noEscalate
          ? { escalated: false, channel: "disabled" as const }
          : yield* escalateReleaseFailure({
              stateDir,
              payload,
              ...(webhookUrl ? { webhookUrl } : {}),
              threadId: escalateThread,
              ...(repairThreadId ? { repairThreadId } : {}),
              notify: disposition === "repair-quietly" ? "repair" : "owner",
            });
        yield* Console.error(yield* encodeJson({ status: "failed", ...payload, escalation }));
        return yield* error;
      }
    }),
);

if (import.meta.main) {
  Command.run(command, { version: "1" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
