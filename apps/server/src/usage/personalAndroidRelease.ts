import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { NonNegativeInt } from "@t3tools/contracts/baseSchemas";
import type { ProjectAndroidRelease } from "@t3tools/contracts/projectDashboard";
import * as HostProcess from "@t3tools/shared/HostProcess";

// Reads only manifest.json. Signing files (keystores, .properties, certs) are never opened.
// The schema is an allow-list: pid, startup, paths, alias and repoRoot are dropped on decode.

const Flavor = Schema.Struct({
  lastVersionCode: Schema.optional(Schema.NullOr(NonNegativeInt)),
  installedVersionCode: Schema.optional(Schema.NullOr(NonNegativeInt)),
  installed: Schema.optional(Schema.NullOr(Schema.Boolean)),
});

const Signing = Schema.Struct({
  present: Schema.optional(Schema.Boolean),
  storeFile: Schema.optional(Schema.NullOr(Schema.String)),
  certSha256: Schema.optional(Schema.NullOr(Schema.String)),
});

const Manifest = Schema.Struct({
  version: Schema.Literal(1),
  id: Schema.Literal("personal-android-release"),
  title: Schema.String,
  home: Schema.String,
  updatedAt: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.Literals(["idle", "building", "failed"]),
  watcher: Schema.Struct({
    running: Schema.Boolean,
    repoRoot: Schema.String,
  }),
  release: Schema.optional(
    Schema.Struct({
      lastCompletedSha: Schema.optional(Schema.NullOr(Schema.String)),
      lastAttemptedSha: Schema.optional(Schema.NullOr(Schema.String)),
      plus: Schema.optional(Flavor),
      lite: Schema.optional(Flavor),
    }),
  ),
  failure: Schema.optional(
    Schema.NullOr(Schema.Struct({ stage: Schema.String, message: Schema.String })),
  ),
  signing: Schema.optional(
    Schema.Struct({ plus: Schema.optional(Signing), lite: Schema.optional(Signing) }),
  ),
});

const decodeManifestText = Schema.decodeUnknownOption(Schema.fromJsonString(Manifest));
const CERT_SHA256 = /^[0-9a-f]{64}$/i;
const MESSAGE_MAX = 200;

const normalizeRepo = (path: Path.Path, platform: NodeJS.Platform, value: string) => {
  const resolved = path.resolve(value).replace(/[\\/]+$/, "");
  return platform === "win32" ? resolved.toLowerCase() : resolved;
};

const basename = (value: string) => value.split(/[\\/]/).pop() || null;

const firstLine = (value: string) => {
  const line = (value.split(/\r?\n/)[0] ?? "").trim();
  return line.length > MESSAGE_MAX ? `${line.slice(0, MESSAGE_MAX - 1)}…` : line;
};

const toFlavor = (flavor: typeof Flavor.Type | undefined) => ({
  lastVersionCode: flavor?.lastVersionCode ?? null,
  installedVersionCode: flavor?.installedVersionCode ?? null,
  installed: flavor?.installed ?? null,
});

const toSigning = (signing: typeof Signing.Type | undefined) => {
  if (!signing) return null;
  const cert = signing.certSha256 ?? null;
  return {
    present: signing.present ?? Boolean(signing.storeFile),
    storeFile: signing.storeFile ? basename(signing.storeFile) : null,
    certSha256: cert && CERT_SHA256.test(cert) ? cert : null,
  };
};

/** Returns null when the manifest is absent, unreadable, invalid, or belongs to another repo. */
export const readPersonalAndroidRelease = Effect.fn("UsageService.readPersonalAndroidRelease")(
  function* (input: { readonly baseDir: string; readonly workspaceRoot: string }) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const manifestPath = path.join(input.baseDir, "personal-android", "manifest.json");
    return yield* Effect.gen(function* () {
      if (!(yield* fileSystem.exists(manifestPath))) return null;
      const text = yield* fileSystem.readFileString(manifestPath);
      const decoded = decodeManifestText(text);
      if (Option.isNone(decoded)) return null;
      const manifest = decoded.value;
      if (
        normalizeRepo(path, platform, manifest.watcher.repoRoot) !==
        normalizeRepo(path, platform, input.workspaceRoot)
      ) {
        return null;
      }
      const release: ProjectAndroidRelease = {
        title: manifest.title,
        home: manifest.home,
        updatedAt: manifest.updatedAt ?? null,
        status: manifest.status,
        watcherRunning: manifest.watcher.running,
        lastCompletedSha: manifest.release?.lastCompletedSha ?? null,
        lastAttemptedSha: manifest.release?.lastAttemptedSha ?? null,
        plus: toFlavor(manifest.release?.plus),
        lite: toFlavor(manifest.release?.lite),
        failure: manifest.failure
          ? { stage: manifest.failure.stage, message: firstLine(manifest.failure.message) }
          : null,
        signing: {
          plus: toSigning(manifest.signing?.plus),
          lite: toSigning(manifest.signing?.lite),
        },
      };
      return release;
    }).pipe(
      Effect.catch((cause) =>
        Effect.logDebug("Personal Android release manifest unavailable.", { cause }).pipe(
          Effect.as(null),
        ),
      ),
    );
  },
);
