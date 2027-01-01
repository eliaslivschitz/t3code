import { encodePcm16Base64, requestAssistant } from "@t3tools/client-runtime/voice-input";
import { webAssistantPipelines } from "../../speech/assistantPipeline";
import { webLiveNotebook } from "../../speech/geminiLiveNotebook";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render, act } from "../../../test/render";
import { openGeminiLive, shareGeminiScreen } from "~/speech/geminiLive";
import { endLiveCall, useLiveCall } from "~/speech/liveCall";
import { readRawAudioChoice } from "~/speech/voiceConsent";
import { IDLE_VOICE_STATE } from "~/speech/voiceInputSession";
import type { DictationWaysView, openDictationWays } from "@t3tools/sound-studio/ways";
import { ComposerSpeechControls } from "./ComposerSpeechButton";
import { GeminiLiveButton } from "./GeminiLiveButton";
import { LiveCallIndicator } from "./LiveCallIndicator";

const ways = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@t3tools/sound-studio/ways", () => ({ openDictationWays: ways.open }));
vi.mock("../studio/studioHost", () => ({ createStudioHost: () => ({}) }));
vi.mock("~/speech/geminiLive", () => ({ openGeminiLive: vi.fn(), shareGeminiScreen: vi.fn() }));

const environmentId = EnvironmentId.make("test");

function Composer({ thread = "thread" }: { thread?: string }) {
  const target = scopeThreadRef(environmentId, ThreadId.make(thread));
  const running = useLiveCall()?.owner.target;
  return (
    <GeminiLiveButton
      owner={{ target, environmentId, open: () => {} }}
      here={typeof running === "object" && running.threadId === target.threadId}
      options={() => ({
        thread,
        threadId: target.threadId,
        onSendMessage: async () => {},
        uiActions: { list: () => [], run: async () => {} },
      })}
    />
  );
}

const menuNamed = (name: string) =>
  page.getByRole("menu", { name, exact: true }).element() as HTMLElement;
/** Every row of an open menu, top to bottom, without what stands beside its label. */
const rowsOf = (name: string) =>
  [...menuNamed(name).querySelectorAll<HTMLElement>("[role^=menuitem]")].map((row) => {
    const label = row.querySelector("[data-slot=menu-item-label]") ?? row;
    return label.textContent;
  });
const hold = (button: Element, pointerType = "mouse") =>
  button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType }));

/** The call belongs to the window, so it outlives what a test rendered. */
function windowCalls() {
  const stack = new AsyncDisposableStack();
  stack.defer(() => act(endLiveCall));
  return stack;
}

it("uses the selected assistant pipeline in the embedded worker and restores direct calls when cleared", async () => {
  const open = vi
    .mocked(openGeminiLive)
    .mockClear()
    .mockResolvedValue(() => true);
  await using calls = windowCalls();
  const original = webAssistantPipelines.current();
  calls.defer(() => webAssistantPipelines.select(original));
  webAssistantPipelines.select({
    id: "half",
    name: "Quieter",
    mode: "audio",
    instructions: "",
    speak: true,
    steps: {
      nodes: [{ id: "gain", type: "gain", params: { auto: false, db: -6 } }],
      wires: [
        { from: "mic", out: "out", to: "gain", in: "in" },
        { from: "gain", out: "out", to: "engine", in: "in" },
        { from: "engine", out: "out", to: "draft", in: "in" },
      ],
    },
  });
  const request = () =>
    requestAssistant({ environmentId, id: ThreadId.make("inbox") }, () => ({
      screen: "projects",
      projects: [],
      threads: [],
    }));
  request();
  await using _screen = await render(<Composer thread="inbox" />);
  await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  const { assistantPipeline, openAssistantInput } = open.mock.calls[0]![0];
  expect(assistantPipeline?.id).toBe("half");
  const result = Promise.withResolvers<string>();
  const input = openAssistantInput!({
    pipeline: assistantPipeline!,
    onAudio: result.resolve,
    onText: () => result.reject(new Error("Expected filtered audio")),
    onError: result.reject,
  });
  calls.defer(input.close);
  webAssistantPipelines.select(null);
  input.push(encodePcm16Base64(new Int16Array(1600).fill(10_000)));
  const audio = atob(await result.promise);
  // The gain ramps from unity over the first block.
  expect(audio.charCodeAt(audio.length - 2) + 256 * audio.charCodeAt(audio.length - 1)).toBeCloseTo(
    5014,
    -1,
  );
  await act(endLiveCall);
  await act(request);
  await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
  expect(open.mock.calls[1]![0].assistantPipeline).toBeUndefined();
});

