import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ServerSettings, type ServerSettingsPatch } from "@t3tools/contracts/settings";
import { StudioCanvasesError, type StudioCanvas } from "@t3tools/contracts/studioCanvases";
import type {
  StudioHost,
  StudioLocalShelf,
  StudioLocalShelfUpdate,
  StudioVoice,
} from "@t3tools/client-runtime/studio/host";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { createLocalCanvases } from "@t3tools/client-runtime/studio/local-canvases";
import { canvasKey, type Canvases } from "@t3tools/shared/studioCanvases";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, expect, it, vi } from "vite-plus/test";

import {
  openDictationWays,
  type DictationWaysView,
  type DeviceDictationWay,
} from "@t3tools/sound-studio/ways";
import { shapeForDevice } from "@t3tools/sound-studio/steps";
import { hasDrawnSteps } from "@t3tools/client-runtime/voice-input/drawn-steps";
import { rehearingOf } from "@t3tools/client-runtime/voice-input/rehearing";

const decodeSettings = Schema.decodeSync(ServerSettings);
const between = (type: string, params = {}) => ({
  nodes: [{ id: "one", type, params }],
  wires: [
    { from: "mic", out: "out", to: "one", in: "in" },
    { from: "one", out: "out", to: "draft", in: "in" },
  ],
});

/** Only what the gate lets through is heard. */
const only = (type: string, params = {}) => ({
  nodes: [
    { id: "gate", type: "gate-audio", params: {} },
    { id: "engine", type: "engine", params: {} },
    { id: "one", type, params },
  ],
  wires: [
    { from: "mic", out: "out", to: "gate", in: "in" },
    { from: "gate", out: "out", to: "engine", in: "in" },
    { from: "engine", out: "out", to: "draft", in: "in" },
    { from: "mic", out: "out", to: "one", in: "in" },
    { from: "one", out: "out", to: "gate", in: "gate" },
  ],
});
const nativeToSorted = Object.getOwnPropertyDescriptor(Array.prototype, "toSorted");
const nativeToReversed = Object.getOwnPropertyDescriptor(Array.prototype, "toReversed");

