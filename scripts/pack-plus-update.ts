#!/usr/bin/env node
// oxlint-disable effecttsgo/process-env-in-effect -- build and release tooling is a plain Node script that runs outside an Effect service.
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
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import JSZip from "jszip";

import { certificateFingerprint } from "./lib/android-candidate-proof.ts";

class ReleaseError extends Schema.TaggedError<ReleaseError>()("ReleaseError", {
  message: Schema.String,
}) {}
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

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
  variant?: "plus" | "lite";
  plugin?: string;
  documentOnly?: boolean;
  key: string;
  output: string;
  json?: boolean;
}) {
  if (options.plugin && !/^[a-z][a-z0-9-]*$/.test(options.plugin))
    return yield* new ReleaseError({ message: "Invalid plugin ID" });
  if (options.documentOnly && options.plugin !== "whatsapp")
    return yield* new ReleaseError({ message: "Document-only updates require --plugin whatsapp" });
  if (!options.output.endsWith(".t3update"))
    return yield* new ReleaseError({ message: "Output must end in .t3update" });
  if (
    options.variant === "lite" &&
    (!process.env.EXPO_PUBLIC_T3_LITE_ENVIRONMENT || !process.env.EXPO_PUBLIC_T3_LITE_THREAD)
  )
    return yield* new ReleaseError({
      message: "Lite releases require their environment and thread IDs",
    });
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const mobile = yield* path.fromFileUrl(new URL("../apps/mobile/", import.meta.url));
  const dist = yield* fs.makeTempDirectoryScoped();
  const cli = (args: string[], stdout: "pipe" | "inherit" = "pipe") =>
    ChildProcess.make("node", args, {
      cwd: mobile,
      stdout,
      stderr: "inherit",
      env: { APP_VARIANT: options.variant ?? "plus", NODE_ENV: "production", CI: "true" },
      extendEnv: true,
    });
  const expo = "node_modules/expo/bin/cli";
  const exit = yield* spawner.exitCode(
    cli(
      [expo, "export", "--platform", "android", "--max-workers", "1", "--output-dir", dist],
      options.json ? "pipe" : "inherit",
    ),
  );
  if (exit !== 0) return yield* new ReleaseError({ message: `Expo export exited with ${exit}` });
  const metadata = yield* decodeExportMetadata(
    yield* fs.readFileString(path.join(dist, "metadata.json")),
  );
  const { runtimeVersion } = yield* decodeRuntime(
    yield* spawner.string(
      cli([
        "node_modules/expo-updates/bin/cli.js",
        "runtimeversion:resolve",
        "--platform",
        "android",
      ]),
    ),
  );
  const expoClient = yield* decodePublicConfig(
    yield* spawner.string(cli([expo, "config", "--type", "public", "--json"])),
  );
  const archive = new JSZip();
  const asset = Effect.fn("packPlusUpdate.asset")(function* (
    file: string,
    ext: string,
    launch = false,
  ) {
    const bytes = yield* fs.readFile(path.join(dist, file));
    const hash = NodeCrypto.createHash("sha256").update(bytes).digest();
    const name = `assets/${hash.toString("hex")}`;
    archive.file(name, bytes);
    return {
      key: launch ? hash.toString("hex") : path.basename(file),
      hash: hash.toString("base64url"),
      fileExtension: `.${ext}`,
      contentType: "application/octet-stream",
      url: `https://updates.t3${options.variant ?? "plus"}.invalid/${name}`,
    };
  });
  const android = metadata.fileMetadata.android;
  const assets = yield* Effect.forEach(android.assets, (item) => asset(item.path, item.ext));
  let t3Document: { key: string; sha256: string } | undefined;
  if (options.documentOnly) {
    const html = yield* fs.readFile(
      path.resolve(mobile, "../../packages/shared/assets/openwa-personal.html"),
    );
    const hash = NodeCrypto.createHash("sha256").update(html).digest();
    const document = assets.find(
      (item) => item.fileExtension === ".html" && item.hash === hash.toString("base64url"),
    );
    if (!document)
      return yield* new ReleaseError({ message: "Export is missing the WhatsApp document" });
    t3Document = { key: document.key, sha256: hash.toString("hex") };
  }
  const updateId = NodeCrypto.randomUUID();
  const manifest = Buffer.from(
    yield* encodeJson({
      id: updateId,
      createdAt: DateTime.formatIso(yield* DateTime.now),
      runtimeVersion,
      launchAsset: yield* asset(android.bundle, "bundle", true),
      assets,
      metadata: {},
      extra: {
        expoClient,
        ...(options.plugin ? { t3Plugin: options.plugin } : {}),
        ...(t3Document ? { t3Document } : {}),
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
    variant: options.variant ?? "plus",
    runtimeVersion,
    updateId,
    sha256: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
    updateCertificate: certificateFingerprint(cert),
    sizeBytes: bytes.byteLength,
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
    plugin: Flag.String("plugin").pipe(Flag.withDefault("")),
    documentOnly: Flag.Boolean("document-only").pipe(Flag.withDefault(false)),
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
