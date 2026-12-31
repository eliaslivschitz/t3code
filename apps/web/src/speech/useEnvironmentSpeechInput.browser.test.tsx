import { useLayoutEffect, useRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import type { Editor } from "@tiptap/core";
import { Selection } from "@tiptap/pm/state";
import { create, useStore } from "zustand";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import type { HexLiveUpdate, openHexLiveStream } from "@t3tools/client-runtime/voice-input";
import { EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS, DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type {
  EnvironmentSpeechModel,
  SpeechCustomWords,
  SpeechPostProcessingOptions,
  SpeechTranscriptionOptions,
} from "@t3tools/contracts/speech";

import { act, render, stubGlobal } from "../../test/render";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "../components/ComposerPromptEditorTiptap";
import { GlobalVoiceInputIndicator } from "../components/chat/GlobalVoiceInputIndicator";
import { VoiceInputSetup } from "../components/chat/VoiceInputSetup";
import type { createBrowserVoiceInputPlatform } from "./browserVoiceInput";
import type { HexLiveEditorBridge } from "./hexLiveSession";
import { useEnvironmentSpeechInput } from "./useEnvironmentSpeechInput";
import { backgroundVoiceInput, hasActiveVoiceInput } from "./voiceInputSession";
import { chooseAudioDestination, chooseTranscriptCleanup, bindAudioGrant } from "./voiceConsent";
import { writeBrowserClientSettings } from "../clientPersistenceStorage";

const mocks = vi.hoisted(() => ({
  voice: undefined as unknown as ReturnType<typeof useEnvironmentSpeechInput>,
  settings: {} as Record<string, unknown>,
  connected: new Set<string>(),
  voiceCapable: new Set<string>(),
  cloudVoiceCapable: new Set<string>(),
  canDictate: new Set<string>(),
  prepared: new Map<string, unknown>(),
  primaryEnvironmentId: "primary-env",
  statusRequests: [] as string[],
  statusUnavailable: false,
  statusTier: "accelerated" as "cpu" | "accelerated",
  modelState: "ready" as "ready" | "missing-model",
  statusModelId: "test-model",
  models: [] as EnvironmentSpeechModel[],
  catalogOffline: false,
  download: vi.fn<(modelId: string) => Promise<boolean | void>>(),
  selected: [] as string[],
  selectionFails: false,
  platforms: [] as string[],
  microphoneRequests: [] as string[],
  transcribeCalls: [] as string[],
  cleanupCalls: [] as string[],
  cleanupDraft: vi.fn(),
  cleanupOptions: [] as SpeechPostProcessingOptions[],
  recordingOptions: [] as SpeechTranscriptionOptions[],
  projectWords: {} as Record<string, SpeechCustomWords>,
  transcripts: [] as Array<string | Error>,
  committed: vi.fn(),
  draft: "",
  storedDraft: "" as string | null,
  renders: 0,
  onLevel: undefined as ((level: number) => void) | undefined,
  hexUpdate: undefined as ((update: HexLiveUpdate) => void) | undefined,
  hexFail: undefined as ((error: Error) => void) | undefined,
  hexStreams: 0,
  hexQuiet: undefined as (() => void) | undefined,
  hexEnd: undefined as Error | undefined,
  hexLast: "the end",
}));

vi.mock("../components/sidebar/mainAppLocation", () => ({
  useCloseAppModal: () => () => Promise.resolve(),
}));
vi.mock("./requestMicrophone", () => ({
  requestMicrophone: async () => new AudioContext().createMediaStreamDestination().stream,
}));
vi.mock("./browserMicrophones", () => ({ chooseRecordingMicrophone: async () => "default" }));
vi.mock("./quickDictation", () => ({ useQuickDictation: () => ({ delivery: null, sent: null }) }));
vi.mock("../components/chat/QuickDictationPill", () => ({ QuickDictationPill: () => null }));
vi.mock("../state/session", () => ({
  environmentSession: { initialConfigValueAtom: () => Atom.make(Option.none()) },
  readPreparedConnection: (environmentId: string) => mocks.prepared.get(environmentId) ?? null,
  useEnvironmentScope: (id: string) => mocks.canDictate.has(id),
  usePreparedConnection: (environmentId: string | null) => {
    if (!environmentId || !mocks.connected.has(environmentId)) return Option.none();
    let prepared = mocks.prepared.get(environmentId);
    if (!prepared) {
      prepared = { environmentId, label: environmentId };
      mocks.prepared.set(environmentId, prepared);
    }
    return Option.some(prepared);
  },
}));
vi.mock("../state/clientHostEnvironment", () => ({ useIsClientHostEnvironment: () => false }));
vi.mock("../state/environments", () => ({
  usePrimaryEnvironmentId: () => mocks.primaryEnvironmentId,
}));
vi.mock("../state/presentation", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentPresentations: {
      presentationAtom: (environmentId: string) =>
        Atom.make(
          mocks.connected.has(environmentId)
            ? {
                entry: { target: { label: environmentId } },
                serverConfig: {
                  environment: {
                    capabilities: {
                      voiceTranscription: mocks.voiceCapable.has(environmentId),
                      cloudVoiceTranscription: mocks.cloudVoiceCapable.has(environmentId),
                      hexVoice: mocks.settings.speechEngine === "hex",
                    },
                  },
                },
              }
            : null,
        ),
    },
  };
});
vi.mock("../hooks/useSettings", () => ({
  updateClientSettings: vi.fn(),
  getClientSettings: () => ({ ...DEFAULT_CLIENT_SETTINGS, ...mocks.settings }),
  isClientSettingsHydrated: () => true,
  useClientSettingsHydrated: () => true,
  useClientSettings: (selector?: (settings: Record<string, unknown>) => unknown) => {
    const settings = { ...DEFAULT_CLIENT_SETTINGS, ...mocks.settings };
    return selector ? selector(settings) : settings;
  },
  readEnvironmentSettings: (environmentId: string) => ({
    ...DEFAULT_CLIENT_SETTINGS,
    ...mocks.settings,
    ...DEFAULT_SERVER_SETTINGS,
    projectSettingsOverrides: Object.fromEntries(
      Object.entries(environmentId === THREAD_ENV ? mocks.projectWords : {}).map(
        ([projectId, words]) => [projectId, { speechProjectCustomWords: words }],
      ),
    ),
  }),
  useEnvironmentSettings: (
    environmentId: string,
    selector: (settings: Record<string, unknown>) => unknown,
  ) =>
    selector({
      ...DEFAULT_SERVER_SETTINGS,
      ...mocks.settings,
      projectSettingsOverrides: Object.fromEntries(
        Object.entries(environmentId === THREAD_ENV ? mocks.projectWords : {}).map(
          ([projectId, words]) => [projectId, { speechProjectCustomWords: words }],
        ),
      ),
    }),
}));
vi.mock("./runEnvironmentSpeech", () => ({ runEnvironmentSpeech: Effect.runPromise }));
vi.mock("../components/ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("@t3tools/client-runtime/voice-input", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/voice-input")>()),
  getEnvironmentSpeechStreamUrl: () => Effect.succeed("ws://hex.test"),
  openHexLiveStream: (input: Parameters<typeof openHexLiveStream>[0]) => {
    mocks.hexUpdate = input.onUpdate;
    mocks.hexFail = input.onError;
    mocks.hexQuiet = input.onQuietLimit;
    mocks.hexStreams += 1;
    input.onReady?.("hex");
    return {
      feedPcm16le() {},
      bufferedBytes: () => 0,
      cancel() {},
      finish: async () => {
        if (mocks.hexEnd) throw mocks.hexEnd;
        return { sessionId: "hex", seq: 9, add: mocks.hexLast, text: "" };
      },
    };
  },
  getEnvironmentSpeechStatus: (prepared: PreparedConnection) =>
    Effect.sync(() => {
      mocks.statusRequests.push(prepared.environmentId);
      if (mocks.statusUnavailable) throw new Error("Temporarily offline");
      return {
        supported: true,
        state: mocks.modelState,
        modelId: mocks.statusModelId,
        model: "Test",
        size: 1,
        supportsStreaming: false,
        supportsTranslation: false,
        acceleration: "auto",
        benchmarkTier: mocks.statusTier,
        modelUnloadTimeout: "min_15",
        gpuDevices: [],
      };
    }),
  downloadEnvironmentSpeechModel: (_prepared: PreparedConnection, modelId: string) =>
    Effect.promise(async () => {
      const cancelled = await mocks.download(modelId);
      return { models: mocks.models, cancelled: cancelled ?? false };
    }),
  selectEnvironmentSpeechModel: (_prepared: PreparedConnection, modelId: string) =>
    Effect.sync(() => {
      mocks.selected.push(modelId);
      if (mocks.selectionFails) throw new Error("selection failed");
      mocks.statusModelId = modelId;
      return { models: mocks.models };
    }),
  getEnvironmentSpeechModels: vi.fn((_prepared: PreparedConnection, includeBenchmarks = false) =>
    Effect.sync(() => {
      if (mocks.catalogOffline) throw new Error("Catalog offline");
      return {
        models: mocks.models.map(({ benchmark, ...model }) =>
          includeBenchmarks ? { ...model, ...(benchmark ? { benchmark } : {}) } : model,
        ),
      };
    }),
  ),
  postProcessEnvironmentTranscript: (
    prepared: PreparedConnection,
    transcript: string,
    draft: unknown,
    options: SpeechPostProcessingOptions,
  ) =>
    Effect.sync(() => {
      mocks.cleanupCalls.push(prepared.environmentId);
      mocks.cleanupDraft(draft);
      mocks.cleanupOptions.push(options);
      return { text: `Cleaned ${transcript}` };
    }),
}));
vi.mock("./browserVoiceInput", () => ({
  createBrowserVoiceInputPlatform: (input: Parameters<typeof createBrowserVoiceInputPlatform>[0]) =>
    mockPlatform(input.prepared.environmentId, input),
}));

