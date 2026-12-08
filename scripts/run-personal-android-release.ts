#!/usr/bin/env node
// @effect-diagnostics-next-line nodeBuiltinImport:off -- SHA-256 artifact hashing requires node:crypto.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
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

export const escalateReleaseFailure = Effect.fn("escalateReleaseFailure")(function* (options: {
  readonly stateDir: string;
  readonly payload: EscalationPayload;
  readonly webhookUrl?: string;
  readonly threadId?: string;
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

  const summaryText = [
    `[Android Release Pipeline Failure]`,
    `SHA: ${options.payload.sourceSha}`,
    `Stage: ${options.payload.stage}`,
    `Error: ${options.payload.message}`,
    `Failure record: ${recordPath}`,
    ...(options.payload.logTail ? ["", "Log tail:", "```", options.payload.logTail, "```"] : []),
  ].join("\n");

  if (options.webhookUrl) {
    const doFetch = options.fetchImpl ?? fetch;
    const webhookBody = yield* encodeJson({
      event: "android_release_failed",
      ...record,
      messageText: summaryText,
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

  if (options.threadId) {
    const sent = yield* callAcpMcpTool(
      "t3_thread_send",
      {
        threadId: options.threadId,
        message: summaryText,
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

      const allocation = yield* allocateAndroidVersionCode({
        stateDir: options.stateDir,
        packageName: job.package,
        sourceSha: job.sourceSha,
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

      const outcome = yield* runPipeline({
        repoRoot,
        sourceSha,
        stateDir,
        worktreeRoot,
        dryRun,
        skipDelivery,
        keepWorktree,
        ...(Option.isSome(clientId) ? { preferredClientId: clientId.value } : {}),
      }).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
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
            const escalation = noEscalate
              ? { escalated: false, channel: "disabled" as const }
              : yield* escalateReleaseFailure({
                  stateDir,
                  payload,
                  ...(webhookUrl ? { webhookUrl } : {}),
                  threadId: escalateThread,
                });
            yield* Console.error(yield* encodeJson({ status: "failed", ...payload, escalation }));
            return yield* error;
          }),
        ),
      );
      yield* Console.log(yield* encodeJson(outcome));
    }),
);

if (import.meta.main) {
  Command.run(command, { version: "1" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
