import type { ToStepsPage } from "@t3tools/client-runtime/voice-input";
import { EnvironmentId, type SpeechSteps } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { appAtomRegistry } from "../../state/atom-registry";
import { chooseVoiceDestination, voiceGrantAtom, voiceRouteAtom } from "./voiceDestination";
import { environmentCatalog } from "../../connection/catalog";
import { environmentServerConfigsAtom } from "../../state/server";
import {
  drawnStepsAtom,
  floatingRouteReadyAtom,
  phoneSteps,
  phoneStepsRouteAtom,
  phoneStepsTranscriberAtom,
} from "./phoneSteps";
import { readVoiceGrant } from "./voiceGrantStorage";
import { liteDictation } from "./liteDictation";

const mocks = vi.hoisted(() => ({
  fold: false,
  read: vi.fn<() => Promise<string | null>>(async () => null),
  write: vi.fn(),
  markerRead: vi.fn<() => string>(),
  markerWrite: vi.fn<(id: string) => void>(),
  probe: vi.fn(),
  catalogReady: false,
  steps: undefined as SpeechSteps | null | undefined,
  fetch: vi.fn<typeof fetch>(),
}));
vi.mock("../layout/plus-fold", () => ({
  get isPlusFold() {
    return mocks.fold;
  },
}));
vi.mock("../../native/hexPcmRecorder", () => ({ hasNativeHexPcmRecorder: () => true }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { extra: { appVariant: "lite" } } } }));
vi.mock("expo", () => ({
  requireOptionalNativeModule: () => ({ decodeRecording: async () => new Uint8Array([0, 0]) }),
}));
vi.mock("expo/fetch", () => ({ fetch: mocks.fetch }));
vi.mock("expo-file-system", () => ({
  Paths: { document: "file:///app/" },
  File: class {
    textSync = mocks.markerRead;
    writeSync = mocks.markerWrite;
    write(id: string) {
      return Promise.resolve().then(() => mocks.markerWrite(id));
    }
  },
}));
vi.mock("expo-secure-store", () => ({
  getItem: () => null,
  getItemAsync: mocks.read,
  setItem: mocks.write,
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
}));
vi.mock("../../lib/uuid", () => {
  let nextGrant = 0;
  return { uuidv4: () => `test-grant-${++nextGrant}` };
});
vi.mock("../../lib/protectedData", () => ({ whenProtectedDataAvailable: async () => {} }));
vi.mock("../../connection/runtime", async () => ({
  connectionAtomRuntime: Atom.runtime((await import("effect/http")).FetchHttpClient.layer),
}));
vi.mock("../../connection/catalog", () => ({
  environmentCatalog: {
    catalogValueAtom: Atom.make(() => ({
      isReady: mocks.catalogReady,
      entries: new Map([["offline", { enabled: true }]]),
    })),
  },
}));
vi.mock("../../state/server", () => ({
  environmentServerConfigsAtom: Atom.make(() =>
    mocks.steps === undefined
      ? new Map()
      : new Map([
          [
            "offline",
            {
              environment: { capabilities: {} },
              settings: { speechSteps: mocks.steps },
            },
          ],
        ]),
  ),
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: {
    presentationAtom: Atom.family((id: string) => {
      mocks.probe(id);
      return Atom.make({
        connection: { phase: id === "offline" ? "offline" : "connected" },
        serverConfig: {
          environment: {
            capabilities: { voiceTranscription: true, cloudVoiceTranscription: true },
          },
        },
      });
    }),
  },
}));
vi.mock("../../state/session", async () => {
  const Option = await import("effect/Option");
  return {
    environmentSession: {
      preparedConnectionValueAtom: Atom.family((environmentId: string) =>
        Atom.make(
          Option.some({
            environmentId,
            httpBaseUrl: `https://${environmentId}.test`,
            httpAuthorization: { _tag: "Bearer", token: "fixture" },
          }),
        ),
      ),
      sessionStateAtom: Atom.family((_id: string) => Atom.make(true)),
    },
    sessionHasScope: () => true,
  };
});

