#!/usr/bin/env node
// oxlint-disable effecttsgo/nested-effect-gen-yield -- build and release tooling is a plain Node script that runs outside an Effect service.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cache from "effect/Cache";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { measureCandidateProof } from "./lib/android-candidate-proof.ts";
import { fitsBase, newestRelease, waitingApk } from "./lib/android-delivery-queue.ts";
import { commandOutput } from "./lib/command-output.ts";
import { MEASURED_BY_RESULT, updateRoute, type AndroidVariant } from "./lib/update-route.ts";

const Sha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/));
const Fingerprint = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const Variant = Schema.Literals(["plus", "lite"]);
const Evidence = Schema.Struct({
  installUnverified: Schema.optional(Schema.Boolean),
  /** Why the new build could not be measured. */
  measurementError: Schema.optional(Schema.String),
  candidate: Schema.optional(
    Schema.Struct({ runtime: Schema.NonEmptyString, updateCertificate: Fingerprint }),
  ),
  installed: Schema.optional(
    Schema.Struct({
      variant: Variant,
      package: Schema.NonEmptyString,
      runtime: Schema.NonEmptyString,
      updateCertificate: Fingerprint,
      privateRouteVerified: Schema.Boolean,
    }),
  ),
  /** The APK that `installed` describes, while the owner has yet to install it. */
  waiting: Schema.optional(Schema.Struct({ sourceSha: Sha, versionCode: Schema.Int })),
});
const VariantJob = Schema.Union([
  Schema.Struct({ scope: Schema.Literal("skip"), reason: Schema.NonEmptyString }),
  Evidence,
]);
const Approval = Schema.Struct({
  approvalId: Schema.NonEmptyString,
  sourceSha: Sha,
  plus: VariantJob,
  lite: Schema.Union([
    Schema.Struct({ scope: Schema.Literal("shared"), evidence: Evidence }),
    Schema.Struct({ scope: Schema.Literal("plus-only"), reason: Schema.NonEmptyString }),
  ]),
});
type Approval = typeof Approval.Type;
type Evidence = typeof Evidence.Type;
const decodeApproval = Schema.decodeEffect(Schema.fromJsonString(Approval));
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

class ReleasePlanError extends Schema.TaggedError<ReleasePlanError>()("ReleasePlanError", {
  message: Schema.String,
}) {}

const packages = { plus: "com.t3tools.t3code", lite: "local.t3.lite" } as const;

export type AndroidReleaseSurfaces = {
  readonly plus: AndroidSurfacePaths;
  readonly lite: AndroidSurfacePaths;
};

const shortHash = (value: string) => value.slice(0, 10);
const pathList = (paths: readonly string[]) =>
  `${paths.slice(0, 3).join(", ")}${paths.length > 3 ? ` (+${paths.length - 3} more)` : ""}`;

const dependencyFile =
  /(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.pnpmfile\.cjs)$|^patches\/|\/deps\//;

// The human reason an APK is needed. It names the trigger so a release never reads as a bare "runtime-mismatch".
function apkDetail(reason: string, evidence: Evidence, paths: AndroidSurfacePaths | undefined) {
  const { installed, candidate } = evidence;
  switch (reason) {
    case "install-unverified":
      return "The previous APK was delivered but never observed installed, so there is no verified base to update from.";
    case "missing-compatibility-evidence":
      return installed
        ? "The new commit's runtime fingerprint and update certificate were not measured, so JS-only compatibility is unproven."
        : "No installed receipt for this variant, so there is no verified base to update from.";
    case "installed-variant-mismatch":
      return `The installed receipt is ${installed?.package ?? "unknown"} (${installed?.variant ?? "unknown"}), not this variant.`;
    case "runtime-mismatch": {
      if (paths?.native.length) {
        return `${paths.native.length} native file(s) changed since the installed build: ${pathList(paths.native)}.`;
      }
      const dependencies = paths?.bundle.filter((file) => dependencyFile.test(file)) ?? [];
      if (dependencies.length > 0) {
        return `A native dependency changed since the installed build: ${pathList(dependencies)}.`;
      }
      return `Installed runtime ${shortHash(installed?.runtime ?? "")} differs from the new build's ${shortHash(candidate?.runtime ?? "")}, so the installed app cannot load a JS-only update.`;
    }
    case "update-certificate-mismatch":
      return `Installed update certificate ${shortHash(installed?.updateCertificate ?? "")} differs from the new build's ${shortHash(candidate?.updateCertificate ?? "")}.`;
    case "private-route-unverified":
      return "The private update route was not verified on the installed build.";
    case "native-unmeasured":
      return `The fingerprint does not cover ${paths?.unmeasured.length} native file(s) that changed since the installed build: ${pathList(paths?.unmeasured ?? [])}. Add them to apps/mobile/fingerprint.config.js.`;
    default:
      return reason;
  }
}