it("opens the microphone once, only when the requested assistant thread mounts", async () => {
  const open = vi
    .mocked(openGeminiLive)
    .mockClear()
    .mockResolvedValue(() => true);
  await using _calls = windowCalls();
  requestAssistant({ environmentId, id: ThreadId.make("inbox") }, () => ({
    screen: "projects",
    projects: [],
    threads: [],
  }));
  await using _first = await render(<Composer thread="elsewhere" />);
  expect(open).not.toHaveBeenCalled();
  await using _second = await render(<Composer thread="inbox" />);
  await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
  const options = open.mock.calls[0]![0];
  expect(options.assistantScreen).toBe("projects");
  expect(options.threadId).toBe("inbox");
  expect(await options.uiActions?.run("read_workspace", undefined)).toBe(
    JSON.stringify({ screen: "projects", threads: [] }),
  );
  await act(endLiveCall);
  await using _third = await render(<Composer thread="inbox" />);
  expect(open).toHaveBeenCalledTimes(1);
});

it("ends screen sharing independently and carries the call on past its composer", async () => {
  vi.mocked(openGeminiLive).mockImplementation(async (options) => {
    options.onEvent?.({ type: "connection", state: "live" });
    return () => true;
  });
  vi.mocked(shareGeminiScreen).mockResolvedValue(undefined);
  await using _calls = windowCalls();
  await using screen = await render(<Composer />);
  const press = (name: string) =>
    act(() =>
      (screen.getByRole("button", { name, exact: true }).element() as HTMLButtonElement).click(),
    );
  await press("Talk to Gemini Live");
  const callSignal = vi.mocked(openGeminiLive).mock.calls[0]![1];
  expect(shareGeminiScreen).not.toHaveBeenCalled();
  const callButton = screen.getByRole("button", { name: "End Gemini Live call" });
  const openOptions = async () => {
    const button = callButton.element() as HTMLButtonElement;
    hold(button);
    await expect.element(page.getByRole("menu")).toBeVisible();
    await act(() => {
      button.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
      button.click();
    });
    expect(callSignal.aborted).toBe(false);
  };
  const pressMenuItem = async (name: string) => {
    await act(() =>
      (page.getByRole("menuitem", { name, exact: true }).element() as HTMLElement).click(),
    );
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  };
  await openOptions();
  expect(rowsOf("Live voice")).toEqual([
    "Share screen",
    "Turn camera on",
    "Send image",
    "Live voice settings",
  ]);
  await pressMenuItem("Share screen");
  const first = vi.mocked(shareGeminiScreen).mock.calls[0]![0];
  await openOptions();
  await pressMenuItem("Stop sharing screen");
  expect(first.aborted).toBe(true);
  expect(callSignal.aborted).toBe(false);
  await openOptions();
  await pressMenuItem("Share screen");
  const second = vi.mocked(shareGeminiScreen).mock.calls[1]![0];
  await screen.unmount();
  expect(callSignal.aborted).toBe(false);
  await using elsewhere = await render(<LiveCallIndicator />);
  await expect.element(elsewhere.getByRole("button", { name: "thread" })).toBeVisible();
  await act(() =>
    (
      elsewhere.getByRole("button", { name: "End Gemini Live call" }).element() as HTMLButtonElement
    ).click(),
  );
  expect(second.aborted).toBe(true);
  expect(callSignal.aborted).toBe(true);
});