it.each(["secure store", "marker"])(
  "revokes across restarts when writing the %s fails",
  async (failedStore) => {
    let saved: string | null = null;
    let marker = "";
    mocks.read.mockImplementation(async () => saved);
    mocks.write.mockImplementation((_key: string, value: string) => {
      saved = value;
    });
    mocks.markerRead.mockImplementation(() => marker);
    mocks.markerWrite.mockImplementation((id) => {
      marker = id;
    });
    const host = EnvironmentId.make("my-server");
    try {
      chooseVoiceDestination(host);
      expect(marker).toBe(appAtomRegistry.get(voiceGrantAtom)?.id);
      expect((await readVoiceGrant())?.destination.environmentId).toBe(host);
      mocks.markerRead.mockReturnValueOnce("");
      expect(await readVoiceGrant()).toBeNull();
      const old = { saved, marker };
      const failedWrite = failedStore === "secure store" ? mocks.write : mocks.markerWrite;
      failedWrite.mockImplementationOnce(() => {
        throw new Error("storage unavailable");
      });
      chooseVoiceDestination(null);
      expect(failedStore === "secure store" ? saved : marker).toBe(
        failedStore === "secure store" ? old.saved : old.marker,
      );
      expect(await readVoiceGrant()).toBeNull();
      chooseVoiceDestination(host);
      failedWrite.mockImplementationOnce(() => {
        throw new Error("storage unavailable");
      });
      expect(() => chooseVoiceDestination(EnvironmentId.make("other-host"))).toThrow();
      expect(appAtomRegistry.get(voiceGrantAtom)).toBeNull();
      expect(await readVoiceGrant()).toBeNull();
    } finally {
      mocks.read.mockReset();
      mocks.write.mockReset();
      mocks.markerRead.mockReset();
      mocks.markerWrite.mockReset();
      appAtomRegistry.reset();
    }
  },
);

it("keeps local as the default and never reuses consent for an offline or reselected host", async () => {
  const unmount = appAtomRegistry.mount(voiceRouteAtom);
  try {
    expect(appAtomRegistry.get(voiceRouteAtom)).toBeNull();
    expect(mocks.probe).not.toHaveBeenCalled();
    chooseVoiceDestination(EnvironmentId.make("offline"));
    expect(appAtomRegistry.get(voiceRouteAtom)).toEqual({ transcriber: null });
    expect(appAtomRegistry.get(floatingRouteReadyAtom)).toBe(true);
    const host = EnvironmentId.make("my-server");
    chooseVoiceDestination(host);
    const first = appAtomRegistry.get(voiceRouteAtom)?.transcriber;
    expect(first).toBeTruthy();
    chooseVoiceDestination(null);
    expect(appAtomRegistry.get(voiceRouteAtom)).toBeNull();
    chooseVoiceDestination(host);
    const current = appAtomRegistry.get(voiceRouteAtom)?.transcriber;
    await expect(first!.prepare({ signal: new AbortController().signal })).rejects.toThrow(
      "Your transcription choice changed.",
    );
    expect(mocks.fetch).not.toHaveBeenCalled();
    mocks.fetch
      .mockResolvedValueOnce(
        Response.json({
          supported: true,
          state: "ready",
          modelId: "fixture",
          model: "Fixture",
          size: 1,
          supportsStreaming: false,
          supportsTranslation: false,
          acceleration: "cpu",
          modelUnloadTimeout: "never",
          gpuDevices: [],
          benchmarkTier: "cpu",
        }),
      )
      .mockResolvedValueOnce(Response.json({ text: "hello" }));
    const options = { signal: new AbortController().signal };
    const recording = await current!.prepare(options);
    await expect(recording.transcribe("file:///voice.m4a", options)).resolves.toBe("hello");
    expect(mocks.fetch.mock.calls.map(([url, init]) => [String(url), init?.redirect])).toEqual([
      ["https://my-server.test/api/voice/status", "error"],
      ["https://my-server.test/api/voice/transcribe", "error"],
    ]);
    chooseVoiceDestination(host, "openai");
    const cloud = appAtomRegistry.get(voiceRouteAtom)!.transcriber!;
    mocks.fetch.mockResolvedValueOnce(Response.json({ openai: false, xai: true }));
    const missingKey = await cloud.prepare(options);
    await expect(missingKey.start?.("file:///voice.m4a", options)).rejects.toMatchObject({
      code: "unavailable",
      message: expect.stringContaining("Add your OpenAI API key"),
    });
    mocks.fetch.mockResolvedValueOnce(Response.json({ openai: true, xai: true }));
    const recorded = await cloud.prepare(options);
    chooseVoiceDestination(host, "xai");
    await expect(recorded.transcribe("file:///voice.m4a", options)).rejects.toThrow(
      "Your transcription choice changed.",
    );
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ openai: true, xai: true }))
      .mockResolvedValueOnce(Response.json({ text: "cloud" }));
    const next = await appAtomRegistry.get(voiceRouteAtom)!.transcriber!.prepare(options);
    await expect(next.transcribe("file:///voice.m4a", options)).resolves.toBe("cloud");
    mocks.fetch.mockResolvedValueOnce(
      Response.json(
        {
          _tag: "CloudSpeechError",
          provider: "xai",
          reason: "rejected-key",
        },
        { status: 422 },
      ),
    );
    await expect(next.transcribe("file:///voice.m4a", options)).rejects.toMatchObject({
      _tag: "VoiceTranscriptionError",
      code: "transcription-failed",
      message: expect.stringContaining("rejected this API key"),
    });
    expect(mocks.fetch.mock.calls.slice(2).map(([url]) => new URL(String(url)).pathname)).toEqual([
      "/api/voice/cloud/keys",
      "/api/voice/cloud/keys",
      "/api/voice/cloud/keys",
      "/api/voice/cloud/xai/transcribe",
      "/api/voice/cloud/xai/transcribe",
    ]);
    // OpenRouter without a model is no destination; with one, the exact id travels with the audio.
    chooseVoiceDestination(host, "openrouter");
    expect(appAtomRegistry.get(voiceRouteAtom)).toBeNull();
    chooseVoiceDestination(host, "openrouter", "acme/transcribe-1");
    mocks.fetch
      .mockResolvedValueOnce(Response.json({ openai: true, xai: true, openrouter: true }))
      .mockResolvedValueOnce(Response.json({ text: "routed" }));
    const routed = await appAtomRegistry.get(voiceRouteAtom)!.transcriber!.prepare(options);
    await expect(routed.transcribe("file:///voice.m4a", options)).resolves.toBe("routed");
    const upload = new URL(String(mocks.fetch.mock.lastCall![0]));
    expect(upload.pathname).toBe("/api/voice/cloud/openrouter/transcribe");
    expect(upload.searchParams.get("model")).toBe("acme/transcribe-1");
    const failWrite = () => {
      throw new Error("Device storage is unavailable");
    };
    mocks.markerWrite.mockImplementationOnce(failWrite);
    mocks.write.mockImplementationOnce(failWrite);
    expect(() => chooseVoiceDestination(null)).toThrow("Device storage is unavailable");
    expect(appAtomRegistry.get(voiceGrantAtom)).toBeNull();
    await expect(current!.prepare(options)).rejects.toThrow("Your transcription choice changed.");
  } finally {
    unmount();
    appAtomRegistry.reset();
  }
});