function mockPlatform(
  environmentId: string,
  input: Omit<Parameters<typeof createBrowserVoiceInputPlatform>[0], "prepared">,
) {
  mocks.platforms.push(environmentId);
  mocks.onLevel = input.onLevel;
  return {
    recorder: {
      uri: `blob:${environmentId}`,
      prepareToRecordAsync: async () => {
        mocks.microphoneRequests.push(environmentId);
      },
      record() {},
      stop: async () => {},
    },
    transcriber: {
      prepare: async () => {
        mocks.recordingOptions.push(input.getTranscriptionOptions());
        return {
          locale: "en",
          transcribe: async () => {
            mocks.transcribeCalls.push(environmentId);
            const next = mocks.transcripts.shift() ?? "dictated";
            if (next instanceof Error) throw next;
            return next;
          },
        };
      },
    },
    cancelRecording() {},
    deleteRecording() {},
  };
}

const THREAD_ENV = "thread-env";

function setup(options: { readonly destination?: string | null } = {}) {
  mocks.settings = {};
  mocks.hexStreams = 0;
  mocks.hexEnd = undefined;
  mocks.hexLast = "the end";
  setDestination(options.destination ?? null);
  if (!options.destination) localStorage.removeItem("t3code:voice-audio-grant:v1");
  chooseTranscriptCleanup(false);
  mocks.primaryEnvironmentId = "primary-env";
  mocks.connected = new Set(["primary-env", THREAD_ENV, "env-a", "env-b"]);
  mocks.voiceCapable = new Set(["primary-env", THREAD_ENV, "env-a", "env-b"]);
  mocks.cloudVoiceCapable.clear();
  mocks.canDictate = new Set(mocks.voiceCapable);
  mocks.prepared.clear();
  mocks.statusRequests = [];
  mocks.statusUnavailable = false;
  mocks.modelState = "ready";
  mocks.statusTier = "accelerated";
  mocks.statusModelId = "test-model";
  mocks.models = [];
  mocks.catalogOffline = false;
  mocks.download.mockReset();
  mocks.selected = [];
  mocks.selectionFails = false;
  mocks.platforms = [];
  mocks.microphoneRequests = [];
  mocks.transcribeCalls = [];
  mocks.cleanupCalls = [];
  mocks.cleanupDraft.mockClear();
  mocks.cleanupOptions = [];
  mocks.recordingOptions = [];
  mocks.projectWords = {};
  mocks.transcripts = [];
  mocks.committed.mockClear();
  mocks.draft = "";
  mocks.storedDraft = "";
}