function otaDetail({ waiting }: Evidence, paths: AndroidSurfacePaths | undefined) {
  const build = waiting
    ? `APK vc${waiting.versionCode}, which is installed first`
    : "the installed build";
  return paths?.bundle.length
    ? `JS-only: ${paths.bundle.length} bundle file(s) changed and the runtime matches ${build}: ${pathList(paths.bundle)}.`
    : `JS-only: the runtime and update certificate match ${build}.`;
}

export function planPersonalAndroidRelease(approval: Approval, surfaces?: AndroidReleaseSurfaces) {
  const base = (variant: keyof typeof packages) => ({
    jobId: `${approval.sourceSha}:${variant}`,
    sourceSha: approval.sourceSha,
    variant,
    package: packages[variant],
  });
  const evaluate = (variant: keyof typeof packages, evidence: Evidence) => {
    const { installed, candidate, measurementError } = evidence;
    if (measurementError !== undefined) {
      return { ...base(variant), action: "fail" as const, reason: measurementError };
    }
    const paths = surfaces?.[variant];
    const reason = evidence.installUnverified
      ? "install-unverified"
      : !installed || !candidate
        ? "missing-compatibility-evidence"
        : installed.variant !== variant || installed.package !== packages[variant]
          ? "installed-variant-mismatch"
          : installed.runtime !== candidate.runtime
            ? "runtime-mismatch"
            : installed.updateCertificate !== candidate.updateCertificate
              ? "update-certificate-mismatch"
              : !installed.privateRouteVerified
                ? "private-route-unverified"
                : paths?.unmeasured.length
                  ? "native-unmeasured"
                  : null;
    return {
      ...base(variant),
      action: reason ? ("apk" as const) : ("ota" as const),
      reason,
      detail: reason ? apkDetail(reason, evidence, paths) : otaDetail(evidence, paths),
      ...(!reason && candidate
        ? { proof: { runtime: candidate.runtime, updateCertificate: candidate.updateCertificate } }
        : {}),
      // The changes that an update lists start at the build it follows.
      ...(!reason && evidence.waiting ? { since: evidence.waiting.sourceSha } : {}),
    };
  };
  return {
    approvalId: approval.approvalId,
    sourceSha: approval.sourceSha,
    clientRequestId: `personal-android:${approval.sourceSha}`,
    ...(surfaces ? { surfaces } : {}),
    jobs: [
      "scope" in approval.plus
        ? { ...base("plus"), action: "skip" as const, reason: approval.plus.reason }
        : evaluate("plus", approval.plus),
      approval.lite.scope === "shared"
        ? evaluate("lite", approval.lite.evidence)
        : { ...base("lite"), action: "skip" as const, reason: approval.lite.reason },
    ],
  };
}

type AndroidSurfacePaths = {
  /** Changed files that can change the native part. They explain an APK, the runtime decides it. */
  readonly native: ReadonlyArray<string>;
  /** The native files that the runtime says nothing about, because its fingerprint leaves them out. */
  readonly unmeasured: ReadonlyArray<string>;
  /** Everything else that can reach the app. */
  readonly bundle: ReadonlyArray<string>;
};

const emptySurfaces: AndroidSurfacePaths = { native: [], unmeasured: [], bundle: [] };

const reachesVariant = (paths: readonly string[], variant: AndroidVariant) =>
  paths.some((file) => updateRoute(file)[variant] !== "none");

function surfacesFor(
  paths: readonly string[],
  variant: AndroidVariant,
  candidate: CandidateProof | undefined,
): AndroidSurfacePaths {
  const native: Array<string> = [];
  const unmeasured: Array<string> = [];
  const bundle: Array<string> = [];
  const measured = (file: string) =>
    candidate?.nativeInputs?.some((input) => file === input || file.startsWith(`${input}/`));
  for (const file of paths) {
    const part = updateRoute(file)[variant];
    if (part === "native" || measured(file)) native.push(file);
    else if (part !== "none") bundle.push(file);
    if (part === "native" && !measured(file) && !MEASURED_BY_RESULT.test(file))
      unmeasured.push(file);
  }
  return { native, unmeasured, bundle };
}

