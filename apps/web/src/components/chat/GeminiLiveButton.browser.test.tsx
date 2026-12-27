import { encodePcm16Base64, requestAssistant } from "@t3tools/client-runtime/voice-input";
import { webAssistantPipelines } from "../../speech/assistantPipeline";
import { webLiveNotebook } from "../../speech/geminiLiveNotebook";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render, act } from "../../../test/render";
import { openGeminiLive, shareGeminiScreen } from "~/speech/geminiLive";
import { endLiveCall, useLiveCall } from "~/speech/liveCall";
import { GeminiLiveButton } from "./GeminiLiveButton";
import { LiveCallIndicator } from "./LiveCallIndicator";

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
  callButton
    .element()
    .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  expect(page.getByRole("menu").query()).toBeNull();
  const openOptions = async () => {
    const button = callButton.element() as HTMLButtonElement;
    button.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }),
    );
    await expect.element(page.getByRole("menu")).toBeVisible();
    await act(() => {
      button.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
      button.click();
    });
    expect(callSignal.aborted).toBe(false);
  };
  const pressMenuItem = (name: string) =>
    act(() => (page.getByRole("menuitem", { name, exact: true }).element() as HTMLElement).click());
  await openOptions();
  await pressMenuItem("Share your screen with Gemini Live");
  const first = vi.mocked(shareGeminiScreen).mock.calls[0]![0];
  await press("Stop sharing your screen");
  expect(first.aborted).toBe(true);
  expect(callSignal.aborted).toBe(false);
  await openOptions();
  await pressMenuItem("Share your screen with Gemini Live");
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
    phone.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }),
    );
    await expect.element(page.getByRole("menu")).toBeVisible();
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