function setDestination(environmentId: string | null) {
  chooseAudioDestination(
    environmentId ? { kind: "environment", environmentId: environmentId as EnvironmentId } : null,
  );
}

function Probe(props: {
  readonly projectId?: string;
  readonly projectName?: string;
  readonly cleanup?: boolean;
  readonly showWizard?: boolean;
  readonly ownerKey?: string;
  readonly persistent?: boolean;
  readonly acceptsAudio?: boolean;
  readonly live?: boolean | HexLiveEditorBridge;
  readonly disabled?: boolean;
  readonly microphoneTaken?: boolean;
}) {
  const value = useEnvironmentSpeechInput({
    environmentId: THREAD_ENV as EnvironmentId,
    projectId: props.projectId as ProjectId | undefined,
    projectName: props.projectName,
    cleanup: props.cleanup,
    disabled: props.disabled,
    microphoneTaken: props.microphoneTaken,
    ownerKey: props.ownerKey ?? "draft",
    acceptsAudio: props.acceptsAudio === true,
    attachAudio: mocks.committed,
    persistentDraft: props.persistent
      ? {
          readStoredText: () => mocks.storedDraft,
          commitStoredText: (text) => {
            mocks.storedDraft = text;
          },
          open: () => {},
        }
      : undefined,
    readDraft: () => ({
      text: mocks.draft,
      selection: { start: mocks.draft.length, end: mocks.draft.length },
    }),
    commitDraft: mocks.committed,
    ...(props.live
      ? { liveEditor: () => (typeof props.live === "object" ? props.live : null) }
      : {}),
  });
  useLayoutEffect(() => {
    mocks.voice = value;
    mocks.renders++;
  });
  return props.showWizard ? (
    <VoiceInputSetup
      {...value.setup}
      environmentId={value.transcriptionEnvironmentId}
      status={value.status}
      onOpenChange={value.setup.setOpen}
      onRetryCatalog={value.setup.retryCatalog}
      onDownload={value.setup.download}
      onCancelDownload={value.setup.cancelDownload}
      onStartRecording={value.setup.startRecording}
    />
  ) : null;
}

function expectNoAudioSent() {
  expect(mocks.platforms).toEqual([]);
  expect(mocks.microphoneRequests).toEqual([]);
  expect(mocks.transcribeCalls).toEqual([]);
  expect(mocks.statusRequests).toEqual([]);
}

it.each([["nothing is configured", {}]])(
  "opens destination setup without sending audio when %s",
  async (_, legacy) => {
    setup();
    mocks.settings = { ...legacy, speechSilenceFiltering: true };
    await using screen = await render(<Probe />);
    // The composer mic and the dictation shortcut both gate on this.
    expect(mocks.voice.available).toBe(true);
    await act(() => mocks.voice.start());
    expect(screen.router?.state.location).toMatchObject({
      pathname: "/settings/voice",
      hash: "voice-transcription-destination",
    });
    expectNoAudioSent();
    expect(mocks.committed).not.toHaveBeenCalled();
    expect(mocks.voice.state.phase).toBe("idle");
    expect(mocks.voice.transcriptionEnvironmentId).toBeNull();
    expect(localStorage.getItem("t3code:voice-audio-grant:v1")).toBeNull();
  },
);

it.each([true])(
  "sends audio with silence filtering %s only to the chosen environment",
  async (speechSilenceFiltering) => {
    setup({ destination: "env-a" });
    mocks.settings = { speechSilenceFiltering };
    await using _screen = await render(<Probe />);
    expect(mocks.voice.transcriptionEnvironmentId).toBe("env-a");
    await act(() => mocks.voice.start());
    expect(mocks.voice.state.phase).toBe("recording");
    await act(() => mocks.voice.stop());
    expect(
      new Set([...mocks.platforms, ...mocks.microphoneRequests, ...mocks.transcribeCalls]),
    ).toEqual(new Set(["env-a"]));
    expect(mocks.statusRequests.every((id) => id === "env-a")).toBe(true);
    expect(mocks.recordingOptions[0]?.speechSilenceFiltering).toBe(speechSilenceFiltering);
    // Cleanup is a separate opt-in and stays off by default.
    expect(mocks.cleanupCalls).toEqual([]);
    expect(mocks.committed).toHaveBeenCalledExactlyOnceWith("dictated", expect.anything());
  },
);

it.each([
  ["is disconnected", () => mocks.connected.delete("env-a")],
  ["cannot operate", () => mocks.canDictate.delete("env-a")],
])(
  "does not fall back to another environment when the chosen one %s",
  async (_, breakDestination) => {
    setup({ destination: "env-a" });
    breakDestination();
    await using _screen = await render(<Probe />);
    await act(() => mocks.voice.start());
    expectNoAudioSent();
    expect(mocks.voice.available).toBe(false);
  },
);

it.each([["revoked", null]])(
  "abandons an in-progress recording when consent is %s",
  async (_, next) => {
    setup({ destination: "env-a" });
    await using screen = await render(<Probe />);
    await act(() => mocks.voice.start());
    expect(mocks.voice.state.phase).toBe("recording");
    setDestination(next);
    await screen.rerender(<Probe />);
    if (next === null) expect(mocks.voice.available).toBe(false);
    expect(mocks.voice.state.phase).toBe("idle");
    await act(() => mocks.voice.stop());
    expect(mocks.transcribeCalls).toEqual([]);
    expect(mocks.committed).not.toHaveBeenCalled();
  },
);

