#!/usr/bin/env node
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Expo signatures require Node RSA PKCS#1 and X.509 verification.
import * as NodeCrypto from "node:crypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import JSZip from "jszip";

import { certificateFingerprint } from "./lib/android-candidate-proof.ts";
import { appChangesSince } from "./lib/android-relevant-commits.ts";
import { commandOutput } from "./lib/command-output.ts";
import type { AndroidVariant } from "./lib/update-route.ts";

class ReleaseError extends Schema.TaggedError<ReleaseError>()("ReleaseError", {
  message: Schema.String,
}) {}
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

// Pages that open in a native window, also when React has not started. They travel beside the
// bundle, and UpdateArchiveImporter.openPage finds them by the start of their key.
const NATIVE_PAGES: Readonly<Record<AndroidVariant, ReadonlyArray<readonly [string, string]>>> = {
  plus: [["sound-studio/index.html", "packages/shared/assets/sound-studio.html"]],
  lite: [],
};

const ExportMetadata = Schema.fromJsonString(
  Schema.Struct({
    fileMetadata: Schema.Struct({
      android: Schema.Struct({
        bundle: Schema.String,
        assets: Schema.Array(Schema.Struct({ path: Schema.String, ext: Schema.String })),
      }),
    }),
  }),
);
const Runtime = Schema.fromJsonString(Schema.Struct({ runtimeVersion: Schema.NonEmptyString }));
const PublicConfig = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeExportMetadata = Schema.decodeEffect(ExportMetadata);
const decodeRuntime = Schema.decodeEffect(Runtime);
const decodePublicConfig = Schema.decodeEffect(PublicConfig);