it("selects the provider on an idle primary hold and uses it on the next short press", async () => {
  const book = webLiveNotebook();
  const original = book.provider();
  book.selectProvider("gemini");
  try {
    await using _calls = windowCalls();
    await using screen = await render(<Composer />);
    const phone = screen
      .getByRole("button", { name: "Talk to Gemini Live" })
      .element() as HTMLButtonElement;
    const calls = vi.mocked(openGeminiLive).mock.calls.length;
    hold(phone);
    await expect.element(page.getByRole("menu")).toBeVisible();
    expect(rowsOf("Live voice")).toEqual([
      "Gemini Live",
      "ChatGPT Live",
      "Assistant pipeline",
      "Live voice settings",
    ]);
    await act(() => {
      phone.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      phone.click();
    });
    await act(() =>
      (
        page
          .getByRole("menuitemradio", { name: "ChatGPT Live", exact: true })
          .element() as HTMLElement
      ).click(),
    );
    expect(book.provider()).toBe("openai");
    expect(openGeminiLive).toHaveBeenCalledTimes(calls);
    await act(() =>
      (
        screen.getByRole("button", { name: "Talk to ChatGPT Live" }).element() as HTMLButtonElement
      ).click(),
    );
    expect(vi.mocked(openGeminiLive).mock.calls.at(-1)?.[0]).toMatchObject({
      provider: "openai",
      preferences: { voice: "marin" },
    });
  } finally {
    book.selectProvider(original);
  }
});

it("releases the previous control's call before starting a different provider", async () => {
  const book = webLiveNotebook();
  const original = book.provider();
  book.selectProvider("gemini");
  try {
    await using _calls = windowCalls();
    await using first = await render(<Composer thread="first" />);
    await act(() =>
      (
        first.getByRole("button", { name: "Talk to Gemini Live" }).element() as HTMLButtonElement
      ).click(),
    );
    const previous = vi.mocked(openGeminiLive).mock.calls.at(-1)![1];
    await act(() => book.selectProvider("openai"));
    await using second = await render(<Composer thread="second" />);
    await act(() =>
      (
        second.getByRole("button", { name: "Talk to ChatGPT Live" }).element() as HTMLButtonElement
      ).click(),
    );
    expect(previous.aborted).toBe(true);
    expect(vi.mocked(openGeminiLive).mock.calls.at(-1)![1].aborted).toBe(false);
  } finally {
    book.selectProvider(original);
  }
});

it("names the assistant pipeline, and leads a broken one to the canvas that replaces it", async () => {
  using _broken = vi.spyOn(webAssistantPipelines, "current").mockImplementation(() => {
    throw new Error("corrupt");
  });
  await using screen = await render(<Composer />);
  const phone = screen.getByRole("button", { name: /^Talk to/ }).element() as HTMLButtonElement;
  phone.focus();
  await userEvent.keyboard("{ArrowDown}");
  const row = page.getByRole("menuitem", { name: /^Assistant pipeline/ });
  await expect.element(row).toMatchTextContent("Needs repair");
  await act(() => (row.element() as HTMLElement).click());
  await vi.waitFor(() =>
    expect(screen.router?.state.location.href).toBe("/studio/assistant?at=select"),
  );
});

function DictationComposer(props: {
  choosesWay?: boolean;
  acceptsAudio?: boolean;
  onStart?: () => void;
}) {
  return (
    <ComposerSpeechControls
      floatingStatus
      state={IDLE_VOICE_STATE}
      choosesWay={props.choosesWay ?? false}
      acceptsAudio={props.acceptsAudio}
      onStart={props.onStart ?? (() => {})}
      onStop={() => {}}
      onCancel={() => {}}
      onSkipPostProcessing={() => {}}
    />
  );
}