const Receipt = Schema.Struct({
  variant: Variant,
  package: Schema.NonEmptyString,
  sourceSha: Sha,
  runtime: Schema.NonEmptyString,
  updateCertificate: Fingerprint,
  privateRouteVerified: Schema.Boolean,
  installed: Schema.Boolean,
  versionCode: Schema.optional(Schema.Int),
});
type Receipt = typeof Receipt.Type;
const CandidateProof = Schema.Struct({
  runtime: Schema.NonEmptyString,
  updateCertificate: Fingerprint,
  nativeInputs: Schema.optional(Schema.Array(Schema.String)),
});
type CandidateProof = typeof CandidateProof.Type;

const unverifiedInstall = (): Evidence => ({ installUnverified: true });

function evidenceFor({ receipt, candidate, waiting }: VariantChanges): Evidence {
  if (!receipt) return {};
  return {
    ...(candidate ? { candidate } : {}),
    installed: {
      variant: receipt.variant,
      package: receipt.package,
      runtime: receipt.runtime,
      updateCertificate: receipt.updateCertificate,
      privateRouteVerified: receipt.privateRouteVerified,
    },
    ...(waiting ? { waiting } : {}),
  };
}

interface VariantChanges {
  /** Files that changed since the installed build. */
  readonly paths: readonly string[];
  /** The newest release of this app already has everything in the commit. */
  readonly upToDate?: boolean;
  readonly receipt?: Receipt | undefined;
  /** Set when the receipt is of an APK that the owner has yet to install. */
  readonly waiting?: Evidence["waiting"];
  readonly candidate?: CandidateProof | undefined;
  readonly measurementError?: string | undefined;
}

export function collectPersonalAndroidRelease(
  input: Readonly<Record<AndroidVariant, VariantChanges>>,
) {
  const collect = (variant: AndroidVariant) => {
    const { paths, upToDate, receipt, candidate, measurementError } = input[variant];
    // Lite without a receipt goes by the installed Plus.
    const verified = (receipt ?? input.plus.receipt)?.installed === true;
    if (upToDate || (verified && !reachesVariant(paths, variant)))
      return { surfaces: emptySurfaces };
    if (!verified) return { evidence: unverifiedInstall(), surfaces: emptySurfaces };
    if (measurementError !== undefined)
      return { evidence: { measurementError }, surfaces: emptySurfaces };
    return {
      evidence: evidenceFor(input[variant]),
      surfaces: surfacesFor(paths, variant, candidate),
    };
  };
  const plus = collect("plus");
  const lite = collect("lite");
  if (!plus.evidence && !lite.evidence) {
    return { kind: "none" as const, reason: "no-android-surface" as const };
  }
  return {
    kind: "release" as const,
    plus: plus.evidence ?? {
      scope: "skip" as const,
      reason: "No Plus files changed since the newest release.",
    },
    lite: lite.evidence
      ? { scope: "shared" as const, evidence: lite.evidence }
      : {
          scope: "plus-only" as const,
          reason: "No Lite files changed since the newest release.",
        },
    surfaces: { plus: plus.surfaces, lite: lite.surfaces },
  };
}

export const recordPersonalAndroidRelease = Effect.fn("recordPersonalAndroidRelease")(function* (
  directory: string,
  approval: Approval,
  surfaces?: AndroidReleaseSurfaces,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(directory, { recursive: true });
  const plan = planPersonalAndroidRelease(approval, surfaces);
  const failed = plan.jobs.find((job) => job.action === "fail");
  if (failed) return yield* new ReleasePlanError({ message: failed.reason });
  const entry = path.join(directory, `${plan.sourceSha}.json`);
  const contents = yield* encodeJson(plan);
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const temp = yield* fs.makeTempDirectoryScoped({ directory });
      const file = path.join(temp, "plan.json");
      yield* fs.writeFileString(file, contents);
      const created = yield* fs.link(file, entry).pipe(
        Effect.as(true),
        Effect.catch((error) =>
          Effect.gen(function* () {
            if (!(yield* fs.exists(entry))) return yield* error;
            return false;
          }),
        ),
      );
      if (!created && (yield* fs.readFileString(entry)) !== contents) {
        return yield* new ReleasePlanError({
          message: `A different personal Android plan already exists for ${plan.sourceSha}.`,
        });
      }
      return { created, entry, plan };
    }),
  );
});