it.each([
  { kind: "device" },
  { kind: "cloud", provider: "openrouter", environmentId: "env-b", model: "acme/transcribe-1" },
])(
  "keeps a retired $kind grant dormant without authorizing another destination",
  async (destination) => {
    setup();
    mocks.cloudVoiceCapable.add("env-b");
    const key = "t3code:voice-audio-grant:v1";
    const stored = JSON.stringify({ id: "retired", destination });
    window.localStorage.setItem(key, stored);
    await using _screen = await render(<Probe />);
    expect(mocks.voice.transcriptionEnvironmentId).toBeNull();
    expect(mocks.voice.available).toBe(false);
    expect(bindAudioGrant("retired")()).toBe(false);
    await act(() => mocks.voice.start());
    expectNoAudioSent();
    expect(window.localStorage.getItem(key)).toBe(stored);
  },
);

it.each([["a stored thread draft keeps recording into it", true]])(
  "when the editor switches owner mid-recording, %s",
  async (_name, persistent) => {
    setup({ destination: "env-a" });
    mocks.storedDraft = "Earlier text";
    const view = (ownerKey: string) => (
      <>
        <Probe ownerKey={ownerKey} persistent={persistent} />
        <GlobalVoiceInputIndicator />
      </>
    );
    await using screen = await render(view("thread-a"));
    await act(() => mocks.voice.start());
    expect(mocks.voice.state.phase).toBe("recording");
    // The indicator stays away while the recording's own editor is on screen.
    expect(page.getByRole("button", { name: "Stop voice input" }).query()).toBeNull();

    await screen.rerender(view("thread-b"));
    // One microphone: thread-b cannot start its own recording while thread-a's runs.
    expect(mocks.voice.available).toBe(!persistent);
    if (!persistent) {
      await expect
        .element(page.getByRole("button", { name: "Stop voice input" }))
        .not.toBeInTheDocument();
      expect(mocks.transcribeCalls).toEqual([]);
      expect(mocks.storedDraft).toBe("Earlier text");
      return;
    }
    await page.getByRole("button", { name: "Stop voice input" }).click();

    await vi.waitFor(() => expect(mocks.storedDraft).toBe("Earlier text dictated"));
    expect(mocks.transcribeCalls).toEqual(["env-a"]);
    expect(mocks.committed).not.toHaveBeenCalled();
  },
);

function say(add: string, tentative = "", more?: Pick<HexLiveUpdate, "reheard" | "unsaid">) {
  mocks.hexUpdate?.({
    sessionId: "hex",
    seq: 1,
    add,
    tentative,
    hexMs: 0,
    soonMs: 0,
    open: true,
    quietMs: 0,
    ...more,
  });
}

/** An editor over the stored draft, as the composer's is: it forgets a dictation when it unmounts. */
function storedEditor(): HexLiveEditorBridge {
  let base: string | null = null;
  let said = "";
  const write = (tentative: string) => {
    mocks.storedDraft = [base, said, tentative].filter(Boolean).join(" ");
  };
  return {
    start: () => {
      base = mocks.storedDraft ?? "";
      said = "";
      return true;
    },
    isActive: () => base !== null,
    composition: () => undefined,
    update: ({ add, tentative }) => {
      said = [said, add].filter(Boolean).join(" ");
      write(tentative);
    },
    reheard: (words) => words,
    finish: () => {
      write("");
      base = null;
      return { committed: true, text: mocks.storedDraft ?? "" };
    },
    applyCorrection: () => false,
    undoCorrection: () => false,
    cancel: () => {
      base = null;
    },
    openPhrase: () => {
      const text = mocks.storedDraft ?? "";
      return { text, from: [base, said].filter(Boolean).join(" ").length, to: text.length };
    },
  };
}

function hexSetup() {
  setup({ destination: "env-a" });
  mocks.settings = { speechEngine: "hex", hexLive: true };
}

it("writes into the composer that shows the thread again, and no word twice", async () => {
  hexSetup();
  const view = (thread: boolean) => (
    <>
      {thread ? <Probe ownerKey="thread-a" persistent live={storedEditor()} /> : null}
      <GlobalVoiceInputIndicator />
    </>
  );
  await using screen = await render(view(true));
  await act(() => mocks.voice.start());
  say("one", "two thr");
  expect(mocks.storedDraft).toBe("one two thr");

  await screen.rerender(view(false));
  expect(mocks.storedDraft).toBe("one");
  say("two three", "four");
  await screen.rerender(view(true));
  expect(mocks.voice.state.phase).toBe("recording");
  say("", "four five");
  expect(mocks.storedDraft).toBe("one two three four five");
  await act(() => mocks.voice.stop());
  expect(mocks.storedDraft).toBe("one two three the end");
});

const storedDraft = (text: string) => create(() => ({ text, cursor: 0 }));

type Shown = { readonly ownerKey: "thread-a" | "thread-b"; readonly disabled: boolean };

/** The composer's own editor over a stored draft. */
function StoredComposer(props: {
  readonly ownerKey: string;
  readonly disabled: boolean;
  readonly store: ReturnType<typeof storedDraft>;
}) {
  const { ownerKey, store } = props;
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const draft = useStore(store);
  const readDraft = () => ({
    text: draft.text,
    selection: { start: draft.cursor, end: draft.cursor },
  });
  const voice = useEnvironmentSpeechInput({
    environmentId: THREAD_ENV as EnvironmentId,
    ownerKey,
    disabled: props.disabled,
    persistentDraft: {
      readStoredText: () => store.getState().text,
      // A draft that changed outside its editor gets the caret at its end.
      commitStoredText: (text) => store.setState({ text, cursor: text.length }),
      open: () => {},
    },
    readDraft,
    commitDraft: mocks.committed,
    liveEditor: () => editorRef.current?.liveDictation ?? null,
  });
  useLayoutEffect(() => {
    mocks.voice = voice;
  });
  return (
    <ComposerPromptEditorTiptap
      editorRef={editorRef}
      draftKey={ownerKey}
      value={draft.text}
      cursor={draft.cursor}
      contextRecords={new Map()}
      skills={[]}
      disabled={props.disabled}
      placeholder="Message"
      onChange={(text, cursor) => store.setState({ text, cursor })}
      onPaste={() => {}}
    />
  );
}

