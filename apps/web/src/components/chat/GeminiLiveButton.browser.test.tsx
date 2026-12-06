import { webLiveNotebook } from "../../speech/geminiLiveNotebook";
import { BearerConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render, act } from "../../../test/render";
import { openGeminiLive, shareGeminiScreen } from "~/speech/geminiLive";
import { GeminiLiveButton } from "./GeminiLiveButton";

vi.mock("~/speech/geminiLive", () => ({ openGeminiLive: vi.fn(), shareGeminiScreen: vi.fn() }));

const environmentId = EnvironmentId.make("test");
const prepared = {
  environmentId,
  label: "Test",
  httpBaseUrl: "https://example.test",
  socketUrl: "wss://example.test/ws",
  httpAuthorization: null,
  target: new BearerConnectionTarget({ environmentId, label: "Test", connectionId: "test" }),
};

it("ends screen sharing independently and releases the call on navigation", async () => {
  vi.mocked(openGeminiLive).mockImplementation(async (_prepared, _signal, _close, ready) => {
    ready();
    return vi.fn<(jpeg: string) => void>();
  });
  vi.mocked(shareGeminiScreen).mockResolvedValue(undefined);
  await using screen = await render(<GeminiLiveButton prepared={prepared} />);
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
  expect(screen.getByRole("dialog").query()).toBeNull();
  const openOptions = async () => {
    const button = callButton.element() as HTMLButtonElement;
    button.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }),
    );
    await expect.element(screen.getByRole("dialog")).toBeVisible();
    await act(() => {
      button.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
      button.click();
    });
    expect(callSignal.aborted).toBe(false);
  };
  await openOptions();
  await press("Share your screen with Gemini Live");
  const first = vi.mocked(shareGeminiScreen).mock.calls[0]![0];
  await openOptions();
  await press("Stop sharing your screen");
  expect(first.aborted).toBe(true);
  expect(callSignal.aborted).toBe(false);
  await openOptions();
  await press("Share your screen with Gemini Live");
  const second = vi.mocked(shareGeminiScreen).mock.calls[1]![0];
  await screen.unmount();
  expect(second.aborted).toBe(true);
  expect(callSignal.aborted).toBe(true);
});

it("selects the provider on an idle primary hold and uses it on the next short press", async () => {
  const book = webLiveNotebook();
  const original = book.provider();
  book.selectProvider("gemini");
  try {
    await using screen = await render(<GeminiLiveButton prepared={prepared} />);
    const phone = screen
      .getByRole("button", { name: "Talk to Gemini Live" })
      .element() as HTMLButtonElement;
    const calls = vi.mocked(openGeminiLive).mock.calls.length;
    phone.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }),
    );
    await expect.element(screen.getByRole("dialog")).toBeVisible();
    await act(() => {
      phone.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      phone.click();
    });
    await act(() =>
      (
        screen
          .getByRole("button", { name: "ChatGPT Live", exact: true })
          .element() as HTMLButtonElement
      ).click(),
    );
    expect(book.provider()).toBe("openai");
    expect(openGeminiLive).toHaveBeenCalledTimes(calls);
    await act(() =>
      (
        screen.getByRole("button", { name: "Talk to ChatGPT Live" }).element() as HTMLButtonElement
      ).click(),
    );
    expect(vi.mocked(openGeminiLive).mock.calls.at(-1)?.[4]).toMatchObject({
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
    await using first = await render(<GeminiLiveButton prepared={prepared} />);
    await act(() =>
      (
        first.getByRole("button", { name: "Talk to Gemini Live" }).element() as HTMLButtonElement
      ).click(),
    );
    const previous = vi.mocked(openGeminiLive).mock.calls.at(-1)![1];
    await act(() => book.selectProvider("openai"));
    await using second = await render(<GeminiLiveButton prepared={prepared} />);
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
