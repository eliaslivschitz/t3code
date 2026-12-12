// @effect-diagnostics-next-line nodeBuiltinImport:off -- execFile invokes the pinned Java binary with an abort signal and bounded output.
import * as NodeChildProcess from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Hash the opened file incrementally while copying its bytes.
import * as NodeCrypto from "node:crypto";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Snapshot verification needs inode identity and exclusive file descriptors.
import * as NodeFSP from "node:fs/promises";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Host-native canonical path comparisons enforce the release root.
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeStream from "@effect/platform-node/NodeStream";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { openZipArchive } from "../zipArchive.ts";
import { readAndroidApkManifest } from "./androidApkTarget.ts";

export class DeliveryError extends Schema.TaggedError<DeliveryError>()(
  "AndroidReleaseDeliveryError",
  { message: Schema.String, invalid: Schema.optional(Schema.Boolean) },
) {}
export const isDeliveryError = Schema.is(DeliveryError);
export const deliveryError = (cause: unknown) =>
  isDeliveryError(cause)
    ? cause
    : new DeliveryError({ message: cause instanceof Error ? cause.message : String(cause) });
export const invalidArtifact = (message: string) => new DeliveryError({ message, invalid: true });
export const releases = {
  plus: {
    package: "com.t3tools.t3code",
    pin: "40b512db3a17af8cca4e263a715e1694887ff0d99d09bd9776ec9421223da8fe",
  },
  lite: {
    package: "local.t3.lite",
    pin: "261f055cec2525951add860d1f0b9cb87fdf77be75d4d5e7547e6ba8a1648a79",
  },
} as const;
const variant = Schema.Literals(["plus", "lite"]);
export const InboxItem = Schema.Struct({
  sourceSha: Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/)),
  artifactPath: Schema.String,
  artifactSha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  variant,
  package: Schema.String,
  kind: Schema.Literals(["apk", "ota"]),
  runtimeVersion: Schema.NonEmptyString,
  updateCertificate: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  updateId: Schema.optional(Schema.String),
});
export type InboxItem = typeof InboxItem.Type;
export const decodeInbox = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      items: Schema.Array(InboxItem),
    }),
  ),
);
const decodeManifest = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      runtimeVersion: Schema.String,
      extra: Schema.Struct({
        expoClient: Schema.Struct({ android: Schema.Struct({ package: Schema.String }) }),
      }),
    }),
  ),
);
const maxBytes = 256 * 1024 * 1024;
const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
export const snapshot = async (root: string, directory: string, item: InboxItem) => {
  // The producer keeps artifacts directly under artifacts/. Nested paths and links have no role here.
  const canonical = await NodeFSP.realpath(root);
  if (
    NodePath.relative(canonical, NodePath.resolve(root)) !== "" ||
    NodePath.relative(canonical, NodePath.dirname(item.artifactPath)) !== "" ||
    !NodePath.isAbsolute(item.artifactPath) ||
    NodePath.relative(item.artifactPath, await NodeFSP.realpath(item.artifactPath)) !== ""
  )
    throw invalidArtifact("Artifact outside the canonical release directory");
  if (
    !/^[a-f0-9]{64}$/.test(item.artifactSha256) ||
    !/^[a-f0-9]{40}$/.test(item.sourceSha) ||
    item.package !== releases[item.variant].package
  )
    throw invalidArtifact("Invalid release identity");
  if (NodePath.sep === "\\") {
    const environment = HostProcess.Environment.defaultValue();
    // NTFS reparse tags include types that Node's lstat does not report as symlinks.
    const systemRoot = environment.SystemRoot;
    if (!systemRoot || !NodePath.isAbsolute(systemRoot))
      throw new Error("Missing Windows system directory");
    await execFile(
      NodePath.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$ErrorActionPreference='Stop'; $p=$env:T3_RELEASE_INSPECT; while ($p) { if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) { throw 'Reparse point in artifact path' }; $p=[IO.Path]::GetDirectoryName($p) }",
      ],
      {
        env: { ...environment, T3_RELEASE_INSPECT: item.artifactPath },
        windowsHide: true,
        timeout: 15000,
      },
    );
  }
  const source = await NodeFSP.open(item.artifactPath, "r");
  try {
    const info = await source.stat();
    const before = await NodeFSP.lstat(item.artifactPath);
    if (
      !before.isFile() ||
      !info.isFile() ||
      info.dev !== before.dev ||
      info.ino !== before.ino ||
      info.size <= 0 ||
      info.size > maxBytes
    )
      throw invalidArtifact("Invalid release artifact");
    const path = NodePath.join(
      directory,
      NodeCrypto.randomUUID() + (item.kind === "apk" ? ".apk" : ".t3update"),
    );
    const out = await NodeFSP.open(path, "wx", 0o600);
    let complete = false;
    try {
      const hash = NodeCrypto.createHash("sha256");
      let size = 0;
      const buffer = Buffer.allocUnsafe(128 * 1024);
      for (;;) {
        const { bytesRead } = await source.read(buffer, 0, buffer.length, null);
        if (!bytesRead) break;
        const chunk = buffer.subarray(0, bytesRead);
        size += bytesRead;
        if (size > maxBytes) throw invalidArtifact("Oversize release artifact");
        hash.update(chunk);
        await out.writeFile(chunk);
      }
      if (size !== info.size || hash.digest("hex") !== item.artifactSha256)
        throw invalidArtifact("Release size or sha256 mismatch");
      complete = true;
      return path;
    } finally {
      await out.close();
      if (!complete) await NodeFSP.unlink(path).catch(() => undefined);
    }
  } finally {
    await source.close();
  }
};
export function classifySignerFailure(error: unknown) {
  const result = error as { code?: unknown; killed?: boolean; stderr?: string; stdout?: string };
  // Spawn failures, timeout, unusable jars, JVM startup failures and resource exhaustion are retryable.
  const output = [result?.stderr, result?.stdout].join("\n");
  return typeof result?.code === "number" &&
    !result.killed &&
    /^DOES NOT VERIFY\s*$/m.test(output) &&
    !/OutOfMemoryError|Could not create the Java Virtual Machine/i.test(output)
    ? invalidArtifact("APK verification failed")
    : deliveryError(error);
}
export const inspectRelease = Effect.fn("AndroidReleaseDelivery.inspect")(function* (
  path: string,
  item: InboxItem,
  java: string,
  jar: string,
) {
  if (item.kind === "apk") {
    const manifest = yield* readAndroidApkManifest(path).pipe(
      Effect.mapError(() => invalidArtifact("Malformed APK manifest")),
    );
    if (manifest.target !== item.variant || !manifest.versionCode)
      return yield* invalidArtifact("APK target or version mismatch");
    const result = yield* Effect.tryPromise({
      try: (signal) =>
        execFile(java, ["-jar", jar, "verify", "--print-certs", path], {
          timeout: 60_000,
          windowsHide: true,
          signal,
        }),
      catch: classifySignerFailure,
    });
    const digests = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(
        (line) => !line.startsWith("Source Stamp") && line.includes("certificate SHA-256 digest:"),
      )
      .map((line) =>
        line.split("certificate SHA-256 digest:").at(-1)?.trim().replaceAll(":", "").toLowerCase(),
      );
    if (!digests.length || digests.some((d) => d !== releases[item.variant].pin))
      return yield* invalidArtifact("APK signer mismatch");
    return manifest.versionCode;
  }
  const archive = yield* openZipArchive(path, (message) => deliveryError(message));
  let found = false;
  for (;;) {
    const entry = yield* archive.next;
    if (!entry) break;
    if (entry.fileName !== "manifest.json") continue;
    if (found || entry.uncompressedSize > 2 * 1024 * 1024)
      return yield* deliveryError("Ambiguous or oversized update manifest");
    const stream = yield* archive.streamEntry(entry);
    const bytes = yield* NodeStream.fromReadable({
      evaluate: () => stream,
      onError: () => deliveryError("Unreadable update manifest"),
    }).pipe(Stream.mkUint8Array);
    const manifest = yield* decodeManifest(Buffer.from(bytes).toString("utf8"));
    if (
      manifest.id === item.updateId &&
      manifest.runtimeVersion === item.runtimeVersion &&
      manifest.extra.expoClient.android.package === item.package
    )
      found = true;
    else return yield* deliveryError("Update manifest does not match release target");
  }
  if (found) return null;
  return yield* deliveryError("Missing update manifest");
}, Effect.scoped);