/** A phone, which never cleans a transcript, with a computer that has these settings. */
function open(
  saved: Partial<typeof ServerSettings.Encoded>,
  options: {
    readonly deviceWay?: DeviceDictationWay;
    readonly readOnlySettings?: boolean;
    readonly localCanvases?: StudioLocalShelf | null;
    readonly omitLocalCanvases?: boolean;
    readonly failCanvasesPut?: boolean;
    readonly stallCanvasesSubscribe?: boolean;
    readonly statusSteps?: readonly string[] | null;
    readonly voiceSteps?: {
      readonly failures: readonly [];
    } | null;
  } = {},
) {
  // The engine of the phone app has none.
  vi.stubGlobal("structuredClone", undefined);
  Object.defineProperty(Array.prototype, "toSorted", {
    value: undefined,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(Array.prototype, "toReversed", {
    value: undefined,
    configurable: true,
    writable: true,
  });
  const localShelves = new Map<string, StudioLocalShelf>();
  if (options.localCanvases) localShelves.set("dictation", options.localCanvases);
  const save = vi.fn(async () => undefined),
    voice = {
      read: async () => ({
        destination: { kind: "device" },
        live: true,
        corrects: "draft",
        correction: false,
        cleanup: null,
        attach: false,
        steps: options.voiceSteps === undefined ? { failures: [] } : options.voiceSteps,
      }),
      // What the computer tells about its recognition: its phase, its models and its steps.
      run: async () =>
        options.statusSteps === null
          ? { phase: "unavailable", models: [] }
          : { phase: "ready", models: [], steps: options.statusSteps ?? [] },
      onChanged: () => () => undefined,
      save,
    } as unknown as StudioVoice;
  const environmentId = EnvironmentId.make("computer"),
    registry = AtomRegistry.make(),
    settings = Atom.keepAlive(Atom.make(decodeSettings({ speechEngine: "hex", ...saved }))),
    canvases = Atom.keepAlive(Atom.make<Canvases>(new Map())),
    host = {
      registry,
      presentations: {
        presentationsAtom: Atom.make(
          new Map([
            [
              environmentId,
              {
                entry: { target: { label: "PC" } },
                connection: { phase: "connected" },
                serverConfig: {
                  environment: {
                    label: "PC",
                    capabilities: { userSettingsSync: true, studioCanvases: true },
                  },
                },
              },
            ],
          ]),
        ),
      },
      projects: { projectsAtom: Atom.make([]) },
      threads: { threadShellsAtom: Atom.make([]) },
      session: {
        preparedConnectionValueAtom: () => Atom.make(Option.some({})),
        sessionStateAtom: () =>
          Atom.make(
            AsyncResult.success({
              authenticated: true,
              permissions: options.readOnlySettings
                ? [AuthOrchestrationOperateScope]
                : [AuthOrchestrationOperateScope, AuthSettingsWriteScope],
            }),
          ),
      },
      server: {
        settingsValueAtom: () => settings,
        providersValueAtom: () => Atom.make([]),
        updateSettings: {
          label: "settings",
          run: (_: unknown, { input }: { input: { patch: ServerSettingsPatch } }) =>
            Effect.sync(() => {
              registry.set(settings, applyServerSettingsPatch(registry.get(settings), input.patch));
              return registry.get(settings);
            }),
        },
      },
      canvases: {
        canvases: () =>
          options.stallCanvasesSubscribe
            ? Atom.make(AsyncResult.initial<Canvases>())
            : Atom.map(canvases, (all) => AsyncResult.success(all)),
        put: {
          label: "canvases",
          run: (_: unknown, { input }: { input: { canvases: readonly StudioCanvas[] } }) =>
            options.failCanvasesPut
              ? Effect.fail(new StudioCanvasesError({ message: "backup offline" }))
              : Effect.sync(() => {
                  registry.set(
                    canvases,
                    new Map([
                      ...registry.get(canvases),
                      ...input.canvases.map((c) => [canvasKey(c), c] as const),
                    ]),
                  );
                  return input;
                }),
        },
      },
      ...(options.omitLocalCanvases
        ? {}
        : {
            localCanvases: {
              read: async (feature: string) => localShelves.get(feature) ?? null,
              update: async (patch: StudioLocalShelfUpdate) => {
                const current = localShelves.get(patch.feature) ?? { canvases: [], dropped: [] };
                const undrop = new Set(patch.undrop ?? []);
                const dropped = [
                  ...new Set([
                    ...current.dropped.filter((id) => !undrop.has(id)),
                    ...(patch.drop ?? []),
                  ]),
                ];
                const gone = new Set(dropped);
                const removed = new Set([...(patch.remove ?? []), ...dropped]);
                const next = new Map<string, (typeof current.canvases)[number]>();
                for (const item of [...current.canvases, ...(patch.put ?? [])]) {
                  const id = (item as { id?: unknown }).id;
                  if (typeof id === "string" && !gone.has(id) && !removed.has(id)) {
                    next.set(id, item);
                  }
                }
                const savedShelf: StudioLocalShelf = { canvases: [...next.values()], dropped };
                localShelves.set(patch.feature, savedShelf);
                return savedShelf;
              },
            },
          }),
      preferredEnvironment: () => environmentId,
      open: () => undefined,
      sound: "none",
      voice,
    } as unknown as StudioHost;
  let view: DictationWaysView = {},
    heard = Promise.withResolvers<void>();
  const menu = openDictationWays(
      host,
      (next) => {
        view = next;
        heard.resolve();
      },
      options.deviceWay,
    ),
    next = async () => {
      heard = Promise.withResolvers<void>();
      await heard.promise;
      return view.ways!;
    },
    now = () => view.ways!.filter((w) => w.current);
  return {
    choose: menu.choose,
    save,
    settings: () => registry.get(settings),
    first: () => heard.promise,
    next,
    now,
    ways: () => view.ways!,
    saved: () => view.ways!.filter((w) => w.saved),
    localShelf: (feature = "dictation") => localShelves.get(feature) ?? null,
    trouble: () => view.trouble,
    /** What a device keeps on its canvases that corrects the draft, and here nobody agreed to it. */
    correctOnCanvases: () =>
      registry.set(
        canvases,
        new Map(
          [...registry.get(canvases)].map(([key, canvas]) => {
            const text = JSON.stringify(canvas);
            expect(text).toContain('"on":false');
            return [key, JSON.parse(text.replace('"on":false', '"on":true'))];
          }),
        ),
      ),
    close: () => {
      menu.close();
      registry.dispose();
    },
  };
}
afterEach(() => {
  vi.unstubAllGlobals();
  if (nativeToSorted) Object.defineProperty(Array.prototype, "toSorted", nativeToSorted);
  if (nativeToReversed) Object.defineProperty(Array.prototype, "toReversed", nativeToReversed);
});

it("lets Lite choose Zipformer on the device without writing the shared settings", async () => {
  let local: ReturnType<DeviceDictationWay["read"]>;
  const deviceWay: DeviceDictationWay = {
    read: () => local,
    save: (steps) => {
      local = steps;
    },
  };
  const shared = { speechSteps: between("whisper") };
  const options = { readOnlySettings: true, deviceWay };
  const menu = open(shared, options);
  try {
    await menu.first();
    expect(await menu.choose("made:בלי Hex")).toBe(true);
    await menu.next();
    expect(menu.trouble()).toBeUndefined();
    expect(menu.now().map((way) => way.title)).toEqual(["עברית חיה · Zipformer"]);
    expect(local?.nodes.some((node) => node.type === "zipformer")).toBe(true);
    expect(menu.settings().speechSteps).toEqual(shared.speechSteps);
  } finally {
    menu.close();
  }
  const reopened = open(shared, options);
  try {
    await reopened.first();
    expect(reopened.now().map((way) => way.title)).toEqual(["עברית חיה · Zipformer"]);
    expect(await reopened.choose("made:עברית עם ניקוי רעשים")).toBe(true);
    await reopened.next();
    expect(local?.nodes.map((node) => node.type)).toEqual(["dpdfnet", "zipformer"]);
    expect(reopened.ways().some((way) => way.id === "shared")).toBe(true);
    expect(await reopened.choose("shared")).toBe(true);
    await reopened.next();
    expect(local).toBeUndefined();
    expect(reopened.ways().some((way) => way.id === "shared")).toBe(false);
    expect(reopened.settings().speechSteps).toEqual(shared.speechSteps);
  } finally {
    reopened.close();
  }
});

it("keeps the chosen recognizer on the phone through a pipeline change", async () => {
  const menu = open({ speechSteps: between("whisper", { lang: "en" }) });
  try {
    await menu.first();
    expect(await menu.choose("made:תמלול מדויק בעברית")).toBe(true);
    await menu.next();
    const steps = menu.settings().speechSteps;
    expect(hasDrawnSteps(steps)).toBe(true);
    const { graph, problems } = shapeForDevice(steps!);
    expect(problems).toEqual([]);
    expect(graph.nodes.find((n) => n.id === "whisper")).toMatchObject({
      type: "whisper",
      params: { lang: "he" },
    });
    expect(graph.wires.map((w) => [w.from, w.to])).toEqual([
      ["mic", "whisper"],
      ["whisper", "draft"],
    ]);
    expect(menu.settings().speechEngine).toBe("hex");

    expect(await menu.choose("made:עברית עם ניקוי רעשים")).toBe(true);
    await menu.next();
    const cleaned = shapeForDevice(menu.settings().speechSteps!);
    expect(cleaned.problems).toEqual([]);
    expect(cleaned.graph.wires.map((w) => [w.from, w.to])).toEqual([
      ["mic", "dpdfnet"],
      ["dpdfnet", "zipformer"],
      ["zipformer", "draft"],
    ]);
  } finally {
    menu.close();
  }
});

it("keeps the way that nobody saved when another one is chosen", async () => {
  const menu = open({
    speechSteps: between("zipformer", { pause: 1.7 }),
    speechProjectCustomWords: [{ term: "Legion", aliases: [] }],
  });
  await menu.first();
  // It is that ready-made one, but with another pause.
  expect(menu.now().map((w) => w.title)).toEqual(["עברית חיה · Zipformer"]);

  expect(await menu.choose("made:תמלול מדויק בעברית")).toBe(true);
  await menu.next();
  expect(menu.settings().speechSteps?.nodes.map((node) => node.type)).toEqual(["whisper"]);
  expect(menu.now().map((w) => w.title)).toEqual(["אחרי הפסקה בדיבור · Whisper Turbo"]);

  const [was] = menu.saved();
  expect(await menu.choose(was!.id)).toBe(true);
  await menu.next();
  expect(menu.settings().speechSteps?.nodes).toMatchObject([
    { type: "zipformer", params: { pause: 1.7 } },
  ]);
  expect(menu.now()).toMatchObject([{ id: was!.id }]);
  expect(menu.settings().speechProjectCustomWords).toHaveLength(1);
  menu.close();
});

it("offers only explicit Studio recognizers on a phone and keeps the active choice", async () => {
  const menu = open({});
  try {
    await menu.first();
    const names = menu.ways().map((w) => w.title);
    expect(names.slice(0, 6)).toEqual([
      "עברית חיה · Zipformer",
      "עברית חיה ותיקון ברקע מ־Hex",
      "רק אני · בלי ניקוי",
      "רק אני · ניקוי לפני הזיהוי",
      "רק אני · ניקוי אחרי הזיהוי",
      "רוח · עברית חיה",
    ]);
    expect(menu.ways().some((w) => w.id === "made:הרגיל")).toBe(false);
    expect(names).toContain("אחרי הפסקה בדיבור · Whisper Turbo");
    expect(menu.now().map((w) => w.title)).toEqual(["עברית חיה · Zipformer"]);
    expect(await menu.choose("made:עברית עם ניקוי רעשים")).toBe(true);
    await menu.next();
    expect(menu.now().map((w) => w.title)).toEqual(["עברית חיה עם ניקוי רעשים"]);
  } finally {
    menu.close();
  }
});

it("sends sound to be heard again only in the way that says so", async () => {
  const menu = open({});
  try {
    await menu.first();
    expect(await menu.choose("made:עברית חיה ותיקון ברקע מ־Hex")).toBe(true);
    await menu.next();
    const steps = menu.settings().speechSteps!;
    expect(shapeForDevice(steps).problems).toEqual([]);
    expect(rehearingOf(steps)).toEqual({ around: 0.5, wait: 2, steps: null });
    expect(menu.now().map((w) => w.title)).toEqual(["עברית חיה ותיקון ברקע מ־Hex"]);

    expect(await menu.choose("made:בלי Hex")).toBe(true);
    await menu.next();
    expect(rehearingOf(menu.settings().speechSteps)).toBeUndefined();
    expect(menu.now().map((w) => w.title)).toEqual(["עברית חיה · Zipformer"]);
  } finally {
    menu.close();
  }
});

it.each([
  ["רק אני · בלי ניקוי", "mic", "mic", "gate-audio"],
  ["רק אני · ניקוי לפני הזיהוי", "gtcrn", "gtcrn", "gate-audio"],
  ["רק אני · ניקוי אחרי הזיהוי", "mic", "mic", "gtcrn"],
] as const)(
  "routes %s through the owner's gate and emits live text",
  async (title, detector, signal, recognizer) => {
    const menu = open({ speechSteps: between("whisper") });
    try {
      await menu.first();
      expect(await menu.choose("made:" + title)).toBe(false);
      const voice = async () => ({ id: "mine", name: "אני", x: new Float32Array(32000) });
      expect(await menu.choose("made:" + title, voice), menu.trouble()).toBe(true);
      await menu.next();
      const steps = menu.settings().speechSteps!;
      expect(shapeForDevice(steps).problems).toEqual([]);
      expect(steps.nodes.find((n) => n.type === "voiceprint")?.params).toMatchObject({
        who: "mine",
        learn: true,
        verify: true,
        threshold: 0.45,
      });
      expect(steps.nodes.some((n) => n.type === "draft" && n.params.enter === "once")).toBe(false);
      const from = (id: string, port = "in") =>
        steps.wires.filter((w) => w.to === id && w.in === port).map((w) => w.from);
      expect(from("voiceprint")).toEqual([detector]);
      expect(from("gate-audio", "gate")).toEqual(["voiceprint"]);
      expect(from("gate-audio")).toEqual([signal]);
      expect(from("zipformer")).toEqual([recognizer]);
      expect(from("draft")).toEqual(["zipformer"]);
      expect(from("gtcrn")).toEqual(
        detector === "gtcrn" ? ["mic"] : recognizer === "gtcrn" ? ["gate-audio"] : [],
      );
      expect(menu.now().map((w) => w.title)).toEqual([title]);
    } finally {
      menu.close();
    }
  },
);

it("does not offer computer engines when the device cannot run a local pipeline", async () => {
  const menu = open({}, { voiceSteps: null });
  try {
    await menu.first();
    expect(menu.trouble()).toContain("לחבר מחשב");
    expect(menu.ways()).toBeUndefined();
    expect(menu.save).not.toHaveBeenCalled();
  } finally {
    menu.close();
  }
});

it("refuses a missing recognizer or a disconnected voice filter without running raw audio", () => {
  const route = between("zipformer");
  expect(shapeForDevice({ nodes: [], wires: [] }).graph.wires).toEqual([]);
  const voices = { me: { name: "Me", sound: btoa("a".repeat(8_000)) } };
  for (const id of ["disconnected", "draft"]) {
    const nodes = [...route.nodes, { id, type: "voiceprint", params: { who: "me" } }];
    const result = shapeForDevice({ ...route, nodes, voices });
    expect(result.graph.wires).toEqual([]);
    expect(result.problems.some((problem) => problem.id === id)).toBe(true);
  }
});

const voiceShelf = (approved: boolean, who = "me") => {
  return {
    canvases: [
      {
        name: "ניסיון אישי",
        id: "mine1234",
        ...(approved ? { dictationApproved: true } : {}),
        graph: {
          nodes: [
            { id: "mic", type: "mic", params: {} },
            { id: "gate", type: "gate-audio", params: {} },
            { id: "zipformer", type: "zipformer", params: {} },
            {
              id: "one",
              type: "voiceprint",
              params: { who, verify: true, model: "spk-base" },
            },
            { id: "draft", type: "draft", params: {} },
          ].map((node, index) => ({ ...node, x: 0, y: 100 * index })),
          wires: [
            { from: "mic", out: "out", to: "one", in: "in" },
            { from: "mic", out: "out", to: "gate", in: "in" },
            { from: "one", out: "out", to: "gate", in: "gate" },
            { from: "gate", out: "out", to: "zipformer", in: "in" },
            { from: "zipformer", out: "out", to: "draft", in: "in" },
          ],
        },
      },
    ],
    dropped: [],
  };
};

it("leaves the voices and the choices of the device alone", async () => {
  const menu = open({
    speechSteps: {
      ...between("zipformer", { pause: 1.7 }),
      voices: { me: { name: "Me", sound: "AAAA" } },
    },
  });
  await menu.first();
  expect(await menu.choose("made:תמלול מדויק בעברית")).toBe(true);
  await menu.next();
  expect(menu.now().map((w) => w.title)).toEqual(["אחרי הפסקה בדיבור · Whisper Turbo"]);
  menu.correctOnCanvases();
  expect(await menu.choose(menu.saved()[0]!.id)).toBe(true);
  await menu.next();
  expect(menu.now()).toMatchObject([{ saved: true }]);
  expect(menu.settings().speechSteps?.voices).toEqual({ me: { name: "Me", sound: "AAAA" } });
  expect(menu.save).not.toHaveBeenCalled();
  menu.close();
});

it("does not choose a way that waits for a voice nobody has here", async () => {
  const menu = open({}, { localCanvases: voiceShelf(true) });
  await menu.first();
  expect(await menu.choose("saved:mine1234")).toBe(false);
  expect(menu.trouble()).toContain("קול שמור");
  expect(menu.settings().speechSteps).toBeNull();
  menu.close();
});

it("keeps an approved voice path available after reopening the local shelf", async () => {
  const data = new Map<string, string>();
  const storage = {
    getItemSync: (key: string) => data.get(key) ?? null,
    setItemSync: (key: string, value: string) => {
      data.set(key, value);
    },
  };
  await createLocalCanvases(storage).update({
    feature: "dictation",
    put: voiceShelf(true).canvases,
  });
  const localCanvases = await createLocalCanvases(storage).read("dictation");
  const menu = open({}, { localCanvases });
  try {
    await menu.first();
    expect(menu.saved().map((w) => w.id)).toEqual(["saved:mine1234"]);
  } finally {
    menu.close();
  }
});

it.each(["me", ""])(
  "loads the phone's existing personal recording when choosing voice verification (%s)",
  async (who) => {
    const way = "saved:mine1234";
    const empty = open({}, { localCanvases: voiceShelf(false) });
    await empty.first();
    expect(empty.saved()).toEqual([]);
    expect(await empty.choose(way)).toBe(false);
    expect(empty.settings().speechSteps).toBeNull();
    empty.close();

    const menu = open({}, { localCanvases: voiceShelf(true, who) });
    await menu.first();
    const readVoice = vi.fn(async () => ({ id: "me", name: "אני", x: new Float32Array(16000) }));
    const chosen = await menu.choose(way, readVoice);
    expect(chosen, menu.trouble()).toBe(true);
    expect(readVoice).toHaveBeenCalledOnce();
    const steps = menu.settings().speechSteps!;
    expect(steps.voices?.me?.sound.length).toBeGreaterThan(0);
    expect(steps.nodes.filter((n) => n.type === "voiceprint").map((n) => n.params)).toMatchObject([
      { who: "me", verify: true, model: "spk-base" },
    ]);
    expect(steps.wires.filter((w) => w.to === "zipformer")).toEqual([
      { from: "gate", out: "out", to: "zipformer", in: "in" },
    ]);
    menu.close();
  },
);

it("lists local canvases and saves locally even when computer canvas backup never responds", async () => {
  const localCanvas = {
    id: "local1234",
    name: "שמור מקומית",
    graph: {
      nodes: [
        { id: "mic", type: "mic", x: 0, y: 0, params: {} },
        { id: "draft", type: "draft", x: 0, y: 200, params: {} },
        { id: "one", type: "zipformer", x: 0, y: 100, params: { pause: 1.2 } },
      ],
      wires: [
        { from: "mic", out: "out", to: "one", in: "in" },
        { from: "one", out: "out", to: "draft", in: "in" },
      ],
    },
  };
  const menu = open(
    { speechSteps: between("zipformer", { pause: 1.9 }), hexLanguage: "en" },
    {
      localCanvases: {
        canvases: [
          localCanvas,
          {
            id: "renamed",
            name: "עותק",
            graph: {
              nodes: [
                ...localCanvas.graph.nodes,
                { id: "other", type: "other-voices", x: 20, y: 200, params: {} },
              ],
              wires: [
                ...localCanvas.graph.wires,
                { from: "one", out: "out", to: "other", in: "in" },
              ],
            },
          },
        ],
        dropped: [],
      },
      stallCanvasesSubscribe: true,
      failCanvasesPut: true,
      statusSteps: null,
    },
  );
  try {
    await menu.first();
    expect(menu.trouble()).toBeUndefined();
    expect(menu.saved().map((w) => w.title)).toEqual(["שמור מקומית"]);

    expect(await menu.choose("made:תמלול מדויק בעברית")).toBe(true);
    await menu.next();
    expect(menu.trouble()).toBeUndefined();
    expect(menu.settings().hexLanguage).toBe("en");
    expect(menu.localShelf()?.canvases).toHaveLength(3);
  } finally {
    menu.close();
  }
});

it("preserves saved voices when switching before remote canvases arrive", async () => {
  const menu = open(
    {
      speechSteps: {
        ...only("voiceprint", { who: "me" }),
        voices: { me: { name: "Me", sound: "AAAA" } },
      },
    },
    { stallCanvasesSubscribe: true },
  );
  try {
    await menu.first();
    expect(await menu.choose("made:תמלול מדויק בעברית")).toBe(true);
    await menu.next();
    expect(menu.settings().speechSteps?.voices).toEqual({ me: { name: "Me", sound: "AAAA" } });
  } finally {
    menu.close();
  }
});

it("refuses to replace an unsaved pipeline when storage is not durable and backup fails", async () => {
  const menu = open(
    { speechSteps: between("zipformer", { pause: 1.9 }) },
    { omitLocalCanvases: true, failCanvasesPut: true },
  );
  try {
    await menu.first();
    expect(await menu.choose("made:תמלול מדויק בעברית")).toBe(false);
    expect(menu.trouble()).toContain("לא שמור");
    expect(menu.settings().speechSteps?.nodes).toMatchObject([
      { type: "zipformer", params: { pause: 1.9 } },
    ]);
  } finally {
    menu.close();
  }
});

it("keeps experimental pipelines and their renamed copies out of the microphone menu", async () => {
  const menu = open({
    speechSteps: {
      ...only("voiceprint", { who: "me" }),
      voices: { me: { name: "אני", sound: "AAAA" } },
    },
  });
  try {
    await menu.first();
    const original = menu.settings().speechSteps!;

    const hidden = [
      "made:רק הקול שלי · עברית חיה עם ניקוי רעש",
      "made:רק הקול שלי",
      "made:אירוע · סינון מהיר",
      "made:אירוע · בידוד ואימות כפול",
      "made:ניסוי · פיצול קולות ואז תמלול (אני + אחרים)",
      "made:ניסוי · תמלול הכול ואז פיצול (אני + אחרים)",
    ];
    for (const id of hidden) {
      expect(menu.ways().some((way) => way.id === id)).toBe(false);
      expect(await menu.choose(id)).toBe(false);
      expect(menu.settings().speechSteps).toEqual(original);
    }
  } finally {
    menu.close();
  }
});

it("offers continuous matching as an opt-in wind preset, without changing strict verification", async () => {
  const menu = open({ speechSteps: between("zipformer") });
  const title = "רוח · זיהוי קול ברצף";
  try {
    await menu.first();
    expect(menu.ways().map((w) => w.title)).toContain(title);
    expect(await menu.choose("made:" + title)).toBe(false);
    const voice = async () => ({ id: "mine", name: "אני", x: new Float32Array(32000) });
    expect(await menu.choose("made:" + title, voice), menu.trouble()).toBe(true);
    await menu.next();
    const steps = menu.settings().speechSteps!;
    expect(shapeForDevice(steps).problems).toEqual([]);
    expect(steps.nodes.find((n) => n.type === "voiceprint")?.params).toMatchObject({
      continuous: true,
      verify: false,
      learn: false,
      who: "mine",
      span: 3.5,
      threshold: 0.35,
    });
    expect(steps.wires.map((w) => [w.from, w.to])).toEqual(
      expect.arrayContaining([
        ["mic", "highpass"],
        ["highpass", "gate-audio"],
        ["mic", "voiceprint"],
        ["voiceprint", "gate-audio"],
        ["gate-audio", "zipformer"],
      ]),
    );
    expect(menu.now().map((w) => w.title)).toEqual([title]);
    expect(await menu.choose("made:רק אני · בלי ניקוי", voice)).toBe(true);
    await menu.next();
    expect(
      menu.settings().speechSteps!.nodes.find((n) => n.type === "voiceprint")?.params,
    ).toMatchObject({ verify: true, continuous: false, threshold: 0.45 });
    // Routes saved before continuous matching had no switch in their parameters.
    const strict = menu.settings().speechSteps!;
    const legacy = open({
      speechSteps: {
        ...strict,
        nodes: strict.nodes.map((node) => {
          if (node.type !== "voiceprint") return node;
          const params = { ...node.params };
          delete params.continuous;
          return { ...node, params };
        }),
      },
    });
    try {
      await legacy.first();
      expect(legacy.now().map((w) => w.title)).toEqual(["רק אני · בלי ניקוי"]);
      expect(await legacy.choose("made:רוח · עברית חיה")).toBe(true);
      await legacy.next();
      expect(legacy.saved()).toEqual([]);
    } finally {
      legacy.close();
    }
  } finally {
    menu.close();
  }
});

it("knows a wind route from before its cleaner could wait for noise, and goes back to it", async () => {
  const cleaner = (menu: ReturnType<typeof open>) =>
    menu.settings().speechSteps!.nodes.find((n) => n.type === "gtcrn")!;
  const menu = open({ speechSteps: between("zipformer") });
  try {
    await menu.first();
    expect(await menu.choose("made:עברית חיה · ניקוי רק כשיש רעש")).toBe(true);
    await menu.next();
    expect(menu.now().map((w) => w.title)).toEqual(["עברית חיה · ניקוי רק כשיש רעש"]);
    expect(cleaner(menu).params).toMatchObject({ when: "noisy", strength: 0.5 });
    expect(await menu.choose("made:רוח · עברית חיה")).toBe(true);
    await menu.next();
    expect(cleaner(menu).params).toMatchObject({ when: "always", strength: 1, adaptive: false });
    const steps = menu.settings().speechSteps!;
    const older = open({
      speechSteps: {
        ...steps,
        nodes: steps.nodes.map((n) =>
          n.type === "gtcrn" ? { ...n, params: { strength: 1, adaptive: false } } : n,
        ),
      },
    });
    try {
      await older.first();
      expect(older.now().map((w) => w.title)).toEqual(["רוח · עברית חיה"]);
    } finally {
      older.close();
    }
  } finally {
    menu.close();
  }
});
