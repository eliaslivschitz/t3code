#!/usr/bin/env node
// oxlint-disable effecttsgo/nested-effect-gen-yield -- build and release tooling is a plain Node script that runs outside an Effect service.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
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

const Sha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/));
const Fingerprint = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const Variant = Schema.Literals(["plus", "lite"]);
const Evidence = Schema.Struct({
  nativeChanged: Schema.Boolean,
  unclassified: Schema.optional(Schema.Boolean),
  installUnverified: Schema.optional(Schema.Boolean),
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
});
const VariantJob = Schema.Union([
  Evidence,
  Schema.Struct({ scope: Schema.Literal("skip"), reason: Schema.NonEmptyString }),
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

// The human reason an APK is needed. It names the trigger so a release never reads as a bare "native-change".
function apkDetail(reason: string, evidence: Evidence, paths: AndroidSurfacePaths | undefined) {
  const { installed, candidate } = evidence;
  switch (reason) {
    case "install-unverified":
      return "The previous APK was delivered but never observed installed, so there is no verified base to update from.";
    case "unclassified-path":
    case "native-change": {
      // Name native files first: they are the real native trigger, and an unrelated unclassified file must not hide them.
      const parts = [
        ...(paths?.native.length
          ? [
              `${paths.native.length} native file(s) changed since the installed build: ${pathList(paths.native)}`,
            ]
          : []),
        ...(paths?.unclassified.length
          ? [
              `${paths.unclassified.length} changed file(s) fall outside the known Android surfaces, which fails closed to an APK: ${pathList(paths.unclassified)}`,
            ]
          : []),
      ];
      return parts.length > 0
        ? `${parts.join("; ")}.`
        : "Native or unclassified files changed since the installed build (paths were not recorded).";
    }
    case "missing-compatibility-evidence":
      return installed
        ? "The new commit's runtime fingerprint and update certificate were not measured, so JS-only compatibility is unproven."
        : "No installed receipt for this variant, so there is no verified base to update from.";
    case "installed-variant-mismatch":
      return `The installed receipt is ${installed?.package ?? "unknown"} (${installed?.variant ?? "unknown"}), not this variant.`;
    case "runtime-mismatch":
      return `Installed runtime ${shortHash(installed?.runtime ?? "")} differs from the new build's ${shortHash(candidate?.runtime ?? "")}, so the installed app cannot load a JS-only update.`;
    case "update-certificate-mismatch":
      return `Installed update certificate ${shortHash(installed?.updateCertificate ?? "")} differs from the new build's ${shortHash(candidate?.updateCertificate ?? "")}.`;
    case "private-route-unverified":
      return "The private update route was not verified on the installed build.";
    default:
      return reason;
  }
}

const otaDetail = (paths: AndroidSurfacePaths | undefined) =>
  paths?.bundle.length
    ? `JS-only: ${paths.bundle.length} bundle file(s) changed and the runtime matches the installed build: ${pathList(paths.bundle)}.`
    : "JS-only: the runtime and update certificate match the installed build.";

export function planPersonalAndroidRelease(approval: Approval, surfaces?: AndroidReleaseSurfaces) {
  const base = (variant: keyof typeof packages) => ({
    jobId: `${approval.sourceSha}:${variant}`,
    sourceSha: approval.sourceSha,
    variant,
    package: packages[variant],
  });
  const evaluate = (variant: keyof typeof packages, evidence: Evidence) => {
    const { installed, candidate } = evidence;
    const reason = evidence.installUnverified
      ? "install-unverified"
      : evidence.unclassified
        ? "unclassified-path"
        : evidence.nativeChanged
          ? "native-change"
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
                    : null;
    const paths = surfaces?.[variant];
    return {
      ...base(variant),
      action: reason ? ("apk" as const) : ("ota" as const),
      reason,
      detail: reason ? apkDetail(reason, evidence, paths) : otaDetail(paths),
    };
  };
  return {
    approvalId: approval.approvalId,
    sourceSha: approval.sourceSha,
    clientRequestId: `personal-android:${approval.sourceSha}`,
    ...(surfaces ? { surfaces } : {}),
    jobs: [
      "nativeChanged" in approval.plus
        ? evaluate("plus", approval.plus)
        : { ...base("plus"), action: "skip" as const, reason: approval.plus.reason },
      approval.lite.scope === "shared"
        ? evaluate("lite", approval.lite.evidence)
        : { ...base("lite"), action: "skip" as const, reason: approval.lite.reason },
    ],
  };
}

const testFile = /(^|\/)[^/]*\.test\.[cm]?[jt]sx?$/;
const fileIs = (path: string, exact: string) => path === exact;
const fileUnder = (path: string, prefix: string) => path.startsWith(prefix);

export type AndroidReleaseSurface =
  | "shared-native"
  | "plus-native"
  | "lite-native"
  | "lite-bundle"
  | "bundle"
  | "irrelevant"
  | "unclassified";

// Unclassified paths fail closed to an APK. Expo's fingerprint hashes more than this list.
export function classifyAndroidReleasePath(file: string): AndroidReleaseSurface {
  const path = file.replaceAll("\\", "/");
  if (testFile.test(path)) return "irrelevant";
  if (
    fileIs(path, "apps/mobile/app.config.ts") ||
    fileIs(path, "apps/mobile/fingerprint.config.js") ||
    fileIs(path, "apps/mobile/eas.json") ||
    fileIs(path, "apps/mobile/package.json") ||
    fileIs(path, "scripts/lib/brand-assets.ts") ||
    fileIs(path, "scripts/lib/public-config.ts") ||
    fileUnder(path, "apps/mobile/android/") ||
    fileUnder(path, "apps/mobile/modules/") ||
    fileUnder(path, "apps/mobile/plugins/") ||
    fileUnder(path, "apps/mobile/native/update-archive/") ||
    fileUnder(path, "apps/mobile/assets/android-") ||
    fileUnder(path, "native/") ||
    fileUnder(path, "patches/")
  ) {
    return "shared-native";
  }
  if (fileUnder(path, "apps/mobile/native/t3plus-android-control/")) return "plus-native";
  if (fileUnder(path, "apps/mobile/native/lite-update/")) return "lite-native";
  if (fileIs(path, "apps/mobile/metro.lite-entry.cjs")) return "lite-bundle";
  if (
    fileUnder(path, "apps/mobile/src/") ||
    fileUnder(path, "apps/mobile/assets/") ||
    fileIs(path, "apps/mobile/index.ts") ||
    fileIs(path, "apps/mobile/metro.config.js") ||
    fileIs(path, "apps/mobile/babel.config.js") ||
    fileIs(path, "apps/mobile/scripts/generate-device-stream.mts") ||
    fileUnder(path, "packages/client-runtime/") ||
    fileUnder(path, "packages/shared/") ||
    fileUnder(path, "packages/contracts/") ||
    fileUnder(path, "packages/project-dashboard-dom/") ||
    fileUnder(path, "packages/thread-graph-dom/")
  ) {
    return "bundle";
  }
  if (
    fileUnder(path, "docs/") ||
    fileUnder(path, "apps/web/") ||
    fileUnder(path, "apps/desktop/") ||
    fileUnder(path, "apps/server/") ||
    fileUnder(path, "apps/marketing/") ||
    fileUnder(path, "apps/mobile/ios/") ||
    fileUnder(path, "apps/mobile-nitro/") ||
    fileUnder(path, ".github/") ||
    fileUnder(path, "scripts/") ||
    fileUnder(path, "oxlint-plugin-t3code/") ||
    // No module reachable from apps/mobile's entry points lives in these (checked by import-graph walk).
    fileUnder(path, "infra/") ||
    fileUnder(path, "evals/") ||
    fileUnder(path, "packages/effect-acp/") ||
    fileUnder(path, "packages/effect-codex-app-server/") ||
    fileUnder(path, "packages/ssh/") ||
    fileUnder(path, "packages/tailscale/") ||
    fileUnder(path, "packages/terminal-ghostty/") ||
    fileUnder(path, "packages/provider-acp/") ||
    fileUnder(path, "packages/provider-testing/") ||
    /^packages\/provider-[^/]+\/src\/server\//.test(path) ||
    fileUnder(path, "packages/source-control-testing/") ||
    fileUnder(path, "packages/source-control-github/schema/") ||
    fileUnder(path, "packages/source-control-github/scripts/") ||
    /^packages\/source-control-[^/]+\/src\/server\//.test(path)
  ) {
    return "irrelevant";
  }
  return "unclassified";
}

type AndroidSurfacePaths = {
  readonly native: ReadonlyArray<string>;
  readonly bundle: ReadonlyArray<string>;
  readonly unclassified: ReadonlyArray<string>;
};

const emptySurfaces: AndroidSurfacePaths = { native: [], bundle: [], unclassified: [] };

function surfacesFor(paths: readonly string[], variant: "plus" | "lite"): AndroidSurfacePaths {
  const native: Array<string> = [];
  const bundle: Array<string> = [];
  const unclassified: Array<string> = [];
  for (const file of paths) {
    const surface = classifyAndroidReleasePath(file);
    if (surface === "shared-native" || surface === `${variant}-native`) native.push(file);
    else if (surface === "bundle" || surface === `${variant}-bundle`) bundle.push(file);
    else if (surface === "unclassified") unclassified.push(file);
  }
  return { native, bundle, unclassified };
}

const touched = (surfaces: AndroidSurfacePaths) =>
  surfaces.native.length + surfaces.bundle.length + surfaces.unclassified.length > 0;

const Receipt = Schema.Struct({
  variant: Variant,
  package: Schema.NonEmptyString,
  sourceSha: Sha,
  runtime: Schema.NonEmptyString,
  updateCertificate: Fingerprint,
  privateRouteVerified: Schema.Boolean,
  installed: Schema.Boolean,
});
type Receipt = typeof Receipt.Type;
const CandidateProof = Schema.Struct({
  runtime: Schema.NonEmptyString,
  updateCertificate: Fingerprint,
});
type CandidateProof = typeof CandidateProof.Type;

const unverifiedInstall = (): Evidence => ({ nativeChanged: true, installUnverified: true });

function evidenceFor(
  surfaces: AndroidSurfacePaths,
  receipt: Receipt | undefined,
  candidate: CandidateProof | undefined,
): Evidence {
  const unclassified = surfaces.unclassified.length > 0;
  const nativeChanged = unclassified || surfaces.native.length > 0;
  if (nativeChanged || !receipt) {
    return { nativeChanged, ...(unclassified ? { unclassified: true } : {}) };
  }
  return {
    nativeChanged,
    ...(candidate ? { candidate } : {}),
    installed: {
      variant: receipt.variant,
      package: receipt.package,
      runtime: receipt.runtime,
      updateCertificate: receipt.updateCertificate,
      privateRouteVerified: receipt.privateRouteVerified,
    },
  };
}

export function collectPersonalAndroidRelease(input: {
  readonly plus: {
    readonly paths: readonly string[];
    readonly receipt?: Receipt;
    readonly candidate?: CandidateProof;
  };
  readonly lite: {
    readonly paths: readonly string[];
    readonly receipt?: Receipt;
    readonly candidate?: CandidateProof;
  };
}) {
  const plusInstalled = input.plus.receipt?.installed === true;
  const liteInstalled = input.lite.receipt?.installed === true;
  const plusDeliveryOnly = input.plus.receipt !== undefined && !plusInstalled;
  const liteDeliveryOnly = input.lite.receipt !== undefined && !liteInstalled;
  const plus = plusDeliveryOnly ? emptySurfaces : surfacesFor(input.plus.paths, "plus");
  const lite = liteDeliveryOnly ? emptySurfaces : surfacesFor(input.lite.paths, "lite");
  if (!plusDeliveryOnly && !liteDeliveryOnly && !touched(plus) && !touched(lite)) {
    return { kind: "none" as const, reason: "no-android-surface" as const };
  }
  const liteUnverified = liteDeliveryOnly || (plusDeliveryOnly && input.lite.receipt === undefined);
  return {
    kind: "release" as const,
    plus: plusDeliveryOnly
      ? unverifiedInstall()
      : touched(plus)
        ? evidenceFor(plus, plusInstalled ? input.plus.receipt : undefined, input.plus.candidate)
        : { scope: "skip" as const, reason: "No Plus files changed since the installed receipt." },
    lite: liteUnverified
      ? { scope: "shared" as const, evidence: unverifiedInstall() }
      : touched(lite)
        ? {
            scope: "shared" as const,
            evidence: evidenceFor(
              lite,
              liteInstalled ? input.lite.receipt : undefined,
              input.lite.candidate,
            ),
          }
        : {
            scope: "plus-only" as const,
            reason: "No Lite files changed since the installed receipt.",
          },
    surfaces: { plus, lite },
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

const changedPaths = Effect.fn("changedPaths")(function* (
  from: string,
  to: string,
  repoRoot?: string,
) {
  const git = yield* ChildProcessSpawner.ChildProcessSpawner;
  const output = yield* git
    .string(
      ChildProcess.make(
        "git",
        ["diff", "--name-only", "--diff-filter=ACDMRTUXB", from, to],
        repoRoot ? { cwd: repoRoot } : undefined,
      ),
    )
    .pipe(
      Effect.mapError(
        (error) =>
          new ReleasePlanError({
            message: `git diff ${from} ${to} failed: ${error instanceof Error ? error.message : String(error)}`,
          }),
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

function needsCandidateMeasurement(
  receipt: Receipt | undefined,
  paths: readonly string[],
  variant: PersonalAndroidVariant,
  existingCandidate: CandidateProof | undefined,
): boolean {
  if (existingCandidate || receipt?.installed !== true) return false;
  const surfaces = surfacesFor(paths, variant);
  return (
    surfaces.bundle.length > 0 && surfaces.native.length === 0 && surfaces.unclassified.length === 0
  );
}

// A measurement failure for one variant must not block the other: that variant falls back to an APK.
const measureCandidate = (repoRoot: string, variant: "plus" | "lite") =>
  measureCandidateProof({ repoRoot, variant }).pipe(
    Effect.catch((error) =>
      Console.error(
        `Could not measure the ${variant} candidate; building a full APK`,
        String(error),
      ).pipe(Effect.as(undefined)),
    ),
  );

export const approvalFromGit = Effect.fn("approvalFromGit")(function* (
  source: string,
  receiptsPath: string,
  base: string | undefined,
  options?: {
    readonly measureCandidates?: boolean;
    readonly repoRoot?: string;
  },
) {
  const fs = yield* FileSystem.FileSystem;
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
  if (!receipts) {
    return {
      kind: "release" as const,
      surfaces: { plus: emptySurfaces, lite: emptySurfaces },
      approval: {
        approvalId: `collected:${sourceSha}`,
        sourceSha,
        plus: unverifiedInstall(),
        lite: { scope: "shared" as const, evidence: unverifiedInstall() },
      } satisfies Approval,
    };
  }
  const plusFrom = receipts.plus.installed ? (base ?? receipts.plus.sourceSha) : undefined;
  const liteFrom = receipts.lite?.installed
    ? (base ?? receipts.lite.sourceSha)
    : receipts.lite
      ? undefined
      : plusFrom;
  const plusPaths = plusFrom ? yield* changedPaths(plusFrom, sourceSha, options?.repoRoot) : [];
  const litePaths =
    liteFrom === undefined
      ? []
      : liteFrom === plusFrom
        ? plusPaths
        : yield* changedPaths(liteFrom, sourceSha, options?.repoRoot);
  const repoRoot = options?.repoRoot ?? process.cwd();
  const plusCandidate =
    receipts.candidates?.plus ??
    (options?.measureCandidates &&
    needsCandidateMeasurement(receipts.plus, plusPaths, "plus", receipts.candidates?.plus)
      ? yield* measureCandidate(repoRoot, "plus")
      : undefined);
  const liteCandidate =
    receipts.candidates?.lite ??
    (options?.measureCandidates &&
    needsCandidateMeasurement(receipts.lite, litePaths, "lite", receipts.candidates?.lite)
      ? yield* measureCandidate(repoRoot, "lite")
      : undefined);
  const collected = collectPersonalAndroidRelease({
    plus: {
      paths: plusPaths,
      receipt: receipts.plus,
      ...(plusCandidate ? { candidate: plusCandidate } : {}),
    },
    lite: {
      paths: litePaths,
      ...(receipts.lite ? { receipt: receipts.lite } : {}),
      ...(liteCandidate ? { candidate: liteCandidate } : {}),
    },
  });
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