it("keeps dictation's output and settings in reach without a computer to choose a pipeline on", async () => {
  ways.open.mockReset();
  localStorage.removeItem("t3code:voice-raw-audio:v1");
  const onStart = vi.fn();
  await using screen = await render(<DictationComposer acceptsAudio onStart={onStart} />);
  const mic = screen.getByRole("button", { name: "Start voice input" });
  hold(mic.element(), "touch");
  await expect.element(page.getByRole("menu")).toBeVisible();
  await act(() => (mic.element() as HTMLButtonElement).click());
  expect(onStart).not.toHaveBeenCalled();
  expect(rowsOf("Dictation")).toEqual(["Text", "Audio recording", "Dictation settings"]);
  await act(() =>
    (page.getByRole("menuitemradio", { name: "Audio recording" }).element() as HTMLElement).click(),
  );
  expect(readRawAudioChoice()).toBe(true);
  await expect.element(page.getByRole("menuitemradio", { name: "Audio recording" })).toBeChecked();
  await act(() =>
    (page.getByRole("menuitemradio", { name: "Text" }).element() as HTMLElement).click(),
  );
  expect(readRawAudioChoice()).toBe(false);
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(page.getByRole("menu").query()).toBeNull());

  await screen.rerender(<DictationComposer onStart={onStart} />);
  await act(() =>
    mic.element().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  expect(rowsOf("Dictation")).toEqual(["Dictation settings"]);
  expect(ways.open).not.toHaveBeenCalled();
});

it("chooses a dictation pipeline on one nested page and offers to repair a refused one", async () => {
  const listed = [
    { id: "saved:a", title: "Mine", note: "", saved: true, current: true },
    { id: "made:b", title: "Fast", note: "", saved: false, current: false },
  ];
  let show: (view: DictationWaysView) => void = () => {};
  let refuses = true;
  const close = vi.fn();
  const choose = vi.fn(async (id: string) => {
    if (refuses)
      show({ ways: listed, trouble: "No voice here", repair: { feature: "dictation", at: id } });
    return !refuses;
  });
  ways.open.mockReset().mockImplementation(((_host, on) => {
    show = on;
    on({ ways: listed });
    return { choose, close };
  }) satisfies typeof openDictationWays);
  await using screen = await render(<DictationComposer choosesWay />);
  const mic = screen.getByRole("button", { name: "Start voice input" });
  const openPipelines = async () => {
    await act(() => (mic.element() as HTMLElement).focus());
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    const row = page.getByRole("menuitem", { name: /^Dictation pipeline/ });
    await expect.element(row).toMatchTextContent("Mine");
    expect(rowsOf("Dictation")).toEqual(["Dictation pipeline", "Dictation settings"]);
    await act(() => (row.element() as HTMLElement).click());
    await expect.element(page.getByRole("menuitemradio", { name: "Fast" })).toBeVisible();
  };
  const pickFast = () =>
    act(() => (page.getByRole("menuitemradio", { name: "Fast" }).element() as HTMLElement).click());

  await openPipelines();
  await pickFast();
  await expect.element(page.getByRole("menuitem", { name: "No voice here" })).toBeVisible();
  expect(rowsOf("Dictation pipeline")).toEqual(["Mine", "Fast", "No voice here"]);
  await act(() =>
    (page.getByRole("menuitem", { name: "No voice here" }).element() as HTMLElement).click(),
  );
  await vi.waitFor(() =>
    expect(decodeURIComponent(screen.router?.state.location.href ?? "")).toBe(
      "/studio/dictation?at=made:b",
    ),
  );
  await vi.waitFor(() => expect(page.getByRole("menu").query()).toBeNull());
  expect(close).toHaveBeenCalledTimes(1);

  refuses = false;
  await openPipelines();
  await pickFast();
  await vi.waitFor(() => expect(page.getByRole("menu").query()).toBeNull());
  expect(choose).toHaveBeenCalledTimes(2);
});