const ReceiptsFile = Schema.Struct({
  plus: Receipt,
  lite: Schema.optional(Receipt),
  candidates: Schema.optional(
    Schema.Struct({
      plus: Schema.optional(CandidateProof),
      lite: Schema.optional(CandidateProof),
    }),
  ),
});
const decodeReceipts = Schema.decodeEffect(Schema.fromJsonString(ReceiptsFile));
const decodeSha = Schema.decodeEffect(Sha);
const decodeDeliveryStatus = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ apks: Schema.Array(Schema.String) })),
);

/** The APKs that the phone has or can still get, from the server that delivers them. */
const reportedApks = Effect.fn("reportedApks")(
  function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const observations = yield* Config.String("T3_ANDROID_RELEASE_OBSERVATIONS");
    const status = path.join(path.dirname(observations), "alert-consumer.json");
    return (yield* decodeDeliveryStatus(yield* fs.readFileString(status))).apks;
  },
  Effect.orElseSucceed((): ReadonlyArray<string> => []),
);

const changedPaths = Effect.fn("changedPaths")(function* (
  from: string,
  to: string,
  repoRoot?: string,
) {
  const output = yield* commandOutput(
    ChildProcess.make(
      "git",
      ["-c", "core.quotepath=false", "diff", "--no-renames", "--name-only", from, to],
      { cwd: repoRoot, stderr: "inherit" },
    ),
  ).pipe(
    Effect.mapError(
      (error) =>
        new ReleasePlanError({ message: `git diff ${from} ${to} failed: ${error.message}` }),
    ),
  );
  return output.split(/\r?\n/).filter((file) => file.length > 0);
});

const assertOnMain = Effect.fn("assertOnMain")(function* (sourceSha: string, repoRoot?: string) {
  const git = yield* ChildProcessSpawner.ChildProcessSpawner;
  yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* git.spawn(
        ChildProcess.make(
          "git",
          ["merge-base", "--is-ancestor", sourceSha, "refs/heads/main"],
          repoRoot ? { cwd: repoRoot } : undefined,
        ),
      );
      if ((yield* child.exitCode) !== 0) {
        return yield* new ReleasePlanError({
          message: "Source must be committed on local main.",
        });
      }
    }),
  );
});

const measureCandidate = Effect.fn("measureCandidate")(function* (
  repoRoot: string,
  sourceSha: string,
  variant: AndroidVariant,
) {
  const head = (yield* commandOutput(
    ChildProcess.make("git", ["rev-parse", "HEAD"], { cwd: repoRoot }),
  )).trim();
  if (head !== sourceSha) {
    return yield* new ReleasePlanError({
      message: `Measure ${sourceSha} in its own checkout. ${repoRoot} is at ${head}.`,
    });
  }
  // An APK needs the same measurement, so without one this app has nothing to release. The other
  // app still goes out.
  return yield* measureCandidateProof({ repoRoot, variant }).pipe(
    Effect.map((candidate) => ({ candidate })),
    Effect.catch(({ message }) => Effect.succeed({ measurementError: message })),
  );
});

