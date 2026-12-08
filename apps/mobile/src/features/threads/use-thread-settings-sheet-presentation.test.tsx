import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("react-native-keyboard-controller", () => ({
  KeyboardController: {
    isVisible: () => false,
    dismiss: vi.fn(() => Promise.resolve()),
  },
}));

import type { ComposerEditorHandle } from "../../components/ComposerEditor";
import { useThreadSettingsSheetPresentation } from "./use-thread-settings-sheet-presentation";

afterEach(() => {
  vi.restoreAllMocks();
});

it("recovers if the editor ref is missing on the presentation frame and opens once attached", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
    frames.push(cb);
    return frames.length;
  });

  const editorRef = createRef<ComposerEditorHandle>();
  const onPresent = vi.fn();
  let api!: ReturnType<typeof useThreadSettingsSheetPresentation>;

  function Harness() {
    api = useThreadSettingsSheetPresentation({ editorRef, onPresent });
    return null;
  }

  const root = createRoot(document.createElement("div"));
  await using _root = { [Symbol.asyncDispose]: async () => act(() => root.unmount()) };
  await act(async () => root.render(<Harness />));

  // First open with a null editor ref: must not present and must reset so later taps work.
  await act(async () => api.open());
  expect(frames).toHaveLength(1);
  await act(async () => frames.shift()!(16));
  expect(onPresent).not.toHaveBeenCalled();
  expect(api.isActive).toBe(false);
  expect(api.keepsComposerExpanded).toBe(false);

  // Once the editor ref attaches, tapping again opens the settings sheet.
  editorRef.current = {
    focus: vi.fn(),
    blur: vi.fn(),
    flushPendingInput: vi.fn(async () => {}),
    replaceRange: vi.fn(async () => ({ accepted: true })),
  } as unknown as ComposerEditorHandle;

  await act(async () => api.open());
  expect(frames).toHaveLength(1);
  await act(async () => frames.shift()!(32));
  expect(onPresent).toHaveBeenCalledOnce();
  expect(api.isVisible).toBe(true);
});
