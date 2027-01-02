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
      <div style={{ width, height: 48 }}>
        <ThreadStudioToolbar />
      </div>
      {embedded ? (
        <div style={{ display: "flex", height: 440 }}>
          <ThreadStudioSlot place={{ feature: "sound" }} />
        </div>
      ) : null}
    </StudioWorkspace>
  );
}

it("keeps standalone /studio off the host toolbar and exposes desktop undo/redo when embedded", async () => {
  await page.viewport(1280, 720);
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

  // Add a real node via the bottom-left canvas action so the canvas records an undo step, then verify Undo/Redo round-trip.
  const cardsBefore = doc().querySelectorAll("#cards .card").length;
  const add = doc().querySelector<HTMLButtonElement>("#dock .dock-add")!;
  expect(add.getBoundingClientRect().width).toBeGreaterThan(0);
  expect(add.getBoundingClientRect().left).toBeLessThan(40);
  add.click();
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

  // Both panes stay mounted. No expanded graph or second action is needed in a row.
  await screen.getByRole("button", { name: /·/ }).click();
  const list = page.getByRole("complementary", { name: "Pipelines" });
  await expect.element(list).toBeVisible();
  expect(doc().getElementById("sheet")!.hidden).toBe(true);
  await page.viewport(390, 844);
  await vi.waitFor(() => {
    expect(frame.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(list.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      frame.getBoundingClientRect().left + 1,
    );
  });
  await expect.element(list.getByRole("button", { name: "Open now" })).not.toBeInTheDocument();
  await list.getByRole("button", { name: "Close", exact: true }).click();
  await expect.element(list).not.toBeInTheDocument();
  expect(document.querySelector("iframe")).toBe(frame);
  await page.viewport(1280, 720);

  // A narrow pane inside a wide window keeps the main actions, and the rest move to the menu.
  await screen.rerender(<Harness visible={false} embedded width={360} />);
  await expect.element(undoButton).not.toBeInTheDocument();
  expect(add.isConnected).toBe(true);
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

it("keeps the add-node search above scrolling results at phone and fold sizes", async () => {
  await using _screen = await render(<Harness visible={false} embedded />);
  const { frame, page: studio, click, resize } = await openStudioPage();
  const root = studio.documentElement;
  frame.style.setProperty("flex", "none", "important");
  root.style.setProperty("--t3-safe-bottom", "15px");
  for (const width of [858, 390]) {
    await resize(width);
    const height = width === 858 ? 446 : 720;
    frame.style.setProperty("height", height + "px", "important");
    await vi.waitFor(() => expect(root.clientHeight).toBe(height));
    click("#dock .dock-add");
    const sheet = studio.getElementById("sheet")!;
    const field = sheet.querySelector<HTMLInputElement>('input[type="search"]')!;
    const list = sheet.querySelector<HTMLElement>(".palette-list")!;
    expect(sheet.getBoundingClientRect().bottom).toBe(root.clientHeight);
    const searchBottom = field.getBoundingClientRect().bottom;
    list.scrollTop = 140;
    expect(list.scrollTop).toBeGreaterThan(0);
    expect(field.getBoundingClientRect().bottom).toBe(searchBottom);
    expect(list.getBoundingClientRect().top).toBeGreaterThan(searchBottom);
    expect(sheet.scrollWidth).toBe(sheet.clientWidth);
    // The mobile keyboard reduces the height available to the canvas.
    field.focus();
    const query = list.querySelector("strong")!.textContent ?? "";
    field.value = query;
    field.dispatchEvent(new Event("input"));
    expect(list.scrollTop).toBe(0);
    frame.style.setProperty("height", "275px", "important");
    await vi.waitFor(() => expect(root.clientHeight).toBe(275));
    await resize(width === 858 ? 390 : 858);
    await new Promise<void>((resolve) =>
      frame.contentWindow!.requestAnimationFrame(() => resolve()),
    );
    expect(sheet.hidden).toBe(false);
    expect(list.clientHeight).toBeGreaterThan(80);
    expect(studio.activeElement).toBe(field);
    expect(field.value).toBe(query);
    expect(list.querySelector("button.item")!.getBoundingClientRect().top).toBeGreaterThan(
      field.getBoundingClientRect().bottom,
    );
    click("#sheet header button");
  }
});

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