export const approvalFromGit = Effect.fn("approvalFromGit")(function* (
  source: string,
  receiptsPath: string,
  base: string | undefined,
  options?: {
    readonly measureCandidates?: boolean;
    readonly apks?: ReadonlyArray<string>;
    readonly repoRoot?: string;
  },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sourceSha = yield* decodeSha(source);
  const receipts = yield* fs.readFileString(receiptsPath).pipe(
    Effect.flatMap(decodeReceipts),
    Effect.filterOrFail(
      (value) => value.plus.variant === "plus" && (!value.lite || value.lite.variant === "lite"),
      () => new ReleasePlanError({ message: "Receipt variant does not match its slot." }),
    ),
    Effect.catch((error) =>
      Console.error("Invalid Android receipts; building full APKs", String(error)).pipe(
        Effect.as(undefined),
      ),
    ),
  );
  const repoRoot = options?.repoRoot ?? process.cwd();
  const stateDir = path.dirname(receiptsPath);
  const apks = options?.apks ?? [];
  const diffs = yield* Cache.make({
    capacity: 6,
    lookup: (from: string) => changedPaths(from, sourceSha, repoRoot),
  });
  const collect = Effect.fn("approvalFromGit.collect")(function* (variant: AndroidVariant) {
    const receipt = receipts?.[variant];
    const from = receipt ?? receipts?.plus;
    const installed = receipt?.installed ? receipt : undefined;
    // The owner can install this app while the other one is still being built, or fails.
    if (!base && installed?.sourceSha === sourceSha) return { paths: [], upToDate: true, receipt };
    const waiting =
      base || !installed || apks.length === 0
        ? undefined
        : yield* waitingApk(stateDir, {
            variant,
            sourceSha,
            installed,
            apks,
          }).pipe(Effect.orElseSucceed(() => undefined));
    // The installed app decides between an APK and an update. The newest release decides whether
    // there is anything to send: it may still wait on the phone, and a commit can undo it.
    const newest = base
      ? undefined
      : yield* newestRelease(stateDir, { variant, sourceSha, installed, waiting }).pipe(
          Effect.orElseSucceed(() => undefined),
        );
    const sinceNewest = newest
      ? yield* Cache.get(diffs, newest.item.sourceSha).pipe(Effect.orElseSucceed(() => undefined))
      : undefined;
    const upToDate =
      newest?.live === true && sinceNewest !== undefined && !reachesVariant(sinceNewest, variant);
    const sinceInstalled =
      upToDate || !from?.installed ? [] : yield* Cache.get(diffs, base ?? from.sourceSha);
    const orSinceNewest = (since: readonly string[]) =>
      reachesVariant(since, variant) ? since : (sinceNewest ?? since);
    const paths = orSinceNewest(sinceInstalled);
    const measured = !options?.measureCandidates
      ? { candidate: receipts?.candidates?.[variant] }
      : !upToDate && receipt?.installed && reachesVariant(paths, variant)
        ? yield* measureCandidate(repoRoot, sourceSha, variant)
        : {};
    const candidate = "candidate" in measured ? measured.candidate : undefined;
    if (!waiting || !candidate || fitsBase(candidate, receipt) || !fitsBase(candidate, waiting))
      return { paths, upToDate, receipt, ...measured };
    // The native part is the one of an APK that waits for the owner, so an update can follow it.
    const sinceWaiting = yield* Cache.get(diffs, waiting.sourceSha);
    return { paths: orSinceNewest(sinceWaiting), upToDate, receipt: waiting, waiting, candidate };
  });
  const variants = yield* Effect.all(
    { plus: collect("plus"), lite: collect("lite") },
    { concurrency: "unbounded" },
  );
  const collected = collectPersonalAndroidRelease(variants);
  if (collected.kind === "none") return collected;
  return {
    ...collected,
    approval: {
      approvalId: `collected:${sourceSha}`,
      sourceSha,
      plus: collected.plus,
      lite: collected.lite,
    } satisfies Approval,
  };
});

const command = Command.make(
  "personal-android-release",
  {
    approval: Flag.String("approval").pipe(Flag.optional),
    source: Flag.String("source").pipe(Flag.optional),
    receipts: Flag.String("receipts").pipe(Flag.optional),
    base: Flag.String("base").pipe(Flag.optional),
    ledger: Flag.String("ledger"),
    dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
    measureCandidates: Flag.Boolean("measure-candidates").pipe(Flag.withDefault(false)),
    repoRoot: Flag.String("repo-root").pipe(Flag.optional),
  },
  ({ approval, source, receipts, base, ledger, dryRun, measureCandidates, repoRoot }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const resolvedRepoRoot = Option.getOrUndefined(repoRoot);
      if (Option.isSome(approval) && (Option.isSome(source) || Option.isSome(receipts))) {
        return yield* new ReleasePlanError({
          message: "Pass either --approval or --source with --receipts.",
        });
      }
      const prepared = Option.isSome(approval)
        ? {
            approval: yield* decodeApproval(yield* fs.readFileString(approval.value)),
            surfaces: undefined,
          }
        : yield* Effect.gen(function* () {
            if (Option.isNone(source) || Option.isNone(receipts)) {
              return yield* new ReleasePlanError({
                message: "Pass --approval, or --source and --receipts.",
              });
            }
            const collected = yield* approvalFromGit(
              source.value,
              receipts.value,
              Option.getOrUndefined(base),
              {
                measureCandidates,
                apks: yield* reportedApks(),
                ...(resolvedRepoRoot ? { repoRoot: resolvedRepoRoot } : {}),
              },
            );
            if (collected.kind === "none") {
              yield* Console.log(yield* encodeJson(collected));
              return null;
            }
            return { approval: collected.approval, surfaces: collected.surfaces };
          });
      if (!prepared) return;
      yield* assertOnMain(prepared.approval.sourceSha, resolvedRepoRoot);
      const result = dryRun
        ? { plan: planPersonalAndroidRelease(prepared.approval, prepared.surfaces) }
        : yield* recordPersonalAndroidRelease(ledger, prepared.approval, prepared.surfaces);
      yield* Console.log(yield* encodeJson(result));
    }),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
