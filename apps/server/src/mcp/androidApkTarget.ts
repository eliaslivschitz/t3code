import * as EffectNodeStream from "@effect/platform-node/NodeStream";
import { PhoneBridgeError } from "@t3tools/contracts/phoneBridge";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { openZipArchive } from "../zipArchive.ts";

const ANDROID_APK_PACKAGES = { plus: "com.t3tools.t3code", lite: "local.t3.lite" } as const;
type AndroidApkTarget = keyof typeof ANDROID_APK_PACKAGES;

const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const AXML_FILE_TYPE = 0x0003;
const STRING_POOL_TYPE = 0x0001;
const START_ELEMENT_TYPE = 0x0102;
const UTF8_FLAG = 0x100;
const NO_INDEX = 0xffffffff;
const TYPE_STRING = 0x03;

const readCompiledManifest = (buf: Uint8Array) => {
  const data = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  try {
    if (data.readUInt16LE(0) !== AXML_FILE_TYPE) return undefined;
    let pool: number | undefined;
    const str = (index: number): string | undefined => {
      if (pool === undefined || index === NO_INDEX || index >= data.readUInt32LE(pool + 8)) {
        return undefined;
      }
      const utf8 = (data.readUInt32LE(pool + 16) & UTF8_FLAG) !== 0;
      let at =
        pool +
        data.readUInt32LE(pool + 20) +
        data.readUInt32LE(pool + data.readUInt16LE(pool + 2) + index * 4);
      if (utf8) {
        at += data[at]! & 0x80 ? 2 : 1;
        let length = data[at]!;
        if (length & 0x80) length = ((length & 0x7f) << 8) | data[++at]!;
        at += 1;
        return data.toString("utf8", at, at + length);
      }
      let length = data.readUInt16LE(at);
      if (length & 0x8000) length = ((length & 0x7fff) << 16) | data.readUInt16LE((at += 2));
      at += 2;
      return data.toString("utf16le", at, at + length * 2);
    };
    let offset = data.readUInt16LE(2);
    while (offset + 8 <= data.length) {
      const type = data.readUInt16LE(offset);
      const headerSize = data.readUInt16LE(offset + 2);
      const size = data.readUInt32LE(offset + 4);
      if (size < 8 || offset + size > data.length) return undefined;
      if (type === STRING_POOL_TYPE) pool = offset;
      if (type === START_ELEMENT_TYPE) {
        if (str(data.readUInt32LE(offset + 20)) !== "manifest") return undefined;
        const attrBase = offset + headerSize + data.readUInt16LE(offset + 24);
        const attrSize = data.readUInt16LE(offset + 26);
        const attrCount = data.readUInt16LE(offset + 28);
        let packageName: string | undefined;
        let versionCode: number | undefined;
        let versionCodeMajor = 0;
        for (let i = 0; i < attrCount; i++) {
          const attr = attrBase + i * attrSize;
          const name = str(data.readUInt32LE(attr + 4));
          const ns = data.readUInt32LE(attr);
          const value = data.readUInt32LE(attr + 16);
          if (name === "package" && ns === NO_INDEX) {
            const raw = data.readUInt32LE(attr + 8);
            packageName =
              raw !== NO_INDEX
                ? str(raw)
                : data[attr + 15] === TYPE_STRING
                  ? str(value)
                  : undefined;
          }
          if (
            str(ns) === "http://schemas.android.com/apk/res/android" &&
            (data[attr + 15] === 0x10 || data[attr + 15] === 0x11)
          ) {
            if (name === "versionCode") versionCode = value;
            if (name === "versionCodeMajor") versionCodeMajor = value;
          }
        }
        const fullVersion =
          versionCode === undefined ? undefined : versionCodeMajor * 0x100000000 + versionCode;
        return {
          packageName,
          versionCode: Number.isSafeInteger(fullVersion) ? fullVersion : undefined,
        };
      }
      offset += size;
    }
    return undefined;
  } catch {
    return undefined;
  }
};

const apkError = (message: string) => new PhoneBridgeError({ code: "bridge_error", message });

/** Which T3 app an APK installs into, read from its manifest package. */
export const readAndroidApkManifest = Effect.fn("androidApkTarget.readManifest")(function* (
  apkPath: string,
) {
  const archive = yield* openZipArchive(apkPath, (_detail, cause) =>
    apkError(
      cause instanceof Error && "code" in cause && /^E[A-Z]+$/.test(String(cause.code))
        ? "Could not read the APK."
        : "Could not read the APK. Invalid APK archive. Pass a valid T3Code+ or T3 Lite APK.",
    ),
  );
  let manifest: Uint8Array | undefined;
  for (;;) {
    const entry = yield* archive.next;
    if (!entry) break;
    if (entry.fileName !== "AndroidManifest.xml") continue;
    if (entry.uncompressedSize > MAX_MANIFEST_BYTES) break;
    manifest = yield* Effect.gen(function* () {
      const readable = yield* archive.streamEntry(entry);
      return yield* EffectNodeStream.fromReadable<Uint8Array, PhoneBridgeError>({
        evaluate: () => readable,
        onError: () => apkError("Could not read the APK manifest."),
      }).pipe(Stream.mkUint8Array);
    }).pipe(Effect.scoped);
    break;
  }
  const parsed = manifest ? readCompiledManifest(manifest) : undefined;
  const packageName = parsed?.packageName;
  const target = (Object.keys(ANDROID_APK_PACKAGES) as AndroidApkTarget[]).find(
    (key) => ANDROID_APK_PACKAGES[key] === packageName,
  );
  if (!target) {
    return yield* apkError(
      `The APK package is ${packageName ?? "unreadable"}. Only ${ANDROID_APK_PACKAGES.plus} (T3Code+) and ${ANDROID_APK_PACKAGES.lite} (T3 Lite) APKs can be queued for background install.`,
    );
  }
  return { target, versionCode: parsed?.versionCode };
}, Effect.scoped);

export const readAndroidApkTarget = Effect.fn("androidApkTarget.read")(function* (apkPath: string) {
  return (yield* readAndroidApkManifest(apkPath)).target;
});
