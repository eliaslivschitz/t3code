// oxlint-disable-next-line effecttsgo/node-builtin-import -- X.509 certificate SHA-256 fingerprinting requires node:crypto.
import * as NodeCrypto from "node:crypto";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import JSZip from "jszip";

export type PersonalAndroidVariant = "plus" | "lite";

export interface MeasuredCandidateProof {
  readonly runtime: string;
  readonly updateCertificate: string;
  /** Files and folders of this repo that the runtime fingerprint was computed from. */
  readonly nativeInputs: ReadonlyArray<string>;
}

export class CandidateMeasurementError extends Schema.TaggedError<CandidateMeasurementError>()(
  "CandidateMeasurementError",
  {
    message: Schema.String,
  },
) {}

const RuntimeResolveOutput = Schema.fromJsonString(
  Schema.Struct({
    runtimeVersion: Schema.NonEmptyString,
    fingerprintSources: Schema.Array(
      Schema.Struct({
        type: Schema.String,
        filePath: Schema.optional(Schema.String),
        // Null for a folder whose files the config ignores.
        hash: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  }),
);
const decodeRuntimeResolve = Schema.decodeEffect(RuntimeResolveOutput);

export function certificateFingerprint(pem: string): string {
  return new NodeCrypto.X509Certificate(pem).fingerprint256.replaceAll(":", "").toLowerCase();
}

export function variantCertificateRelativePath(variant: PersonalAndroidVariant): string {
  return variant === "lite"
    ? "apps/mobile/native/update-archive/lite-certificate.pem"
    : "apps/mobile/native/t3plus-android-control/update-certificate.pem";
}

export const readVariantCertificateFingerprint = Effect.fn("readVariantCertificateFingerprint")(
  function* (repoRoot: string, variant: PersonalAndroidVariant) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const certPath = path.join(repoRoot, variantCertificateRelativePath(variant));
    const pem = yield* fs.readFileString(certPath).pipe(
      Effect.mapError(
        (error) =>
          new CandidateMeasurementError({
            message: `Failed to read ${variant} update certificate at ${certPath}: ${error instanceof Error ? error.message : String(error)}`,
          }),
      ),
    );
    return yield* Effect.try({
      try: () => certificateFingerprint(pem),
      catch: (error) =>
        new CandidateMeasurementError({
          message: `Invalid X.509 certificate at ${certPath}: ${error instanceof Error ? error.message : String(error)}`,
        }),
    });
  },
);

const resolveAndroidRuntime = Effect.fn("resolveAndroidRuntime")(function* (
  repoRoot: string,
  variant: PersonalAndroidVariant,
) {
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const mobileDir = path.join(repoRoot, "apps", "mobile");
  const raw = yield* spawner
    .string(
      ChildProcess.make(
        "node",
        ["node_modules/expo-updates/bin/cli.js", "runtimeversion:resolve", "--platform", "android"],
        {
          cwd: mobileDir,
          stdout: "pipe",
          stderr: "pipe",
          env: {
            APP_VARIANT: variant,
            NODE_ENV: "production",
            CI: "true",
          },
          extendEnv: true,
        },
      ),
    )
    .pipe(
      // Fingerprinting hashes the whole native tree; on a loaded Legion it took over 2 minutes.
      Effect.timeout(Duration.minutes(10)),
      Effect.mapError(
        (error) =>
          new CandidateMeasurementError({
            message: `expo-updates runtimeversion:resolve failed for ${variant}: ${error instanceof Error ? error.message : String(error)}`,
          }),
      ),
    );
  const { runtimeVersion, fingerprintSources } = yield* decodeRuntimeResolve(raw).pipe(
    Effect.mapError(
      (error) =>
        new CandidateMeasurementError({
          message: `Invalid runtimeversion:resolve JSON for ${variant}: ${error instanceof Error ? error.message : String(error)}`,
        }),
    ),
  );
  return {
    runtime: runtimeVersion,
    nativeInputs: fingerprintSources
      .flatMap(({ type, filePath, hash }) =>
        (type === "file" || type === "dir") && filePath && hash !== null
          ? [path.relative(repoRoot, path.resolve(mobileDir, filePath)).replaceAll("\\", "/")]
          : [],
      )
      .filter((input) => !input.includes("node_modules/")),
  };
});

/**
 * The fingerprint that the installed app compares an update with. build-android-plus.ps1 checked it
 * against the sources. Measuring those again could time out and cost the finished build.
 */
export const readApkRuntime = Effect.fn("readApkRuntime")(function* (apkPath: string) {
  const fs = yield* FileSystem.FileSystem;
  const bytes = yield* fs.readFile(apkPath);
  const runtime = yield* Effect.tryPromise({
    try: async () => (await JSZip.loadAsync(bytes)).file("assets/fingerprint")?.async("string"),
    catch: (error) => new CandidateMeasurementError({ message: String(error) }),
  });
  if (!runtime?.trim())
    return yield* new CandidateMeasurementError({ message: "It has no runtime fingerprint" });
  return runtime.trim();
});

export const measureCandidateProof = Effect.fn("measureCandidateProof")(function* (options: {
  readonly repoRoot: string;
  readonly variant: PersonalAndroidVariant;
}) {
  const [measured, updateCertificate] = yield* Effect.all([
    resolveAndroidRuntime(options.repoRoot, options.variant),
    readVariantCertificateFingerprint(options.repoRoot, options.variant),
  ]);
  return { ...measured, updateCertificate } satisfies MeasuredCandidateProof;
});