it("uses the Lite choice for live and recorded dictation only on the device", () => {
  const registry = appAtomRegistry;
  const steps = { nodes: [{ id: "zipformer", type: "zipformer", params: {} }], wires: [] };
  try {
    chooseVoiceDestination(null);
    liteDictation!.save(steps);
    expect(registry.get(drawnStepsAtom)).toEqual(steps);
    expect(registry.get(phoneStepsRouteAtom)).not.toBeNull();
    expect(registry.get(phoneStepsTranscriberAtom)).not.toBeNull();
    chooseVoiceDestination(EnvironmentId.make("remote"));
    expect(registry.get(drawnStepsAtom)).toBeNull();
    chooseVoiceDestination(null);
    expect(registry.get(drawnStepsAtom)).toEqual(steps);
    liteDictation!.save(null);
    expect(registry.get(drawnStepsAtom)).toBeNull();
  } finally {
    registry.reset();
  }
});

it("waits for the saved local steps and cancels a batch page before returning to a thread", async () => {
  const registry = appAtomRegistry;
  const steps = {
    nodes: [{ id: "speaker", type: "voiceprint", params: { verify: true, learn: true } }],
    wires: [
      { from: "mic", out: "sound", to: "speaker", in: "sound" },
      { from: "speaker", out: "text", to: "draft", in: "text" },
    ],
  };
  const cancel = new AbortController();
  const unmount = registry.mount(floatingRouteReadyAtom);
  const release = phoneSteps.claimFloatingHost("ticket");
  try {
    chooseVoiceDestination(null);
    expect(registry.get(floatingRouteReadyAtom)).toBe(false);
    mocks.catalogReady = true;
    registry.refresh(environmentCatalog.catalogValueAtom);
    expect(registry.get(floatingRouteReadyAtom)).toBe(false);
    mocks.steps = steps;
    registry.refresh(environmentServerConfigsAtom);
    expect(registry.get(floatingRouteReadyAtom)).toBe(true);
    const options = { signal: cancel.signal };
    const batch = await registry.get(phoneStepsTranscriberAtom)!.prepare(options);
    expect(release).not.toBeNull();
    const opened = Promise.withResolvers<number>();
    const unsubscribe = phoneSteps.subscribe(() => {
      const { page } = phoneSteps.getSnapshot();
      if (page !== null) opened.resolve(page);
    });
    const result = batch.transcribe("file:///voice.m4a", options);
    const page = await opened.promise;
    unsubscribe();
    const post = vi.fn<(message: ToStepsPage) => void>();
    phoneSteps.receive(page, { op: "here" }, post);
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ op: "open", steps }));
    expect(phoneSteps.getSnapshot()).toMatchObject({ floating: "ticket", native: true });
    const first = post.mock.calls[0]![0];
    if (first.op !== "open") throw new Error("Missing external stream");
    const { key } = first;
    phoneSteps.drafted(key, "floating:ticket", "private");
    phoneSteps.accepted("floating:ticket", "private");
    expect(post).not.toHaveBeenCalledWith({ op: "accepted", key });
    phoneSteps.receive(page, { op: "loading", key, got: 1, total: 2 }, post);
    cancel.abort();
    await expect(result).rejects.toThrow();
    release!();
    const thread = phoneSteps.open({
      steps,
      signal: new AbortController().signal,
      onUpdate: vi.fn(),
      onError: vi.fn(),
    });
    const next = phoneSteps.getSnapshot();
    expect(next).toMatchObject({ floating: null, loading: null });
    expect(next.page).not.toBe(page);
    phoneSteps.receive(page, { op: "here" }, post);
    expect(post.mock.calls.filter(([message]) => message.op === "open")).toHaveLength(1);
    phoneSteps.receive(next.page!, { op: "here" }, post);
    const latest = post.mock.lastCall![0];
    if (latest.op !== "open") throw new Error("Missing thread stream");
    const final = thread.finish();
    phoneSteps.receive(next.page!, { op: "finished", key: latest.key, add: "thread only" }, post);
    await expect(final).resolves.toMatchObject({ text: "thread only" });
    mocks.steps = null;
    registry.refresh(environmentServerConfigsAtom);
    expect(registry.get(floatingRouteReadyAtom)).toBe(true);
    expect(registry.get(phoneStepsTranscriberAtom)).toBeNull();
  } finally {
    cancel.abort();
    release?.();
    unmount();
    registry.reset();
    mocks.steps = undefined;
    mocks.catalogReady = false;
    mocks.probe.mockClear();
  }
});

