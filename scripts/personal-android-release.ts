#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const Sha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/));
const Fingerprint = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const Variant = Schema.Literals(["plus", "lite"]);
const Evidence = Schema.Struct({
  nativeChanged: Schema.Boolean,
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
const Approval = Schema.Struct({
  approvalId: Schema.NonEmptyString,
  sourceSha: Sha,
  plus: Evidence,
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

export function planPersonalAndroidRelease(approval: Approval) {
  const base = (variant: keyof typeof packages) => ({
    jobId: `${approval.sourceSha}:${variant}`,
    sourceSha: approval.sourceSha,
    variant,
    package: packages[variant],
  });
  const evaluate = (variant: keyof typeof packages, evidence: Evidence) => {
    const { installed, candidate } = evidence;
    const reason = evidence.nativeChanged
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
    return { ...base(variant), action: reason ? ("apk" as const) : ("ota" as const), reason };
  };
  return {
    approvalId: approval.approvalId,
    sourceSha: approval.sourceSha,
    clientRequestId: `personal-android:${approval.sourceSha}`,
    jobs: [
      evaluate("plus", approval.plus),
      approval.lite.scope === "shared"
        ? evaluate("lite", approval.lite.evidence)
        : { ...base("lite"), action: "skip" as const, reason: approval.lite.reason },
    ],
  };
}

export const recordPersonalAndroidRelease = Effect.fn("recordPersonalAndroidRelease")(function* (
  directory: string,
  approval: Approval,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(directory, { recursive: true });
  const plan = planPersonalAndroidRelease(approval);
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
            if (!(yield* fs.exists(entry))) return yield* Effect.fail(error);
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

const command = Command.make(
  "personal-android-release",
  {
    approval: Flag.String("approval"),
    ledger: Flag.String("ledger"),
    dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false)),
  },
  ({ approval, ledger, dryRun }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const input = yield* decodeApproval(yield* fs.readFileString(approval));
      const git = yield* ChildProcessSpawner.ChildProcessSpawner;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const child = yield* git.spawn(
            ChildProcess.make("git", [
              "merge-base",
              "--is-ancestor",
              input.sourceSha,
              "refs/heads/main",
            ]),
          );
          if ((yield* child.exitCode) !== 0) {
            return yield* new ReleasePlanError({
              message: "Source must be committed on local main.",
            });
          }
        }),
      );
      const result = dryRun
        ? { plan: planPersonalAndroidRelease(input) }
        : yield* recordPersonalAndroidRelease(ledger, input);
      yield* Console.log(yield* encodeJson(result));
    }),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