export const packPlusUpdate = Effect.fn("packPlusUpdate")(function* (options: {
  variant: AndroidVariant;
  since?: string;
  runtimeVersion?: string;
  key: string;
  output: string;
  json?: boolean;
}) {
  if (!options.output.endsWith(".t3update"))
    return yield* new ReleaseError({ message: "Output must end in .t3update" });
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const mobile = yield* path.fromFileUrl(new URL("../apps/mobile/", import.meta.url));
  const root = path.resolve(mobile, "../..");
  const dist = yield* fs.makeTempDirectoryScoped();
  const cli = (args: string[], stdout: "pipe" | "inherit" = "pipe") =>
    ChildProcess.make("node", args, {
      cwd: mobile,
      stdout,
      stderr: "inherit",
      env: { APP_VARIANT: options.variant, NODE_ENV: "production", CI: "true" },
      extendEnv: true,
    });
  const expo = "node_modules/expo/bin/cli";
  const exportBundle = Effect.gen(function* () {
    const exit = yield* spawner.exitCode(
      cli(
        [expo, "export", "--platform", "android", "--max-workers", "1", "--output-dir", dist],
        options.json ? "pipe" : "inherit",
      ),
    );
    if (exit !== 0) return yield* new ReleaseError({ message: `Expo export exited with ${exit}` });
    return yield* fs.readFileString(path.join(dist, "metadata.json"));
  });
  const { since } = options;
  const { metadataText, runtimeVersion, expoClient, t3Changes } = yield* Effect.all(
    {
      metadataText: exportBundle,
      runtimeVersion: options.runtimeVersion
        ? Effect.succeed(options.runtimeVersion)
        : commandOutput(
            cli([
              "node_modules/expo-updates/bin/cli.js",
              "runtimeversion:resolve",
              "--platform",
              "android",
            ]),
          ).pipe(
            Effect.flatMap(decodeRuntime),
            Effect.map((result) => result.runtimeVersion),
          ),
      expoClient: commandOutput(cli([expo, "config", "--type", "public", "--json"])).pipe(
        Effect.flatMap(decodePublicConfig),
      ),
      // Without the list the phone only says that there is an update, so it never blocks one.
      t3Changes: since
        ? Effect.promise(() =>
            appChangesSince(root, since, "HEAD", options.variant).catch(() => undefined),
          )
        : Effect.undefined,
    },
    { concurrency: "unbounded" },
  );
  const metadata = yield* decodeExportMetadata(metadataText);
  const asset = Effect.fn("packPlusUpdate.asset")(function* (
    file: string,
    ext: string,
    // The phone keeps an asset under its key and never loads the same key twice.
    keyOf: (hash: string) => string = () => path.basename(file),
  ) {
    const bytes = yield* fs.readFile(path.resolve(dist, file));
    const hash = NodeCrypto.createHash("sha256").update(bytes).digest();
    const name = `assets/${hash.toString("hex")}`;
    return {
      name,
      bytes,
      entry: {
        key: keyOf(hash.toString("hex")),
        hash: hash.toString("base64url"),
        fileExtension: `.${ext}`,
        contentType: "application/octet-stream",
        url: `https://updates.t3${options.variant}.invalid/${name}`,
      },
    };
  });
  const android = metadata.fileMetadata.android;
  const [bundle, ...assets] = yield* Effect.all(
    [
      asset(android.bundle, "bundle", (hash) => hash),
      ...android.assets.map((item) => asset(item.path, item.ext)),
      ...NATIVE_PAGES[options.variant].map(([page, file]) =>
        asset(path.join(root, file), "html", (hash) => `${page.replaceAll("/", ".")}-${hash}`),
      ),
    ],
    { concurrency: 8 },
  );
  // Keep ZIP entries in Expo order regardless of read completion order.
  const archive = new JSZip();
  for (const { name, bytes } of [...assets, bundle]) archive.file(name, bytes);
  const pages = assets.slice(android.assets.length);
  const updateId = NodeCrypto.randomUUID();
  const manifest = Buffer.from(
    yield* encodeJson({
      id: updateId,
      createdAt: DateTime.formatIso(yield* DateTime.now),
      runtimeVersion,
      launchAsset: bundle.entry,
      assets: assets.map(({ entry }) => entry),
      metadata: {},
      extra: {
        expoClient,
        ...(t3Changes ? { t3Changes } : {}),
      },
    }),
  );
  const key = yield* fs.readFileString(options.key);
  const cert = yield* fs.readFileString(
    path.join(
      mobile,
      options.variant === "lite"
        ? "native/update-archive/lite-certificate.pem"
        : "native/t3plus-android-control/update-certificate.pem",
    ),
  );
  const signature = NodeCrypto.sign("sha256", manifest, key);
  if (!NodeCrypto.verify("sha256", manifest, cert, signature))
    return yield* new ReleaseError({
      message: "Release key does not match the certificate for this variant",
    });
  archive.file("manifest.json", manifest);
  archive.file("signature.txt", signature.toString("base64"));
  const bytes = yield* Effect.promise(() => archive.generateAsync({ type: "uint8array" }));
  yield* fs.writeFile(options.output, bytes);
  const result = {
    output: path.resolve(options.output),
    variant: options.variant,
    runtimeVersion,
    updateId,
    sha256: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
    updateCertificate: certificateFingerprint(cert),
    sizeBytes: bytes.byteLength,
    // Expo names the bundle and every asset after a hash of its source, so equal metadata is an
    // equal app. The compiled bundle itself holds a random temporary path.
    contentHash: NodeCrypto.createHash("sha256")
      .update([runtimeVersion, metadataText, ...pages.map((page) => page.entry.key)].join("\n"))
      .digest("hex"),
  };
  if (options.json) {
    yield* Console.log(yield* encodeJson(result));
  } else {
    yield* Effect.log(`Signed ${options.output} for Android runtime ${runtimeVersion}`);
  }
  return result;
});

const command = Command.make(
  "pack-plus-update",
  {
    variant: Flag.Literals("variant", ["plus", "lite"]).pipe(Flag.withDefault("plus")),
    runtimeVersion: Flag.String("runtime-version").pipe(
      Flag.withDescription(
        "Runtime measured by the release planner for this checkout and variant.",
      ),
      Flag.withSchema(Schema.NonEmptyString),
      Flag.withDefault(""),
    ),
    since: Flag.String("since").pipe(
      Flag.withDescription("The commit of the installed APK. The update lists what came after it."),
      Flag.withDefault(""),
    ),
    key: Flag.String("key"),
    output: Flag.String("output"),
    json: Flag.Boolean("json").pipe(Flag.withDefault(false)),
  },
  (args) => packPlusUpdate(args).pipe(Effect.scoped),
);
if (import.meta.main) {
  Command.run(command, { version: "1" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