it("uses the Fold's local recognizer for live and batch text only after loading the saved route", () => {
  const registry = appAtomRegistry;
  mocks.fold = true;
  const unmount = registry.mount(drawnStepsAtom);
  try {
    chooseVoiceDestination(null);
    expect(registry.get(phoneStepsRouteAtom)).toBeNull();
    mocks.catalogReady = true;
    registry.refresh(environmentCatalog.catalogValueAtom);
    expect(registry.get(phoneStepsTranscriberAtom)).toBeNull();
    mocks.steps = null;
    registry.refresh(environmentServerConfigsAtom);
    expect(registry.get(drawnStepsAtom)).toEqual({ nodes: [], wires: [] });
    expect(registry.get(phoneStepsRouteAtom)?.open).toBeTypeOf("function");
    expect(registry.get(phoneStepsTranscriberAtom)).not.toBeNull();
    mocks.steps = {
      nodes: [{ id: "model", type: "whisper", params: { lang: "he" } }],
      wires: [
        { from: "mic", out: "out", to: "model", in: "in" },
        { from: "model", out: "out", to: "draft", in: "in" },
      ],
    };
    registry.refresh(environmentServerConfigsAtom);
    expect(registry.get(drawnStepsAtom)).toEqual(mocks.steps);
    chooseVoiceDestination(EnvironmentId.make("my-server"));
    expect(registry.get(phoneStepsRouteAtom)).toBeNull();
    expect(registry.get(phoneStepsTranscriberAtom)).toBeNull();
  } finally {
    unmount();
    registry.reset();
    mocks.fold = false;
    mocks.steps = undefined;
    mocks.catalogReady = false;
  }
});