it.each<[string, Shown | null, string]>([
  [
    "an approval closes",
    { ownerKey: "thread-a", disabled: true },
    "one two three the end fix the bug",
  ],
  [
    "another thread takes",
    { ownerKey: "thread-b", disabled: false },
    "one fix the bug two three the end",
  ],
  ["a page change removes", null, "one fix the bug two three the end"],
])("keeps every word and the user's own text when %s the editor", async (_, away, ends) => {
  hexSetup();
  const drafts = { "thread-a": storedDraft("fix the bug"), "thread-b": storedDraft("") };
  const stored = () => drafts["thread-a"].getState().text;
  const view = (shown: Shown | null) => (
    <>
      {shown ? <StoredComposer {...shown} store={drafts[shown.ownerKey]} /> : null}
      <GlobalVoiceInputIndicator />
    </>
  );
  const here: Shown = { ownerKey: "thread-a", disabled: false };
  await using screen = await render(view(here));
  // A page that nobody clicked yet gets no sound.
  await page.getByRole("textbox").click({ position: { x: 1, y: 1 } });
  await act(() => mocks.voice.start());
  await act(async () => say("one", "the"));
  expect(stored()).toBe("one the fix the bug");

  await screen.rerender(view(away));
  expect(stored()).toBe("one fix the bug");
  await screen.rerender(view(here));
  await act(async () => say("two three"));
  await act(() => mocks.voice.stop());
  expect(stored()).toBe(ends);
});

/**
 * Types with a keyboard that composes words, such as the one of an Android phone: at the end of the
 * draft, or over the phrase that is still open.
 */
async function compose(typed: string, over: "end" | "phrase") {
  const { view } = document.querySelector<HTMLElement & { editor: Editor }>(".tiptap")!.editor;
  const send = (type: string) =>
    view.dom.dispatchEvent(new CompositionEvent(type, { data: typed, bubbles: true }));
  await act(async () => {
    view.focus();
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    send("compositionstart");
    const phrase = view.dom.querySelector("[data-live-dictation-tentative]")?.firstChild;
    const at = over === "phrase" ? (phrase as Text) : document.createTextNode("");
    if (over === "end") view.dom.querySelector("p")!.append(at);
    at.data = typed;
    window.getSelection()?.collapse(at, typed.length);
    send("compositionupdate");
  });
  expect(view.composing).toBe(true);
  return () => act(async () => void send("compositionend"));
}

const JOURNAL = "t3.hex.live.journal.v1.thread-a";
const journal = () =>
  (JSON.parse(localStorage.getItem(JOURNAL) ?? "{}") as { text?: string }).text ?? null;

/** What happens while a word is composed, and the draft once it is over. */
it.each<{
  readonly name: string;
  readonly during: (screen: { show: (shown: Shown | null) => Promise<void> }) => Promise<unknown>;
  readonly over?: "phrase";
  readonly held?: string;
  readonly after?: () => Promise<unknown>;
  readonly ends: string;
}>([
  {
    name: "two updates come",
    during: async () => {
      say("two", "thr");
      say("three", "fo");
    },
    held: "two three fo",
    after: async () => say("four"),
    ends: "one two three four fix it",
  },
  {
    name: "the user's own word replaces the open phrase",
    over: "phrase",
    during: async () => {
      say("two", "thr");
      say("three");
    },
    ends: "one tween three fix ",
  },
  {
    name: "dictation stops",
    during: async () => {
      say("two", "th");
      void mocks.voice.stop();
    },
    held: "two the end",
    ends: "one two the end fix it",
  },
  {
    name: "dictation fails and the user presses Send",
    during: async () => {
      say("two", "th");
      mocks.hexEnd = new Error("gone");
      void mocks.voice.stop();
      await vi.waitFor(() => expect(mocks.voice.statusMessage).toBe("gone"));
      mocks.voice.submitAfterDictation(mocks.committed);
    },
    held: "two th",
    after: () =>
      vi.waitFor(() =>
        expect(mocks.committed).toHaveBeenCalledExactlyOnceWith("one two th fix it"),
      ),
    ends: "one two th fix it",
  },
  {
    name: "Hex corrects words",
    during: async () => {
      say("too free");
      say("", "", { reheard: [{ was: "one too", text: "one two" }] });
      say("", "", { reheard: [{ was: "free", text: "three" }] });
    },
    held: "too three",
    ends: "one two three fix it",
  },
  {
    name: "the open phrase ends without words and dictation stops",
    during: async () => {
      say("", "", { unsaid: true });
      mocks.hexLast = "";
      void mocks.voice.stop();
    },
    ends: "one fix it",
  },
  {
    name: "the editor closes and opens again",
    during: async ({ show }) => {
      say("two", "thr");
      await show({ ownerKey: "thread-a", disabled: true });
      await show({ ownerKey: "thread-a", disabled: false });
      say("three");
      void mocks.voice.stop();
      // The browser's own end of the composition may have come while the editor was closed.
      await vi.waitFor(() => expect(mocks.voice.state.phase).toBe("idle"));
    },
    ends: "one fix it two three the end",
  },
  {
    name: "dictation stops and a page change removes the editor",
    during: async ({ show }) => {
      say("two", "thr");
      void mocks.voice.stop();
      await vi.waitFor(() => expect(journal()).toBe("two the end"));
      await show(null);
    },
    ends: "one fix it two the end",
  },
  {
    name: "an approval closes the editor",
    during: async ({ show }) => {
      say("two", "thr");
      await show({ ownerKey: "thread-a", disabled: true });
    },
    after: async () => {
      say("three");
      await mocks.voice.stop();
    },
    ends: "one fix it two three the end",
  },
])("writes every word once when, during a composition, $name", async (scene) => {
  hexSetup();
  localStorage.removeItem(JOURNAL);
  const store = storedDraft("fix ");
  const view = (shown: Shown | null) => (
    <>
      {shown ? <StoredComposer {...shown} store={store} /> : null}
      <GlobalVoiceInputIndicator />
    </>
  );
  await using screen = await render(view({ ownerKey: "thread-a", disabled: false }));
  await page.getByRole("textbox").click({ position: { x: 1, y: 1 } });
  await act(() => mocks.voice.start());
  await act(async () => say("one", "tw"));
  expect(store.getState().text).toBe("one tw fix ");

  const commit = await compose(scene.over ? " tween" : "it", scene.over ?? "end");
  await scene.during({ show: (shown) => screen.rerender(view(shown)) });
  if (scene.held !== undefined) await vi.waitFor(() => expect(journal()).toBe(scene.held));
  await commit();
  if (scene.after) await act(async () => void (await scene.after!()));
  await vi.waitFor(() => expect(store.getState().text).toBe(scene.ends));
  // Words that are in the draft are not offered once more.
  expect(journal()).toBeNull();
});

