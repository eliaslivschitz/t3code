import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  EnvironmentId,
  ServerSettings,
  type ServerSettingsPatch,
  type StudioCanvas,
} from "@t3tools/contracts";
import type { StudioHost, StudioVoice } from "@t3tools/client-runtime/studio/host";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { canvasKey, type Canvases } from "@t3tools/shared/studioCanvases";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { openDictationWays, type DictationWaysView } from "@t3tools/sound-studio/ways";
import { graphOf, shapeWithOwnEar } from "@t3tools/sound-studio/steps";
import { hasDrawnSteps } from "@t3tools/client-runtime/voice-input/drawn-steps";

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
    { from: "one", out: "gate", to: "gate", in: "gate" },
  ],
});
/** A phone, which never cleans a transcript, with a computer that has these settings. */
function open(saved: Partial<typeof ServerSettings.Encoded>) {
  // The engine of the phone app has none.
  vi.stubGlobal("structuredClone", undefined);
  const save = vi.fn(async () => undefined),
    voice = {
      read: async () => ({
        destination: { kind: "device" },
        live: true,
        corrects: "draft",
        correction: false,
        cleanup: null,
        attach: false,
        steps: { failures: [] },
      }),
      // What the computer tells about its recognition: its phase, its models and its steps.
      run: async () => ({ phase: "ready", models: [], steps: [] }),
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
              permissions: [AuthOrchestrationOperateScope, AuthSettingsWriteScope],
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
        canvases: () => Atom.map(canvases, (all) => AsyncResult.success(all)),
        put: {
          label: "canvases",
          run: (_: unknown, { input }: { input: { canvases: readonly StudioCanvas[] } }) =>
            Effect.sync(() => {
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
      preferredEnvironment: () => environmentId,
      open: () => undefined,
      sound: "none",
      voice,
    } as unknown as StudioHost;
  let view: DictationWaysView = {},
    heard = Promise.withResolvers<void>();
  const menu = openDictationWays(host, (next) => {
      view = next;
      heard.resolve();
    }),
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
    saved: () => view.ways!.filter((w) => w.saved),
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
afterEach(() => void vi.unstubAllGlobals());

it("keeps the chosen recognizer on the phone through a pipeline change", async () => {
  const menu = open({ speechSteps: between("whisper", { lang: "en" }) });
  try {
    await menu.first();
    expect(await menu.choose("made:תמלול מדויק בעברית")).toBe(true);
    await menu.next();
    const steps = menu.settings().speechSteps;
    expect(hasDrawnSteps(steps)).toBe(true);
    const { graph, problems } = shapeWithOwnEar(graphOf(steps!), "zipformer");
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
    const cleaned = shapeWithOwnEar(graphOf(menu.settings().speechSteps!), "zipformer");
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
  expect(menu.now().map((w) => w.title)).toEqual(["בלי Hex"]);

  expect(await menu.choose("made:הרגיל")).toBe(true);
  await menu.next();
  expect(menu.settings().speechSteps).toBeNull();
  expect(menu.now().map((w) => w.title)).toEqual(["הרגיל"]);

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

it("leaves the voices and the choices of the device alone", async () => {
  const menu = open({
    speechSteps: {
      ...only("voiceprint", { who: "me" }),
      voices: { me: { name: "Me", sound: "AAAA" } },
    },
  });
  await menu.first();
  expect(await menu.choose("made:הרגיל")).toBe(true);
  await menu.next();
  expect(menu.now().map((w) => w.title)).toEqual(["הרגיל"]);
  menu.correctOnCanvases();
  expect(await menu.choose(menu.saved()[0]!.id)).toBe(true);
  await menu.next();
  expect(menu.now()).toMatchObject([{ saved: true }]);
  expect(menu.settings().speechSteps?.voices).toEqual({ me: { name: "Me", sound: "AAAA" } });
  expect(menu.save).not.toHaveBeenCalled();
  menu.close();
});

it("does not choose a way that waits for a voice nobody has here", async () => {
  const menu = open({});
  await menu.first();
  expect(await menu.choose("made:רק הקול שלי")).toBe(false);
  expect(menu.trouble()).toContain("אין כאן קול שמור");
  expect(menu.settings().speechSteps).toBeNull();
  menu.close();
});

it("requires the same saved voice before enabling both event checks", async () => {
  const way = "made:אירוע · בידוד ואימות כפול";
  const empty = open({});
  await empty.first();
  expect(await empty.choose(way)).toBe(false);
  expect(empty.settings().speechSteps).toBeNull();
  empty.close();

  const menu = open({
    speechSteps: {
      ...only("voiceprint", { who: "me" }),
      voices: { me: { name: "אני", sound: "AAAA" } },
    },
  });
  await menu.first();
  expect(await menu.choose(way)).toBe(true);
  const steps = menu.settings().speechSteps!;
  expect(steps.nodes.filter((n) => n.type === "voiceprint").map((n) => n.params)).toMatchObject([
    { who: "me", verify: true, model: "spk-base" },
    { who: "me", verify: true, model: "spk-v2" },
  ]);
  expect(steps.wires.filter((w) => w.to === "zipformer")).toEqual([
    { from: "gate-audio", out: "out", to: "zipformer", in: "in" },
  ]);
  menu.close();
});
