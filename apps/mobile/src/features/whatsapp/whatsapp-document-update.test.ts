import * as NodeCrypto from "node:crypto";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { applyWhatsAppDocument } from "./whatsapp-document-update";

const state = vi.hoisted(() => ({
  contents: "<!doctype html>",
  exists: true,
  platform: "android",
  paths: [] as string[][],
}));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return state.platform;
    },
  },
}));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: async (_algorithm: string, text: string) =>
    NodeCrypto.createHash("sha256").update(text).digest("hex"),
}));
vi.mock("expo-file-system", () => ({
  Paths: { document: "private-files" },
  File: class {
    constructor(...path: string[]) {
      state.paths.push(path);
    }
    get exists() {
      return state.exists;
    }
    get size() {
      return state.contents.length;
    }
    text() {
      return Promise.resolve(state.contents);
    }
  },
}));

const key = "a".repeat(32);
const sha256 = NodeCrypto.createHash("sha256").update("<!doctype html>").digest("hex");
function release(id: string, documentKey = key) {
  return {
    id,
    extra: { t3Plugin: "whatsapp", t3Document: { key: documentKey, sha256 } },
    assets: [
      {
        key: documentKey,
        fileExtension: ".html",
        url: "https://updates.t3plus.invalid/assets/" + sha256,
      },
    ],
  };
}
beforeEach(() => {
  state.contents = "<!doctype html>";
  state.exists = true;
  state.platform = "android";
  state.paths.length = 0;
});

it("reads only the local private file explicitly declared in the signed release", async () => {
  expect(await applyWhatsAppDocument(release("verified"))).toBe(true);
  expect(state.paths).toEqual([["private-files", ".expo-internal", key + ".html"]]);
});
it("rejects a payload changed after Expo accepted it", async () => {
  state.contents = "<!doctype html>tampered";
  await expect(applyWhatsAppDocument(release("corrupt"))).rejects.toThrow("integrity");
});
it("rejects invalid paths and undeclared assets before opening a file", async () => {
  await expect(applyWhatsAppDocument(release("traversal", "../other"))).rejects.toThrow();
  await expect(applyWhatsAppDocument({ ...release("missing"), assets: [] })).rejects.toThrow();
  expect(state.paths).toHaveLength(0);
});
it("declines absent local files, other platforms, and unrelated plugin updates", async () => {
  state.exists = false;
  expect(await applyWhatsAppDocument(release("absent"))).toBe(false);
  state.exists = true;
  state.platform = "ios";
  expect(await applyWhatsAppDocument(release("ios"))).toBe(false);
  state.platform = "android";
  expect(await applyWhatsAppDocument({ ...release("other"), extra: { t3Plugin: "other" } })).toBe(
    false,
  );
  expect(state.paths).toHaveLength(1);
});