it("keeps one microphone and leaves a finished live dictation to its own thread", async () => {
  hexSetup();
  // A field without a live editor uses the other engine and still has to wait.
  const view = (ownerKey: string, live: boolean) => (
    <>
      <Probe ownerKey={ownerKey} persistent live={live} />
      <GlobalVoiceInputIndicator />
    </>
  );
  await using screen = await render(view("thread-a", true));
  await act(() => mocks.voice.start());
  await screen.rerender(view("question", false));
  expect(mocks.voice.busyElsewhere).toBe(true);
  await act(() => mocks.voice.start());
  expect(mocks.microphoneRequests).toEqual([]);
  expect(hasActiveVoiceInput("thread-a")).toBe(true);
  expect(backgroundVoiceInput()).not.toBeNull();

  mocks.hexEnd = new Error("gone");
  await page.getByRole("button", { name: "Stop voice input" }).click();
  await expect.element(page.getByRole("status", { name: "gone" })).toBeInTheDocument();
  expect(backgroundVoiceInput()).toBeNull();
  mocks.settings = { speechEngine: "model" };
  await screen.rerender(view("thread-b", true));
  expect(mocks.voice).toMatchObject({ busyElsewhere: false, hexLiveMode: false });
  await act(() => mocks.voice.start());
  expect(mocks.voice.state.phase).toBe("recording");
  await act(() => mocks.voice.stop());
  expect(mocks.committed).toHaveBeenCalledExactlyOnceWith("dictated", expect.anything());
});

it("does not end live dictation for silence, a closed composer or a dropped connection", async () => {
  hexSetup();
  const view = (disabled: boolean, microphoneTaken = false) => (
    <>
      <Probe
        ownerKey="thread-a"
        persistent
        live
        disabled={disabled}
        microphoneTaken={microphoneTaken}
      />
      <GlobalVoiceInputIndicator />
    </>
  );
  await using screen = await render(view(false));
  await act(() => mocks.voice.start());
  say("one");
  mocks.hexQuiet?.();
  expect(mocks.voice.state.phase).toBe("recording");

  await screen.rerender(view(true));
  expect(mocks.voice.state.phase).toBe("recording");
  await expect.element(page.getByRole("button", { name: "Stop voice input" })).toBeInTheDocument();
  await screen.rerender(view(false));

  await act(async () => mocks.hexFail?.(new Error("gone")));
  expect(mocks.voice.state.phase).toBe("recording");
  expect(mocks.voice.statusMessage).toBe("Reconnecting…");
  // The microphone keeps sending, and its sound brings the connection back.
  await vi.waitFor(() => expect(mocks.hexStreams).toBe(2), { timeout: 5_000 });
  await act(async () => say("two"));
  expect(mocks.voice.statusMessage).toBeNull();

  await screen.rerender(view(true, true));
  await vi.waitFor(() => expect(mocks.storedDraft).toBe("one two the end"));
});

it("reconnects a dictation whose thread came back while the computer was away", async () => {
  hexSetup();
  const view = (ownerKey: string) => (
    <>
      <Probe ownerKey={ownerKey} persistent live />
      <GlobalVoiceInputIndicator />
    </>
  );
  await using screen = await render(view("thread-a"));
  await act(() => mocks.voice.start());
  await screen.rerender(view("thread-b"));
  const connection = mocks.prepared.get("env-a");
  mocks.connected.delete("env-a");
  mocks.prepared.delete("env-a");
  await screen.rerender(view("thread-a"));
  await act(async () => mocks.hexFail?.(new Error("gone")));
  expect(mocks.voice.statusMessage).toBe("Reconnecting…");

  mocks.prepared.set("env-a", connection);
  await vi.waitFor(() => expect(mocks.hexStreams).toBe(2), { timeout: 5_000 });
});

it("goes on writing into the thread that live dictation left", async () => {
  hexSetup();
  mocks.storedDraft = "Earlier text";
  const view = (ownerKey: string) => (
    <>
      <Probe ownerKey={ownerKey} persistent live />
      <GlobalVoiceInputIndicator />
    </>
  );
  await using screen = await render(view("thread-a"));
  await act(() => mocks.voice.start());
  expect(mocks.voice.state.phase).toBe("recording");
  say("before");

  await screen.rerender(view("thread-b"));
  expect(mocks.voice.busyElsewhere).toBe(true);
  say("after");
  // A new connection to the same computer is no reason to stop either.
  mocks.prepared.delete("env-a");
  await screen.rerender(view("thread-a"));
  expect(mocks.voice.state.phase).toBe("recording");
  await screen.rerender(view("thread-b"));
  await page.getByRole("button", { name: "Stop voice input" }).click();
  await vi.waitFor(() => expect(mocks.storedDraft).toBe("Earlier text before after the end"));
  expect(mocks.voice.busyElsewhere).toBe(false);
});

function catalogModel(
  id: string,
  languages: readonly string[],
  recommended: boolean,
  errorPercent = 4,
): EnvironmentSpeechModel {
  return {
    id,
    name: id,
    description: "",
    size: 1,
    languages,
    accuracy: 0,
    speed: 0,
    recommended,
    benchmark: {
      accuracy: Object.fromEntries(
        languages.map((language) => [language, { grade: "A", errorPercent }]),
      ),
      secondsPer30s: { accelerated: 2, cpu: 3 },
    },
    supportsStreaming: false,
    supportsLanguageDetection: languages.length > 1,
    supportsTranslation: false,
    active: false,
    state: "downloadable",
  };
}

