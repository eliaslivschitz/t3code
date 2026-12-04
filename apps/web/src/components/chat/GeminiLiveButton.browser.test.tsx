import { BearerConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { render, act } from "../../../test/render";
import { openGeminiLive, shareGeminiScreen } from "~/speech/geminiLive";
import { GeminiLiveButton } from "./GeminiLiveButton";

vi.mock("~/speech/geminiLive", () => ({ openGeminiLive: vi.fn(), shareGeminiScreen: vi.fn() }));

it("ends screen sharing independently and releases the call on navigation", async () => {
  const environmentId = EnvironmentId.make("test");
  const prepared = {
    environmentId,
    label: "Test",
    httpBaseUrl: "https://example.test",
    socketUrl: "wss://example.test/ws",
    httpAuthorization: null,
    target: new BearerConnectionTarget({ environmentId, label: "Test", connectionId: "test" }),
  };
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
