import { QUICK_DICTATION_HOLD_MS } from "@t3tools/client-runtime/voice-input";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../test/render";
import { useHoldToDictate } from "./useHoldToDictate";

function NewThreadButton(props: { readonly onHold: () => void; readonly onClick: () => void }) {
  return (
    <button {...useHoldToDictate(props.onHold)} onClick={props.onClick}>
      New thread
    </button>
  );
}

async function setup() {
  const onHold = vi.fn();
  const onClick = vi.fn();
  const screen = await render(<NewThreadButton onHold={onHold} onClick={onClick} />);
  const button = screen.container.querySelector("button")!;
  const fire = (type: string, init: PointerEventInit = {}) =>
    act(() => {
      const options = { bubbles: true, cancelable: true, detail: 1, isPrimary: true, ...init };
      button.dispatchEvent(
        type === "click" ? new MouseEvent(type, options) : new PointerEvent(type, options),
      );
    });
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  return { screen, onHold, onClick, fire, wait };
}

it("records from 500 ms on and then swallows only the click that ends the hold", async () => {
  const { screen, onHold, onClick, fire, wait } = await setup();
  await using _screen = screen;
  using _timers = fakeTimers();

  await fire("pointerdown");
  await wait(QUICK_DICTATION_HOLD_MS - 1);
  await fire("pointerup");
  await fire("click");
  await wait(QUICK_DICTATION_HOLD_MS);
  expect(onHold).not.toHaveBeenCalled();
  expect(onClick).toHaveBeenCalledOnce();

  await fire("pointerdown");
  await wait(QUICK_DICTATION_HOLD_MS);
  expect(onHold).toHaveBeenCalledOnce();
  await fire("pointerup");
  await fire("click");
  expect(onClick).toHaveBeenCalledOnce();

  // Enter or Space on the button clicks with no detail.
  await fire("click", { detail: 0 });
  expect(onClick).toHaveBeenCalledTimes(2);
});

it.each([
  ["a drag", async ({ fire }) => fire("pointermove", { clientX: 40 })],
  ["a cancelled touch", async ({ fire }) => fire("pointercancel")],
  ["a scroll", async () => void window.dispatchEvent(new Event("scroll"))],
  ["a lost window", async () => void window.dispatchEvent(new Event("blur"))],
] satisfies ReadonlyArray<[string, (context: Awaited<ReturnType<typeof setup>>) => Promise<void>]>)(
  "never records after %s",
  async (_name, interrupt) => {
    const context = await setup();
    await using _screen = context.screen;
    using _timers = fakeTimers();

    await context.fire("pointerdown");
    await interrupt(context);
    await context.wait(QUICK_DICTATION_HOLD_MS * 2);
    expect(context.onHold).not.toHaveBeenCalled();
  },
);

it("leaves Shift-click and right-click to the button", async () => {
  const { screen, onHold, fire, wait } = await setup();
  await using _screen = screen;
  using _timers = fakeTimers();

  await fire("pointerdown", { shiftKey: true });
  await wait(QUICK_DICTATION_HOLD_MS);
  await fire("pointerdown", { button: 2 });
  await wait(QUICK_DICTATION_HOLD_MS);
  expect(onHold).not.toHaveBeenCalled();
});