it.each([["the browser prefers German", ["de-DE"], undefined, "auto", "accelerated"]])(
  "offers and downloads a German-capable model when %s",
  async (_, languages, bridge, speechLanguage, tier) => {
    setup({ destination: "env-a" });
    mocks.settings = { speechLanguage };
    mocks.statusTier = tier as "cpu" | "accelerated";
    using _languages = vi.spyOn(navigator, "languages", "get").mockReturnValue(languages);
    using _bridge = stubGlobal("desktopBridge", bridge);
    const englishDefault = "handy-computer/parakeet-unified-en-0.6b-gguf";
    const german = "handy-computer/nemotron-3.5-asr-streaming-0.6b-gguf";
    mocks.modelState = "missing-model";
    mocks.statusModelId = englishDefault;
    mocks.models = [
      { ...catalogModel(englishDefault, ["en"], true), active: true },
      catalogModel("handy-computer/canary-180m-flash-gguf", ["en", "de", "es", "fr"], true),
      {
        ...catalogModel(german, ["en", "de", "fr"], false, 2),
        benchmark: {
          accuracy: { de: { grade: "A", errorPercent: 2 } },
          secondsPer30s: { cpu: 20, accelerated: 2 },
        },
      },
    ];
    mocks.download.mockResolvedValue(undefined);
    await using _screen = await render(<Probe />);
    await act(() => mocks.voice.start());
    expect(mocks.voice.setup.open).toBe(true);
    await act(() => mocks.voice.setup.download());
    const expected = tier === "cpu" ? "handy-computer/canary-180m-flash-gguf" : german;
    expect(mocks.download).toHaveBeenCalledExactlyOnceWith(expected);
    expect(mocks.voice.setup.model?.id).toBe(expected);
    expect(mocks.voice.setup.model?.recommended).toBe(true);
  },
);

it.each([
  [
    "selects the offered model once its download installed it",
    "installed",
    ["german"],
    null,
    false,
    "english",
  ],
] as const)("%s", async (_, landedState, selected, error, cancelled, initialModelId) => {
  setup({ destination: "env-a" });
  using _languages = vi.spyOn(navigator, "languages", "get").mockReturnValue(["de-DE"]);
  mocks.selectionFails = error !== null && !cancelled;
  mocks.modelState = "missing-model";
  mocks.statusModelId = initialModelId;
  mocks.models = [catalogModel("english", ["en"], true), catalogModel("german", ["de"], true)];
  mocks.download.mockImplementation(async () => {
    mocks.models = [
      { ...mocks.models[0]!, state: "installed", active: true },
      { ...mocks.models[1]!, state: landedState, active: false },
    ];
    mocks.statusModelId = "english";
    mocks.modelState = "ready";
    mocks.statusTier = "accelerated";
    return cancelled;
  });
  await using _screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  expect(mocks.voice.setup.language).toBe("de");
  await act(() => mocks.voice.setup.download());
  expect(mocks.selected).toEqual(selected);
  expect(mocks.voice.setup.error).toBe(error);
  expect(mocks.voice.setup.downloading).toBe(false);
  expect(mocks.voice.setup.step).toBe(landedState === "installed" && !error ? 1 : 0);
});

it("reopens setup on a running download without abandoning it", async () => {
  // The recommended model must match the browser's language, whatever the test machine speaks.
  using _languages = vi.spyOn(navigator, "languages", "get").mockReturnValue(["en-US"]);
  setup({ destination: "env-a" });
  mocks.modelState = "missing-model";
  mocks.statusModelId = "english";
  mocks.models = [catalogModel("english", ["en"], true)];
  let finish = () => {};
  mocks.download.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = () => {
          mocks.models = [{ ...mocks.models[0]!, state: "installed", active: true }];
          mocks.modelState = "ready";
          resolve();
        };
      }),
  );
  await using _screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  const download = mocks.voice.setup.download();
  await vi.waitFor(() => expect(mocks.voice.setup.downloading).toBe(true));
  await act(() => mocks.voice.setup.setOpen(false));
  await act(() => mocks.voice.start());
  expect(mocks.voice.setup.open).toBe(true);
  expect(mocks.voice.setup.downloading).toBe(true);
  expect(mocks.voice.setup.model?.id).toBe("english");
  await act(async () => {
    finish();
    await download;
  });
  await vi.waitFor(() => expect(mocks.voice.setup.step).toBe(1));
  expect(mocks.download).toHaveBeenCalledOnce();
  expect(mocks.voice.setup.downloading).toBe(false);
});

it("revokes across windows even before the storage event and survives stale preference writes", async () => {
  setup({ destination: "env-a" });
  await using _screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  expect(mocks.voice.state.phase).toBe("recording");
  const other = document.createElement("iframe");
  document.body.append(other);
  try {
    const storage = other.contentWindow!.localStorage;
    const key = "t3code:voice-audio-grant:v1";
    const grant = JSON.parse(storage.getItem(key)!) as { id: string };
    const canSend = bindAudioGrant(grant.id);
    expect(canSend()).toBe(true);
    storage.setItem(
      key,
      JSON.stringify({
        previous: grant,
        pending: {
          id: "old",
          destination: { kind: "cloud", provider: "openai", environmentId: "env-a" },
        },
      }),
    );
    expect(canSend()).toBe(true);
    storage.removeItem(key);
    expect(storage.getItem(key)).toBeNull();
    expect(canSend()).toBe(false);
    writeBrowserClientSettings({ ...DEFAULT_CLIENT_SETTINGS, wordWrap: false });
    await vi.waitFor(() => expect(mocks.voice.transcriptionEnvironmentId).toBeNull());
    expect(mocks.voice.state.phase).toBe("idle");
    await act(() => mocks.voice.stop());
    expect(mocks.transcribeCalls).toEqual([]);
    setDestination("env-a");
    expect(canSend()).toBe(false);
  } finally {
    other.remove();
  }
});

