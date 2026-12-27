import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
// Preload the lazy StudioPage chunk before the test starts so Suspense resolves immediately.
import "./StudioPage";
import { StudioWorkspace, ThreadStudioSlot, ThreadStudioToolbar } from "./StudioWorkspace";

function Harness({ visible, embedded }: { visible: boolean; embedded: boolean }) {
  return (
    <StudioWorkspace visible={visible}>
      <ThreadStudioToolbar />
      {embedded ? <ThreadStudioSlot place={{ feature: "sound" }} /> : null}
    </StudioWorkspace>
  );
}

it("keeps standalone /studio off the host toolbar and exposes desktop undo/redo when embedded", async () => {
  await using screen = await render(<Harness visible embedded={false} />);

  const frame = await vi.waitFor(() => {
    const el = document.querySelector("iframe");
    if (!el) throw new Error("iframe not mounted");
    return el;
  });

  // Wait for the real bundled Studio page to finish its handshake and render its standalone UI.
  await vi.waitFor(() => {
    const go = frame.contentDocument?.getElementById("go");
    expect(go).not.toBeNull();
  });

  const doc = () => frame.contentDocument!;
  const root = () => doc().documentElement;

  expect(root().classList.contains("thread")).toBe(false);
  expect(root().hasAttribute("data-toolbar")).toBe(false);
  expect(frame.contentWindow?.getComputedStyle(doc().getElementById("top")!).display).not.toBe(
    "none",
  );
  await expect.element(screen.getByRole("button", { name: "Undo" })).not.toBeInTheDocument();

  // Switching to embedded Thread Studio keeps the same iframe and transfers controls to the host toolbar.
  await screen.rerender(<Harness visible={false} embedded />);
  expect(document.querySelector("iframe")).toBe(frame);

  await vi.waitFor(() => {
    expect(root().classList.contains("thread")).toBe(true);
    expect(root().hasAttribute("data-toolbar")).toBe(true);
  });
  expect(frame.contentWindow?.getComputedStyle(doc().getElementById("top")!).display).toBe("none");

  const undoButton = screen.getByRole("button", { name: "Undo" });
  const redoButton = screen.getByRole("button", { name: "Redo" });
  await expect.element(undoButton).toBeDisabled();
  await expect.element(redoButton).toBeDisabled();

  // Add a real node via the host toolbar so the canvas records an undo step, then verify Undo/Redo round-trip.
  const cardsBefore = doc().querySelectorAll("#cards .card").length;
  await screen.getByRole("button", { name: "Add node" }).click();
  const firstCandidate = await vi.waitFor(() => {
    const button = doc().querySelector<HTMLButtonElement>("#sheet button.item");
    if (!button) throw new Error("add-node sheet item not rendered");
    return button;
  });
  firstCandidate.click();
  await vi.waitFor(() => {
    expect(doc().querySelectorAll("#cards .card").length).toBe(cardsBefore + 1);
  });
  await expect.element(undoButton).toBeEnabled();
  await expect.element(redoButton).toBeDisabled();

  await undoButton.click();
  await vi.waitFor(() => {
    expect(doc().querySelectorAll("#cards .card").length).toBe(cardsBefore);
  });
  await expect.element(redoButton).toBeEnabled();

  await redoButton.click();
  await vi.waitFor(() => {
    expect(doc().querySelectorAll("#cards .card").length).toBe(cardsBefore + 1);
  });
  await expect.element(undoButton).toBeEnabled();
  await expect.element(redoButton).toBeDisabled();

  // Switching back to standalone /studio restores the in-page controls and clears the host toolbar.
  await screen.rerender(<Harness visible embedded={false} />);
  expect(document.querySelector("iframe")).toBe(frame);

  await vi.waitFor(() => {
    expect(root().classList.contains("thread")).toBe(false);
    expect(root().hasAttribute("data-toolbar")).toBe(false);
  });
  expect(frame.contentWindow?.getComputedStyle(doc().getElementById("top")!).display).not.toBe(
    "none",
  );
  await expect.element(screen.getByRole("button", { name: "Undo" })).not.toBeInTheDocument();
});
