import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../test/render";
// Preload the lazy StudioPage chunk before the test starts so Suspense resolves immediately.
import "./StudioPage";
import { StudioWorkspace, ThreadStudioSlot, ThreadStudioToolbar } from "./StudioWorkspace";

function Harness({
  visible,
  embedded,
  width = 900,
}: {
  visible: boolean;
  embedded: boolean;
  width?: number;
}) {
  return (
    <StudioWorkspace visible={visible}>
      <div style={{ width }}>
        <ThreadStudioToolbar />
      </div>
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

  // The title is the one way to the canvases, and in embedded mode it opens the shell dialog
  // outside the iframe rather than a sheet trapped inside the canvas.
  expect(screen.getByRole("button", { name: "Templates and saved" }).elements()).toEqual([]);
  await screen.getByRole("button", { name: /·/ }).click();
  await vi.waitFor(() => {
    expect(document.querySelector('[data-slot="dialog-popup"]')).not.toBeNull();
  });
  // Verify the dialog closes via the real Close button in the portal (outside the iframe).
  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  expect(doc().getElementById("sheet")!.hidden).toBe(true);
  // Narrow viewports must still expose inline actions inside the list (the desktop preview pane hides below md).
  await page.viewport(390, 844);
  const inlineAction = dialog.getByRole("button", { name: /Open now|Use template|Open/ }).first();
  await expect.element(inlineAction).toBeVisible();
  await page.viewport(1280, 720);
  await dialog.getByRole("button", { name: "Close" }).click();
  await vi.waitFor(() => {
    expect(document.querySelector('[data-slot="dialog-popup"]')).toBeNull();
  });

  // A narrow pane inside a wide window keeps the main actions, and the rest move to the menu.
  await screen.rerender(<Harness visible={false} embedded width={360} />);
  await expect.element(undoButton).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Add node" })).toBeInTheDocument();
  await screen.getByRole("button", { name: "Studio actions" }).click();
  await expect.element(screen.getByRole("menuitem", { name: "Undo" })).toBeInTheDocument();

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

async function openStudioPage() {
  const frame = await vi.waitFor(() => {
    const el = document.querySelector("iframe");
    expect(el?.contentDocument?.querySelector("#cards .card")).toBeTruthy();
    return el!;
  });
  const page = frame.contentDocument!;
  return {
    frame,
    page,
    click: (selector: string) => page.querySelector<HTMLElement>(selector)!.click(),
    resize: async (width: number) => {
      frame.style.setProperty("width", `${width}px`, "important");
      await vi.waitFor(() => expect(frame.contentWindow!.innerWidth).toBe(width));
    },
  };
}

it("keeps the results open when the drawer turns into a sheet and back", async () => {
  await using _screen = await render(<Harness visible embedded={false} />);
  const { page, click, resize } = await openStudioPage();
  const shown = () => ({
    drawer: !page.getElementById("side")!.hidden,
    sheet: !page.getElementById("sheet")!.hidden,
  });

  await resize(1280);
  click("#peek");
  expect(shown()).toEqual({ drawer: true, sheet: false });
  await resize(390);
  await vi.waitFor(() => expect(shown()).toEqual({ drawer: false, sheet: true }));
  expect(page.querySelector("#sheet #pane")).not.toBeNull();

  // Closed on the narrow page, one tap has to be enough to open them again.
  click("#sheet header button");
  expect(shown()).toEqual({ drawer: false, sheet: false });
  click("#peek");
  expect(shown()).toEqual({ drawer: false, sheet: true });
  await resize(1280);
  await vi.waitFor(() => expect(shown()).toEqual({ drawer: true, sheet: false }));
  click("#peek");
  expect(shown()).toEqual({ drawer: false, sheet: false });
});

it("previews and applies only a canvas that the search and the list still show", async () => {
  await using _screen = await render(<Harness visible embedded={false} />);
  const { page, click, resize } = await openStudioPage();
  const cards = () => page.querySelectorAll("#cards .card").length;
  const search = (text: string) => {
    const input = page.querySelector<HTMLInputElement>(".browse-top input")!;
    input.value = text;
    input.dispatchEvent(new Event("input"));
  };
  const template = "[data-key^='template:']";

  await resize(1280);
  const before = cards();
  click("#top .which");
  click(`${template} [data-part=look]`);
  expect(page.querySelector(".browse-pane .b.main")).not.toBeNull();
  search("no canvas has this name");
  expect(page.querySelector(".browse-pane .b.main, .browse-pane .picture")).toBeNull();
  search("");
  expect(page.querySelector(".browse-pane .picture")).not.toBeNull();
  click("#sheet header button");
  expect(cards()).toBe(before);

  // An edit that was not saved makes a replacement ask, in the preview of what would replace it.
  await resize(360);
  click("#tools .add");
  click("#sheet button.item");
  await vi.waitFor(() => expect(cards()).toBe(before + 1));
  click("#top .which");
  const asks = () => page.querySelectorAll(".browse-ask button").length;
  const saves = () => page.querySelectorAll(".browse-foot button").length;
  click(`${template} [data-part=open]`);
  expect([asks(), saves()]).toEqual([3, 0]);
  click(`${template} [data-part=look]`);
  expect([asks(), saves()]).toEqual([0, 1]);
  click(`${template} [data-part=open]`);
  search("no canvas has this name");
  expect([asks(), saves()]).toEqual([0, 1]);
  search("");
  expect([asks(), saves()]).toEqual([0, 1]);
  expect(cards()).toBe(before + 1);
});

it("repaints the open Studio in a new theme without reloading it or closing its sheet", async () => {
  await using _screen = await render(<Harness visible embedded={false} />);
  const { frame, page } = await openStudioPage();
  const painted = (token: string) => page.documentElement.style.getPropertyValue(token);
  page.querySelector<HTMLButtonElement>("#top .which")!.click();
  expect(page.getElementById("sheet")!.hidden).toBe(false);

  // The variables of the app come from here. The test above has no styles, so it sees every button.
  await import("../../index.css");
  const { applyThemePalette } = await import("../../themePalette");
  const dark = document.documentElement.classList.contains("dark");
  try {
    document.documentElement.classList.add("dark");
    applyThemePalette("grove", "dark");
    await vi.waitFor(() => expect(page.documentElement.style.colorScheme).toBe("dark"));
    const grove = painted("--background");
    let repaints = 0;
    page.addEventListener("studio-theme-change", () => (repaints += 1));
    applyThemePalette("ocean", "dark");
    await vi.waitFor(() => expect(painted("--background")).not.toBe(grove));
    expect(repaints).toBe(1);
    expect(frame.contentDocument).toBe(page);
    expect(page.getElementById("sheet")!.hidden).toBe(false);
  } finally {
    document.documentElement.classList.toggle("dark", dark);
    applyThemePalette("t3-code");
  }
});