it("cleans text on a cloud-only draft environment only while cleanup is separately enabled", async () => {
  setup({ destination: "env-a" });
  mocks.voiceCapable.delete(THREAD_ENV);
  mocks.cloudVoiceCapable.add(THREAD_ENV);
  chooseTranscriptCleanup(true);
  const nearby = "x".repeat(1_024);
  mocks.draft = "unrelated private paragraph " + nearby;
  await using screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  await act(() => mocks.voice.stop());
  expect(mocks.transcribeCalls).toEqual(["env-a"]);
  expect(mocks.cleanupCalls).toEqual([THREAD_ENV]);
  expect(mocks.cleanupDraft).toHaveBeenCalledExactlyOnceWith({
    text: nearby,
    selection: { start: nearby.length, end: nearby.length },
  });
  expect(mocks.committed).toHaveBeenCalledExactlyOnceWith(
    mocks.draft + " Cleaned dictated",
    expect.anything(),
  );

  await act(() => mocks.voice.start());
  chooseTranscriptCleanup(false);
  await screen.rerender(<Probe />);
  await act(() => mocks.voice.stop());
  expect(mocks.cleanupCalls).toHaveLength(1);
});

it("keeps a raw recording when the transcription connection changes", async () => {
  setup({ destination: "env-a" });
  const key = "t3code:voice-raw-audio:v1";
  localStorage.setItem(key, "true");
  try {
    await using screen = await render(<Probe acceptsAudio />);
    await act(() => mocks.voice.start());
    expect(mocks.voice.state.phase).toBe("recording");
    mocks.connected.delete("env-a");
    await screen.rerender(<Probe acceptsAudio />);
    expect(mocks.voice.state.phase).toBe("recording");
    mocks.connected.add("env-a");
    mocks.prepared.delete("env-a");
    await screen.rerender(<Probe acceptsAudio />);
    expect(mocks.voice.state.phase).toBe("recording");
    using _fetch = stubGlobal("fetch", async () => {
      throw new Error("Recording unavailable");
    });
    await act(() => mocks.voice.stop());
    expect(mocks.voice.state.errorCode).toBe("finish-failed");
    expect(mocks.transcribeCalls).toEqual([]);
    setDestination("env-b");
    await screen.rerender(<Probe />);
    expect(mocks.voice.state.phase).toBe("error");
    await act(() => mocks.voice.start());
    await act(() => mocks.voice.stop());
    expect(mocks.transcribeCalls).toEqual(["env-b"]);
  } finally {
    localStorage.removeItem(key);
  }
});

it("does not re-render the recording editor for microphone levels", async () => {
  setup({ destination: THREAD_ENV });
  await using _screen = await render(<Probe />);
  await act(() => mocks.voice.start());
  expect(mocks.voice.state.phase).toBe("recording");
  const renders = mocks.renders;
  expect(mocks.onLevel).toBeDefined();
  await act(() => {
    for (let tick = 0; tick < 5; tick++) mocks.onLevel?.(tick / 5);
  });
  expect(mocks.renders).toBe(renders);
});

it("retries the saved dictation after switching to an audio model", async () => {
  setup({ destination: "env-a" });
  mocks.transcripts = [new Error("Offline"), "recovered"];
  const key = "t3code:voice-raw-audio:v1";
  localStorage.setItem(key, "true");
  try {
    await using screen = await render(<Probe />);
    await act(() => mocks.voice.start());
    await act(() => mocks.voice.stop());
    expect(mocks.voice.state.errorCode).toBe("transcription-failed");
    await screen.rerender(<Probe acceptsAudio />);
    await act(() => mocks.voice.start());
    expect(mocks.microphoneRequests).toHaveLength(1);
    expect(mocks.committed).toHaveBeenCalledExactlyOnceWith("recovered", expect.anything());
    expect(mocks.voice.rawAudio).toBe(true);
  } finally {
    localStorage.removeItem(key);
  }
});

it("delivers a queued submission for a persistent draft after switching owners", async () => {
  setup({ destination: "env-a" });
  const staleSubmit = vi.fn();
  const submit = vi.fn();
  await using screen = await render(<Probe ownerKey="thread-a" persistent />);
  await act(() => mocks.voice.start());
  expect(mocks.voice.state.phase).toBe("recording");
  await act(async () => {
    mocks.voice.submitAfterDictation(staleSubmit);
    mocks.voice.submitAfterDictation(submit);
    await screen.rerender(<Probe ownerKey="thread-b" persistent />);
  });
  await vi.waitFor(() => expect(submit).toHaveBeenCalledExactlyOnceWith("dictated"));
  expect(staleSubmit).not.toHaveBeenCalled();
  expect(mocks.storedDraft).toBe("dictated");
});

it("cancels a persistent recording immediately on owner switch when the stored draft is gone", async () => {
  setup({ destination: "env-a" });
  await using screen = await render(<Probe ownerKey="thread-a" persistent />);
  await act(() => mocks.voice.start());
  expect(mocks.voice.state.phase).toBe("recording");
  mocks.storedDraft = null;
  await screen.rerender(<Probe ownerKey="thread-b" persistent />);
  await vi.waitFor(() => expect(mocks.voice.state.phase).toBe("idle"));
  expect(mocks.transcribeCalls).toEqual([]);
});

it("keeps a raw recording in its thread draft while a question prompt takes the composer", async () => {
  setup({ destination: "env-a" });
  const key = "t3code:voice-raw-audio:v1";
  localStorage.setItem(key, "true");
  try {
    // ChatComposer switches the owner to the question and turns raw audio off while a prompt is open.
    await using screen = await render(<Probe ownerKey="thread-draft" persistent acceptsAudio />);
    await act(() => mocks.voice.start());
    expect(mocks.voice.state.phase).toBe("recording");
    await screen.rerender(<Probe ownerKey="question:request-1:q1" persistent />);
    expect(mocks.committed).not.toHaveBeenCalled();
    await screen.rerender(<Probe ownerKey="thread-draft" persistent acceptsAudio />);
    expect(mocks.voice.state.phase).toBe("recording");
    using _fetch = stubGlobal("fetch", async () => new Response(new Float32Array(160).buffer));
    await act(() => mocks.voice.stop());
    await vi.waitFor(() => expect(mocks.committed).toHaveBeenCalledOnce());
    expect(mocks.transcribeCalls).toEqual([]);
  } finally {
    localStorage.removeItem(key);
  }
});
