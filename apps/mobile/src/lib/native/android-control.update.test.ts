import { beforeEach, expect, it, vi } from "vite-plus/test";

const api = vi.hoisted(() => ({ importExpoUpdate: vi.fn(), dispatchBridge: vi.fn() }));
vi.mock("react-native", () => ({
  NativeModules: { T3PlusAndroidControl: api },
  Platform: { OS: "android" },
}));
vi.mock("../../features/image-gen/nativeImageGen", () => ({ nativeImageGen: null }));

import { ANDROID_BRIDGE_CAPABILITIES, dispatchAndroidBridge } from "./android-control";

beforeEach(() => vi.resetAllMocks());

it.each(["plus", "lite"])("passes the one-shot offer to the native %s importer", async (target) => {
  const params = { target, url: "https://fixture.invalid/file", sha256: "f".repeat(64), size: 42 };
  api.importExpoUpdate.mockResolvedValue("already-imported");
  expect(ANDROID_BRIDGE_CAPABILITIES).toContain("importExpoUpdate");
  await expect(dispatchAndroidBridge("importExpoUpdate", params)).resolves.toEqual({
    ok: true,
    result: "already-imported",
  });
  expect(api.importExpoUpdate).toHaveBeenCalledWith(target, params.url, params.sha256, 42);
  expect(api.dispatchBridge).not.toHaveBeenCalled();
});

it("reports Expo rejection to the caller", async () => {
  api.importExpoUpdate.mockRejectedValue(new Error("Incorrect signature"));
  await expect(
    dispatchAndroidBridge("importExpoUpdate", {
      target: "lite",
      url: "https://fixture.invalid/file",
      sha256: "f".repeat(64),
      size: 42,
    }),
  ).resolves.toEqual({ ok: false, error: "Incorrect signature" });
});

it("asks for an APK upgrade when this Plus build has no importer", async () => {
  const previous = api.importExpoUpdate;
  delete (api as { importExpoUpdate?: unknown }).importExpoUpdate;
  vi.resetModules();
  try {
    const loaded = await import("./android-control");
    expect(loaded.ANDROID_BRIDGE_CAPABILITIES).not.toContain("importExpoUpdate");
    await expect(
      loaded.dispatchAndroidBridge("importExpoUpdate", {
        target: "plus",
        url: "https://fixture.invalid/file",
        sha256: "a".repeat(64),
        size: 1,
      }),
    ).resolves.toEqual({
      ok: false,
      error: "Upgrade the T3Code+ APK to import signed updates.",
    });
  } finally {
    api.importExpoUpdate = previous;
  }
});

it("keeps ordinary APK installation on the Android installer", async () => {
  api.dispatchBridge.mockResolvedValue(JSON.stringify({ ok: true, result: { started: true } }));
  await expect(
    dispatchAndroidBridge("installApk", { path: "cache:/release.apk" }),
  ).resolves.toEqual({
    ok: true,
    result: { started: true },
  });
  expect(api.importExpoUpdate).not.toHaveBeenCalled();
});

it("sends startIntent under the native dispatcher's name", async () => {
  api.dispatchBridge.mockResolvedValue(JSON.stringify({ ok: true, result: { started: true } }));
  await dispatchAndroidBridge("startIntent", { action: "android.intent.action.VIEW" });
  expect(JSON.parse(api.dispatchBridge.mock.calls[0]![0])).toMatchObject({ method: "intent" });
});
