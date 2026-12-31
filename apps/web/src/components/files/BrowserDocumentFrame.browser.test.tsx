import {
  FILE_PREVIEW_SCROLL_SCRIPT,
  HTML_RENDER_ESCAPE_SCRIPT,
  HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT,
  HTML_RENDER_SELECTION_SCRIPT,
  injectHtmlRenderBootstrap,
  readFilePreviewScroll,
} from "@t3tools/shared/htmlRender";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { THREAD_PAGE_REACTIONS_SCRIPT, threadPageStateMessage } from "@t3tools/shared/threadPage";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { OwnerWindowContext } from "~/lib/ownerWindow";
import { render } from "../../../test/render";

import { HtmlRenderDialog } from "../chat/HtmlRenderDialog";
import { useHostedPromptLinkLanding } from "../promptLinks/HostedPromptLinkLanding";
import { BrowserDocumentFrame, HtmlRenderDocument } from "./BrowserDocumentFrame";
import { PreviewPositionKey } from "./previewPosition";

const links = vi.hoisted(() => ({
  openLink: vi.fn(async () => undefined),
  openChangeRequestLink: vi.fn(() => false),
  openIssueLink: vi.fn(() => true),
}));
vi.mock("~/browser/useOpenLink", () => ({ useOpenLink: () => links.openLink }));
vi.mock("~/lib/openPullRequestLink", () => ({
  useOpenChangeRequestLink: () => links.openChangeRequestLink,
}));
vi.mock("~/lib/openIssueLink", () => ({ useOpenIssueLink: () => links.openIssueLink }));
vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "ctrl+shift+u", command: "chat.citeSelection" },
    { key: "mod+shift+]", command: "thread.next" },
    { key: "mod+f", command: "preview.find", when: "previewFocus" },
    { key: "mod+f", command: "chat.find", when: "!previewFocus" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});

const sizeChanged = (height: number) => ({
  jsonrpc: "2.0",
  method: "ui/notifications/size-changed",
  params: { height },
});

const nextMessage = (data: string) =>
  new Promise<void>((resolve) => {
    const onMessage = (event: MessageEvent) => {
      if (event.data !== data) return;
      window.removeEventListener("message", onMessage);
      resolve();
    };
    window.addEventListener("message", onMessage);
  });

function HostedApp({ children }: { readonly children: ReactNode }) {
  return useHostedPromptLinkLanding(true) ?? children;
}

describe("HtmlRenderDocument", () => {
  it("offers the same selection toolbar for preview text as for replies", async () => {
    const html =
      injectHtmlRenderBootstrap(`<!doctype html><html><body style="margin:0;height:1500px"><span style="position:absolute;top:276px">Revenue</span><script>
      addEventListener("message", ({ data }) => {
        const shortcuts = data.params?.shortcuts;
        if (shortcuts) parent.postMessage({ canCite: shortcuts.some(({ key }) => key === "u") }, "*");
      });
    </script></body></html>`);
    let canCite: boolean | undefined;
    const listener = new AbortController();
    using _listener = { [Symbol.dispose]: () => listener.abort() };
    window.addEventListener("message", ({ data }) => (canCite = data?.canCite ?? canCite), {
      signal: listener.signal,
    });
    const src = URL.createObjectURL(
      new Blob([html, HTML_RENDER_SELECTION_SCRIPT], { type: "text/html" }),
    );
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const onCite = vi.fn(() => true);
    const onAskInSideChat = vi.fn(() => true);
    await using screen = await render(
      <div data-testid="scrollport" style={{ height: 300, overflowY: "auto" }}>
        <div className="relative" style={{ height: 1500 }}>
          <HtmlRenderDocument
            src={src}
            title="Chart"
            className="block size-full"
            onCite={onCite}
            onAskInSideChat={onAskInSideChat}
          />
        </div>
      </div>,
    );
    const revenue = page.frameLocator(screen.getByTitle("Chart")).getByText("Revenue");
    await revenue.dblClick();
    const cite = screen.getByRole("button", { name: "Cite selection in composer" });
    // The page forwards the Cite shortcut only once it has heard of it, which can be after the menu shows.
    const selectRevenue = async () => {
      await vi.waitFor(() => expect(canCite).toBe(false));
      await revenue.dblClick();
      await expect.element(cite).toBeVisible();
      await vi.waitFor(() => expect(canCite).toBe(true));
    };
    await expect.element(cite).toBeVisible();
    const menu = screen.getByRole("toolbar", { name: "Selection actions" });
    expect(menu.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
      screen.getByTestId("scrollport").element().getBoundingClientRect().bottom,
    );
    await menu.getByRole("button", { name: "Ask in side chat" }).click();
    expect(onAskInSideChat).toHaveBeenCalledWith("Revenue");
    expect(onCite).not.toHaveBeenCalled();
    await expect.element(menu).not.toBeInTheDocument();
    await revenue.click();
    await revenue.dblClick();
    await expect.element(cite).toBeVisible();
    await userEvent.keyboard("{Tab}");
    await expect.element(cite).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onCite).toHaveBeenCalledWith("Revenue", undefined);
    await expect.element(cite).not.toBeInTheDocument();

    await selectRevenue();
    const chord = { modifiers: 10, key: "U", code: "KeyU", windowsVirtualKeyCode: 85 };
    await cdp().send("Input.dispatchKeyEvent", { ...chord, type: "rawKeyDown" });
    await expect.element(menu).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await cdp().send("Input.dispatchKeyEvent", { ...chord, type: "keyUp" });
    expect(onCite).toHaveBeenCalledTimes(1);

    await revenue.click();
    await selectRevenue();
    await cdp().send("Input.dispatchKeyEvent", { ...chord, type: "rawKeyDown" });
    await expect.element(menu).toHaveFocus();
    await cdp().send("Input.dispatchKeyEvent", { ...chord, type: "keyUp" });
    await vi.waitFor(() => expect(onCite).toHaveBeenCalledTimes(2));
    await expect.element(cite).not.toBeInTheDocument();

    await selectRevenue();
    await userEvent.keyboard("{Control>}{Shift>}{u>}");
    await expect.element(menu).toHaveFocus();
    await userEvent.keyboard("{/Shift}{/Control}");
    expect(onCite).toHaveBeenCalledTimes(2);
    await userEvent.keyboard("{/u}");
    await vi.waitFor(() => expect(onCite).toHaveBeenCalledTimes(3));
  });

  it("closes the selection toolbar of an inline preview on Escape", async () => {
    const html = injectHtmlRenderBootstrap(`<!doctype html><html><body><span>Revenue</span><script>
      addEventListener("keydown", ({ key }) => parent.postMessage({ pressed: key }, "*"));
    </script></body></html>`);
    const pressed = vi.fn();
    const listener = new AbortController();
    using _listener = { [Symbol.dispose]: () => listener.abort() };
    window.addEventListener("message", ({ data }) => data?.pressed && pressed(data.pressed), {
      signal: listener.signal,
    });
    const src = URL.createObjectURL(
      new Blob([html, HTML_RENDER_SELECTION_SCRIPT], { type: "text/html" }),
    );
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    await using screen = await render(
      <HtmlRenderDocument src={src} title="Chart" onCite={() => true} />,
    );
    await page.frameLocator(screen.getByTitle("Chart")).getByText("Revenue").dblClick();
    const cite = screen.getByRole("button", { name: "Cite selection in composer" });
    await expect.element(cite).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(pressed).toHaveBeenCalledWith("Escape"));
    await expect.element(cite).not.toBeInTheDocument();
  });

  it("closes the selection toolbar when the preview scrolls while the toolbar has focus", async () => {
    const html = injectHtmlRenderBootstrap(
      `<!doctype html><html><body style="margin:0;height:3000px"><span style="position:absolute;top:100px">Revenue</span><script>
        addEventListener("message", ({ data }) => data === "scroll" && scrollBy(0, 40));
        addEventListener("scroll", () => parent.postMessage({ scrolledTo: scrollY }, "*"));
      </script></body></html>`,
    );
    const scrolled = vi.fn();
    const listener = new AbortController();
    using _listener = { [Symbol.dispose]: () => listener.abort() };
    window.addEventListener("message", ({ data }) => data?.scrolledTo && scrolled(), {
      signal: listener.signal,
    });
    const src = URL.createObjectURL(
      new Blob([html, HTML_RENDER_SELECTION_SCRIPT], { type: "text/html" }),
    );
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    await using screen = await render(
      <div style={{ height: 300 }}>
        <HtmlRenderDocument src={src} title="Chart" onCite={() => true} />
      </div>,
    );
    const frame = screen.getByTitle("Chart");
    await page.frameLocator(frame).getByText("Revenue").dblClick();
    const cite = screen.getByRole("button", { name: "Cite selection in composer" });
    await expect.element(cite).toBeVisible();
    await userEvent.tab();
    await expect.element(cite).toHaveFocus();
    (frame.element() as HTMLIFrameElement).contentWindow?.postMessage("scroll", "*");
    await vi.waitFor(() => expect(scrolled).toHaveBeenCalled());
    await expect.element(cite).not.toBeInTheDocument();
  });

  it("focuses the fullscreen document and closes on an unhandled Escape", async () => {
    const reported = vi.fn();
    const listener = new AbortController();
    using _listener = { [Symbol.dispose]: () => listener.abort() };
    window.addEventListener("message", (event) => reported(event.data), {
      signal: listener.signal,
    });
    const html =
      injectHtmlRenderBootstrap(`<!doctype html><html><body><script>
      parent.postMessage("Preview loaded", "*");
      document.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || document.body.dataset.escaped) return;
        event.preventDefault();
        document.body.dataset.escaped = "true";
        parent.postMessage("Preview handled Escape", "*");
      });
    </script></body></html>`) + HTML_RENDER_ESCAPE_SCRIPT;
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const onClose = vi.fn();
    await using _screen = await render(
      <HtmlRenderDialog
        src={src}
        htmlRender={{ attachmentId: "report", title: "Report", height: 300 }}
        onClose={onClose}
      />,
    );

    const frame = page.getByRole("dialog").getByTitle("Report");
    await vi.waitFor(() => expect(reported).toHaveBeenCalledWith("Preview loaded"));
    await expect.element(frame).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(reported).toHaveBeenCalledWith("Preview handled Escape"));
    expect(onClose).not.toHaveBeenCalled();

    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it("reports the rounded-up height at each frame width and ignores other windows", async () => {
    using pageUrl = (() => {
      const page = injectHtmlRenderBootstrap(
        '<!doctype html><html style="width:250px;height:600.4px"><body></body></html>',
      );
      const url = URL.createObjectURL(new Blob([page], { type: "text/html" }));
      return { url, [Symbol.dispose]: () => URL.revokeObjectURL(url) };
    })();
    const onContentHeight = vi.fn();
    await using screen = await render(
      <HtmlRenderDocument src={pageUrl.url} title="Report" onContentHeight={onContentHeight} />,
    );

    const frame = screen.getByTitle("Report").element() as HTMLIFrameElement;
    await vi.waitFor(() =>
      expect(onContentHeight).toHaveBeenCalledWith(601, { width: frame.clientWidth, height: 601 }),
    );

    const nextWidth = frame.clientWidth + 100;
    frame.style.width = `${nextWidth}px`;
    await vi.waitFor(() =>
      expect(onContentHeight).toHaveBeenCalledWith(601, { width: nextWidth, height: 601 }),
    );

    // Listeners run in registration order, so once this one sees the message the frame's has too.
    const delivered = new Promise<void>((resolve) =>
      window.addEventListener("message", () => resolve(), { once: true }),
    );
    window.postMessage(sizeChanged(999), "*");
    await delivered;
    expect(onContentHeight).toHaveBeenCalledTimes(2);
  });

  it("opens a clicked issue link beside the thread, as chat Markdown does", async () => {
    const issueUrl = "https://github.com/pingdotgg/t3code/issues/41939";
    const html = injectHtmlRenderBootstrap(
      `<!doctype html><html><body><a href="${issueUrl}">Issue #41939</a></body></html>`,
    );
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const threadRef = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("thread"));
    await using screen = await render(
      <HtmlRenderDocument src={src} title="Links" threadRef={threadRef} />,
    );

    await page.frameLocator(screen.getByTitle("Links")).getByRole("link").click();

    // The frame tries the pull request handler first, then settles the click in the same call.
    await vi.waitFor(() => expect(links.openChangeRequestLink).toHaveBeenCalled());
    expect(links.openLink).not.toHaveBeenCalled();
    expect(links.openIssueLink).toHaveBeenCalledWith(
      expect.anything(),
      issueUrl,
      threadRef.environmentId,
    );
  });

  it("opens a clicked thread link in the app instead of a browser", async () => {
    const html = injectHtmlRenderBootstrap(
      `<!doctype html><html><body><a href="t3-thread://v2/local/thread-2">Other thread</a></body></html>`,
    );
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const threadRef = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("thread"));
    await using screen = await render(
      <HtmlRenderDocument src={src} title="Threads" threadRef={threadRef} />,
    );

    await page.frameLocator(screen.getByTitle("Threads")).getByRole("link").click();

    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/local/thread-2"));
    expect(links.openLink).not.toHaveBeenCalled();
    expect(links.openIssueLink).not.toHaveBeenCalled();
  });

  it.each([
    {
      page: "a new page",
      wrap: injectHtmlRenderBootstrap,
      href: "https://app.t3.codes/new",
      path: "/new",
    },
    {
      page: "a new page that also gets the thread page script",
      wrap: (html: string) => injectHtmlRenderBootstrap(html) + THREAD_PAGE_REACTIONS_SCRIPT,
      href: "t3code://threads/local/thread-2",
      path: "/local/thread-2",
    },
    {
      page: "a page published before app links were handed over",
      wrap: (html: string) => html + THREAD_PAGE_REACTIONS_SCRIPT,
      href: "t3code://new",
      path: "/new",
    },
    {
      page: "an old page with the phone app's own script",
      wrap: (html: string) =>
        `${html}<script>window.ReactNativeWebView = { postMessage: (data) => parent.postMessage(JSON.parse(data), "*") };${HTML_RENDER_NATIVE_OPEN_IMAGE_SCRIPT}</script>`,
      href: "t3code-plus://new",
      path: "/new",
    },
  ])("opens a prompt link once in the app from $page", async ({ wrap, href, path }) => {
    links.openLink.mockClear();
    const query = "?prompt=%D7%A9%D7%9C%D7%95%D7%9D%20a%2Bb+c%26d%20%22q%22&model=5";
    const html = wrap(
      `<!doctype html><html><body><a target="_blank" href="${href}${query.replaceAll("&", "&amp;")}"><b>Fix <i>it</i></b></a><script>
        document.addEventListener("click", () => parent.postMessage("click over", "*"));
      </script></body></html>`,
    );
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    await using screen = await render(<HtmlRenderDocument src={src} title="Prompts" />);
    const history = screen.router!.history;
    using push = vi.spyOn(history, "push");
    const over = nextMessage("click over");

    await page.frameLocator(screen.getByTitle("Prompts")).getByText("it", { exact: true }).click();

    // The page sends this after every message of the click itself.
    await over;
    expect(push).toHaveBeenCalledOnce();
    expect(history.location.href).toBe(`${path}${query}`);
    expect(history.location.state.internalPromptLink).toBe(true);
    expect(links.openLink).not.toHaveBeenCalled();
  });

  it("offers the desktop app only for a prompt link from outside the hosted app", async () => {
    vi.stubEnv("VITE_HTTP_URL", "");
    vi.stubEnv("VITE_WS_URL", "");
    vi.stubEnv("VITE_HOSTED_APP_CHANNEL", "latest");
    using _env = { [Symbol.dispose]: () => vi.unstubAllEnvs() };
    const html = injectHtmlRenderBootstrap(
      `<!doctype html><html><body><a href="t3code://new?prompt=Fix%20it">Fix</a></body></html>`,
    );
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    await using screen = await render(
      <HostedApp>
        <HtmlRenderDocument src={src} title="Prompts" />
      </HostedApp>,
    );
    const { history } = screen.router!;

    await page.frameLocator(screen.getByTitle("Prompts")).getByRole("link").click();
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/new"));
    await expect.element(screen.getByTitle("Prompts")).toBeVisible();

    history.push("/new?prompt=Fix%20it");
    await expect.element(screen.getByText("Open in desktop app")).toBeVisible();
  });

  it("ignores a prompt link the reader did not click", async () => {
    const html = injectHtmlRenderBootstrap(`<!doctype html><html><body>
      <a id="link" href="t3code://new?prompt=x">Run</a><script>
      document.getElementById("link").click();
      parent.postMessage({ jsonrpc: "2.0", id: "1", method: "ui/open-link", params: { url: "t3code://new?prompt=x" } }, "*");
      parent.postMessage("sent", "*");
    </script></body></html>`);
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const sent = nextMessage("sent");
    await using screen = await render(<HtmlRenderDocument src={src} title="Prompts" />);
    await sent;
    expect(screen.router!.history.location.href).toBe("/");
  });

  it("cancels a clicked thread link so the frame does not navigate away from the report", async () => {
    const html = injectHtmlRenderBootstrap(`<!doctype html><html><body>
      <a href="t3-thread://v2/environment/thread">Open owner</a>
      <script>
        document.addEventListener("click", (event) => {
          parent.postMessage({ linkClick: true, cancelled: event.defaultPrevented }, "*");
        });
      </script>
    </body></html>`);
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const reported = vi.fn();
    const listener = new AbortController();
    using _listener = { [Symbol.dispose]: () => listener.abort() };
    window.addEventListener(
      "message",
      (event) => {
        if (event.data?.linkClick) reported(event.data.cancelled);
      },
      { signal: listener.signal },
    );
    await using screen = await render(<HtmlRenderDocument src={src} title="Report" />);

    await page.frameLocator(screen.getByTitle("Report")).getByRole("link").click();

    await vi.waitFor(() => expect(reported).toHaveBeenCalled());
    expect(reported).toHaveBeenCalledWith(true);
  });

  it("forwards Ctrl+Shift+] typed as } on a Japanese keyboard", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const html = injectHtmlRenderBootstrap(`<!doctype html><html><body><p>Loading</p><script>
      addEventListener("message", (event) => {
        if (event.data?.params?.shortcuts) document.querySelector("p").textContent = "Ready";
      });
    </script></body></html>`);
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const forwarded = vi.fn();
    await using screen = await render(<HtmlRenderDocument src={src} title="Keys" />);
    const frame = screen.getByTitle("Keys");
    (frame.element() as HTMLIFrameElement).addEventListener("keydown", (event) =>
      forwarded(event.key),
    );

    await page.frameLocator(frame).getByText("Ready").click();
    // JIS types "}" on the Backslash key with Shift; ctrl (2) + shift (8).
    for (const type of ["rawKeyDown", "keyUp"] as const) {
      await cdp().send("Input.dispatchKeyEvent", {
        type,
        modifiers: 10,
        key: "}",
        code: "Backslash",
        windowsVirtualKeyCode: 221,
      });
    }

    await vi.waitFor(() => expect(forwarded).toHaveBeenCalledWith("}"));
  });

  it("forwards Ctrl+F from a focused HTML render inside a thread pop-out", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const html = injectHtmlRenderBootstrap(`<!doctype html><html><body><p>Ready</p><script>
      addEventListener("message", (event) => {
        if (event.data?.params?.shortcuts) parent.postMessage("shortcuts-received", "*");
      });
    </script></body></html>`);
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const popout = document.createElement("iframe");
    popout.title = "Pop-out";
    popout.style.cssText = "width: 400px; height: 300px; border: 0;";
    document.body.append(popout);
    using _popout = { [Symbol.dispose]: () => popout.remove() };
    const popoutWindow = popout.contentWindow;
    if (popoutWindow === null) throw new Error("expected pop-out iframe window");
    const receivedShortcuts = vi.fn();
    const onPopoutMessage = (event: MessageEvent) => {
      if (event.data === "shortcuts-received") receivedShortcuts();
    };
    popoutWindow.addEventListener("message", onPopoutMessage);
    using _listener = {
      [Symbol.dispose]: () => popoutWindow.removeEventListener("message", onPopoutMessage),
    };
    const forwarded = vi.fn();
    await using _screen = await render(
      createPortal(
        <OwnerWindowContext value={popoutWindow}>
          <HtmlRenderDocument src={src} title="Pop-out keys" />
        </OwnerWindowContext>,
        popoutWindow.document.body,
      ),
    );
    const renderFrame = popoutWindow.document.querySelector<HTMLIFrameElement>(
      'iframe[title="Pop-out keys"]',
    );
    if (renderFrame === null) throw new Error("expected HTML render iframe");
    renderFrame.addEventListener("keydown", (event) => forwarded(event.key));

    await vi.waitFor(() => expect(receivedShortcuts).toHaveBeenCalled());
    const outer = window.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const popoutBox = popout.getBoundingClientRect();
    const renderBox = renderFrame.getBoundingClientRect();
    const clickX = outer.left + popoutBox.left + renderBox.left + 20;
    const clickY = outer.top + popoutBox.top + renderBox.top + 20;
    for (const type of ["mousePressed", "mouseReleased"] as const) {
      await cdp().send("Input.dispatchMouseEvent", {
        type,
        x: clickX,
        y: clickY,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      });
    }
    await vi.waitFor(() => expect(popoutWindow.document.activeElement).toBe(renderFrame));
    // Ctrl (2); as by default, mod+f is bound to both chat.find and preview.find.
    for (const type of ["rawKeyDown", "keyUp"] as const) {
      await cdp().send("Input.dispatchKeyEvent", {
        type,
        modifiers: 2,
        key: "f",
        code: "KeyF",
        windowsVirtualKeyCode: 70,
      });
    }

    await vi.waitFor(() => expect(forwarded).toHaveBeenCalledWith("f"));
  });

  it("opens the visible image beneath opacity-zero stacked images", async () => {
    const swatch = (color: string) =>
      `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="${color}"/></svg>`)}`;
    const html = injectHtmlRenderBootstrap(`<!doctype html><html><head><style>
      .stage { position: relative; width: 80px; height: 80px; }
      .stage > img, .stage > div { position: absolute; inset: 0; width: 80px; height: 80px; }
      .slide { opacity: 0; }
      .slide.on { opacity: 1; }
      .slide img { width: 80px; height: 80px; }
    </style></head><body>
      <div id="wrapped" class="stage">
        <div class="slide on"><img alt="Riviera" src="${swatch("#1b7a8c")}"></div>
        <div class="slide"><img alt="Hidden" src="${swatch("#333333")}"></div>
      </div>
      <div id="mutating" class="stage">
        <img alt="Underneath" src="${swatch("#2d6a4f")}">
        <img id="fader" alt="Top" src="${swatch("#d97706")}">
      </div>
      <script>
        document.getElementById("fader").addEventListener("click", (event) => {
          event.currentTarget.style.opacity = "0";
        });
      </script>
    </body></html>`);
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    await using screen = await render(
      <HtmlRenderDocument src={src} title="Gallery" className="h-72 w-60" />,
    );

    const frame = page.frameLocator(screen.getByTitle("Gallery"));
    await frame.getByAltText("Hidden").click();
    await expect
      .element(page.getByRole("dialog").getByRole("img", { name: "Riviera" }))
      .toBeVisible();
    await page.getByRole("button", { name: "Close image preview" }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();

    await frame.getByAltText("Top").click();
    await expect.element(page.getByRole("dialog").getByRole("img", { name: "Top" })).toBeVisible();
  });

  it("leaves images the page zooms in place to the page", async () => {
    const swatch = (color: string) =>
      `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="${color}"/></svg>`)}`;
    const html = injectHtmlRenderBootstrap(`<!doctype html><html><head><style>
      img { display: block; width: 40px; height: 40px; }
      #eased { transition: transform 1s 200ms; }
      #eased.zoomed { transform: scale(2); }
      #faded { transition: filter 1s; }
      #faded.selected { filter: brightness(0.5); }
    </style></head><body>
      <img id="resized" alt="Resized" src="${swatch("#1b7a8c")}">
      <img id="eased" alt="Eased" src="${swatch("#d97706")}">
      <img id="faded" alt="Faded" src="${swatch("#2d6a4f")}">
      <script>
        document.getElementById("resized").addEventListener("click", (event) => {
          event.currentTarget.style.width = "80px";
          parent.postMessage("zoomed resized", "*");
        });
        document.getElementById("eased").addEventListener("click", (event) => {
          event.currentTarget.classList.add("zoomed");
          parent.postMessage("zoomed eased", "*");
        });
        document.getElementById("faded").addEventListener("click", (event) => {
          event.currentTarget.classList.add("selected");
        });
      </script>
    </body></html>`);
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const reported = vi.fn();
    const listener = new AbortController();
    using _listener = { [Symbol.dispose]: () => listener.abort() };
    window.addEventListener("message", (event) => reported(event.data), {
      signal: listener.signal,
    });
    await using screen = await render(
      <HtmlRenderDocument src={src} title="Zoom" className="h-72 w-60" />,
    );

    const frame = page.frameLocator(screen.getByTitle("Zoom"));
    await frame.getByAltText("Resized").click();
    await vi.waitFor(() => expect(reported).toHaveBeenCalledWith("zoomed resized"));
    await frame.getByAltText("Eased").click();
    await vi.waitFor(() => expect(reported).toHaveBeenCalledWith("zoomed eased"));
    await frame.getByAltText("Faded").click();
    await expect
      .element(page.getByRole("dialog").getByRole("img", { name: "Faded" }))
      .toBeVisible();
  });
});

const scrollIntoViewPage = injectHtmlRenderBootstrap(`<!doctype html><html><head><style>
  .fill { height: 1400px; }
  .panel { height: 200px; overflow: auto; }
  .card { height: 100px; overflow: hidden; }
  .gap { height: 600px; }
  .card .gap { height: 300px; }
</style></head><body>
  <nav id="top">Index</nav>
  <div class="fill"></div>
  <div class="panel" id="panel"><div class="gap"></div>
    <div class="card" id="card"><div class="gap"></div><p id="deep">Deep</p></div>
  </div>
<script>
  addEventListener("message", function(event) {
    if (event.data?.type !== "scroll-into-view") return;
    document.getElementById(event.data.id).scrollIntoView({ block: "nearest" });
    parent.postMessage({
      type: "scrolled",
      id: event.data.id,
      card: document.getElementById("card").scrollTop,
      panel: document.getElementById("panel").scrollTop,
      page: document.scrollingElement.scrollTop,
    }, "*");
  });
</script></body></html>`);

// Inline chat frames are fitted and contained; the expanded view keeps native scrolling, since
// its dialog scroller is how the page's own navigation reaches a section.
it.each([{ name: "a fitted inline frame", containScroll: true, fitted: true }])(
  "scrolls only what it should when a page script scrolls into view in $name",
  async (frameCase) => {
    const src = URL.createObjectURL(new Blob([scrollIntoViewPage], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const scroller = document.createElement("div");
    scroller.style.cssText = "height: 400px; overflow: auto; width: 728px;";
    const scrolled = vi.fn();
    const messages = new AbortController();
    using _messages = { [Symbol.dispose]: () => messages.abort() };
    window.addEventListener(
      "message",
      (event) => {
        if (event.data?.type === "scrolled") scrolled(event.data);
      },
      { signal: messages.signal },
    );
    const contentHeight = vi.fn((height: number) => {
      if (frameCase.fitted) scroller.style.setProperty("--content-height", `${height}px`);
    });
    await using screen = await render(
      <>
        <style>{`iframe[title="Index"] {
        display: block; width: 100%; height: var(--content-height, 300px); border: 0;
      }`}</style>
        <div style={{ height: 600 }} />
        <HtmlRenderDocument
          src={src}
          title="Index"
          containScroll={frameCase.containScroll}
          onContentHeight={contentHeight}
        />
        <div style={{ height: 100 }} />
      </>,
      { container: scroller },
    );

    const frame = screen.getByTitle("Index").element() as HTMLIFrameElement;
    await vi.waitFor(() => expect(contentHeight).toHaveBeenCalled());
    if (frameCase.fitted) {
      await vi.waitFor(() => expect(frame.getBoundingClientRect().height).toBeGreaterThan(1400));
    }
    scroller.scrollTop = scroller.scrollHeight;
    const scrollTop = scroller.scrollTop;

    frame.contentWindow?.postMessage({ type: "scroll-into-view", id: "deep" }, "*");
    await vi.waitFor(() =>
      expect(scrolled).toHaveBeenCalledWith(expect.objectContaining({ id: "deep" })),
    );
    const deep = scrolled.mock.lastCall?.[0];
    // Every scroller inside the page moves, as the browser would: the clipped card, its panel,
    // and in a capped frame the page itself.
    expect(deep.card).toBeGreaterThan(0);
    expect(deep.panel).toBeGreaterThan(0);
    if (!frameCase.fitted) expect(deep.page).toBeGreaterThan(0);
    expect(scroller.scrollTop).toBe(scrollTop);

    frame.contentWindow?.postMessage({ type: "scroll-into-view", id: "top" }, "*");
    await vi.waitFor(() =>
      expect(scrolled).toHaveBeenCalledWith(expect.objectContaining({ id: "top" })),
    );
    if (frameCase.containScroll) expect(scroller.scrollTop).toBe(scrollTop);
    else expect(scroller.scrollTop).toBeLessThan(scrollTop);
  },
);

// What the page is like now, asked of its own script: the sandbox keeps everyone else out.
const VIEW_PROBE = `<script>
  addEventListener("message", ({ data }) => {
    if (data?.type === "scroll") {
      scrollTo(data.x, data.y);
      document.getElementById('list')?.scrollTo(0, data.list);
    }
    if (data?.type === "grow") growing.style.height = data.height + "px";
    if (data?.type) parent.postMessage({ probed: data.type, view: {
      x: scrollX, y: scrollY, list: document.getElementById('list')?.scrollTop ?? 0,
      open: [...document.querySelectorAll("details")].map(({ open }) => open),
      fields: [...document.querySelectorAll("input")].map((field) =>
        field.type === "radio" || field.type === "checkbox" ? field.checked : field.value),
      rows: [...document.querySelectorAll("#list li:not([hidden])")].map((row) => row.id),
      panel: document.querySelector("section:not([hidden])")?.id,
      step: window.step,
    } }, "*");
  });
</script>`;

const viewPage = `<!doctype html><html dir="rtl"><head><style>
  #wide { width: 3000px; height: 3000px; }
  #list { height: 100px; width: 200px; overflow: auto; }
  #list li { height: 60px; width: 900px; }
</style></head><body>
  <input id="search" type="search" aria-label="Search">
  <input type="password" aria-label="Key"><input autocomplete="one-time-code" aria-label="Code">
  <button role="tab" aria-selected="true" data-tab="one">One</button>
  <button role="tab" aria-selected="false" data-tab="two">Two</button>
  <section id="one">First</section><section id="two" hidden>Second</section>
  <button id="next" onclick="step += 1">Next step</button>
  <details><summary>More</summary><ul id="list">
    ${Array.from({ length: 20 }, (_, row) => `<li id="row-${row}">Row</li>`).join("")}
  </ul></details>
  <div data-t3-item="q1"><label><input type="radio" name="q1">Yes</label>
    <label><input aria-label="Reason"></label></div>
  <div id="wide"></div>
<script>
  var step = 1;
  t3PageState = { capture: () => ({ step }), restore: (state) => { step = state.step; } };
  search.oninput = () => {
    for (const row of document.querySelectorAll("li"))
      row.hidden = search.value !== "" && !row.id.endsWith(search.value);
  };
  for (const tab of document.querySelectorAll("[role=tab]")) tab.onclick = () => {
    for (const other of document.querySelectorAll("[role=tab]")) {
      other.setAttribute("aria-selected", String(other === tab));
      document.getElementById(other.dataset.tab).hidden = other !== tab;
    }
  };
</script>${VIEW_PROBE}${THREAD_PAGE_REACTIONS_SCRIPT}</body></html>`;

const growingPage = `<!doctype html><html><body><p>Top</p><div id="growing"></div>
  ${VIEW_PROBE}${THREAD_PAGE_REACTIONS_SCRIPT}</body></html>`;

const helpfulPage = `<!doctype html><html><body>
  <button onclick="navigator.clipboard.writeText('Shipped').then(() => { notes.textContent = 'Copied'; })">Copy</button>
  <a id="notes" href="file:///C:/work/notes.md#L3">Notes</a>
  <script>addEventListener("load", () => notes.click());</script>
  ${VIEW_PROBE}${THREAD_PAGE_REACTIONS_SCRIPT}</body></html>`;

describe("a thread page's view", () => {
  /** Shows a page the way the thread panel does: each opening mints another address. */
  function setup(threadId: string, html: string, view: Window = window) {
    const stack = new DisposableStack();
    const threadRef = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make(threadId));
    const onRequest = vi.fn();
    const onOpenFile = vi.fn();
    const messages: Array<any> = [];
    const onMessage = (event: MessageEvent) => messages.push(event.data);
    view.addEventListener("message", onMessage);
    stack.defer(() => view.removeEventListener("message", onMessage));
    const open = (fileRevision: string) => {
      const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
      stack.defer(() => URL.revokeObjectURL(src));
      return (
        <HtmlRenderDocument
          key={src}
          src={src}
          title="Page"
          className="h-75 w-100"
          threadRef={threadRef}
          threadPage={{
            state: null,
            onRequest,
            onOpenFile,
            page: { threadRef, fileRevision },
          }}
        />
      );
    };
    const frame = () => view.document.querySelector<HTMLIFrameElement>('iframe[title="Page"]')!;
    const ask = async (message: { type: string; [key: string]: unknown }) => {
      messages.length = 0;
      return vi.waitFor(() => {
        // Again each time, since a page that is still loading does not hear it.
        frame().contentWindow?.postMessage(message, "*");
        const probe = messages.find((data) => data?.probed === message.type);
        if (probe === undefined) throw new Error("the page has not answered yet");
        return probe.view;
      });
    };
    /** Resolves with the last view the page saved. */
    const saved = (matches: (snapshot: any) => boolean) =>
      vi.waitFor(() => {
        const last = messages.findLast((data) => data?.method === "t3/thread-page/view-save");
        expect(matches(last?.params.snapshot ?? {})).toBe(true);
        return last.params.snapshot;
      });
    return {
      open,
      frame,
      ask,
      saved,
      onRequest,
      onOpenFile,
      [Symbol.dispose]: () => stack.dispose(),
    };
  }
  const answered = {
    items: [
      {
        itemId: "q1",
        answer: "Yes",
        emoji: [],
        comments: [],
        thinking: false,
        failed: false,
        pending: false,
      },
    ],
    patches: [],
    pending: 0,
    sendFailed: false,
    awaiting: false,
    revision: "1",
  } satisfies Parameters<typeof threadPageStateMessage>[0];

  it("comes back as the reader left it, and leaves the answers alone", async () => {
    using view = setup("view-all", viewPage);
    await using screen = await render(view.open("r1"));
    const inPage = page.frameLocator(screen.getByTitle("Page"));
    await inPage.getByText("More").click();
    await inPage.getByRole("tab", { name: "Two" }).click();
    await inPage.getByRole("button", { name: "Next step" }).click();
    await inPage.getByLabelText("Key").fill("hunter2");
    await inPage.getByLabelText("Code").fill("123456");
    await inPage.getByLabelText("Reason").fill("a private answer");
    await inPage.getByLabelText("Search").fill("1");
    await view.ask({ type: "scroll", x: -700, y: 900, list: 15 });
    const snapshot = await view.saved(
      ({ scroll, containers }) => scroll?.y === 900 && containers.length === 1,
    );
    expect(JSON.stringify(snapshot)).not.toMatch(/hunter2|123456|private answer|q1/);
    view.onRequest.mockClear();

    // Another thread, then this one again.
    await screen.rerender(<p>Elsewhere</p>);
    await screen.rerender(view.open("r1"));
    await view.ask({ type: "look" });
    view.frame().contentWindow?.postMessage(threadPageStateMessage(answered), "*");
    const expected = {
      x: -700,
      y: 900,
      list: 15,
      open: [true],
      fields: ["1", "", "", true, ""],
      rows: ["row-1", "row-11"],
      panel: "two",
      step: 2,
    };
    await vi.waitFor(async () => expect(await view.ask({ type: "look" })).toEqual(expected));
    // The overview hides the page without closing it.
    screen.container.hidden = true;
    await view.ask({ type: "look" });
    screen.container.hidden = false;
    await vi.waitFor(async () => expect(await view.ask({ type: "look" })).toEqual(expected));

    // The agent rewrote the page: a position in it may be something else by now.
    await screen.rerender(view.open("r2"));
    await vi.waitFor(async () =>
      expect(await view.ask({ type: "look" })).toMatchObject({
        x: -700,
        y: 900,
        open: [false],
        fields: ["", "", "", false, ""],
        panel: "one",
        step: 1,
      }),
    );
    // None of it may look like a reader who presses or answers something.
    const types = view.onRequest.mock.calls.map(([{ type }]) => type);
    expect(types.filter((type) => type !== "ready" && type !== "place")).toEqual([]);
  });

  it("copies text and opens a file where the reader presses, and never by itself", async () => {
    using view = setup("view-helpful", helpfulPage);
    await using screen = await render(view.open("r1"));
    const inPage = page.frameLocator(screen.getByTitle("Page"));
    await inPage.getByRole("button", { name: "Copy" }).click();
    // The page renames its link once the browser says that the text was copied.
    await inPage.getByRole("link", { name: "Copied" }).click();
    await vi.waitFor(() => expect(view.onOpenFile).toHaveBeenCalled());
    expect(view.onOpenFile.mock.calls).toEqual([["file:///C:/work/notes.md#L3"]]);
  });

  it("waits for a page that grows late, until the reader moves on by themselves", async () => {
    using view = setup("view-late", growingPage);
    await using screen = await render(view.open("r1"));
    await view.ask({ type: "grow", height: 5000 });
    // Saved at the first step, so leaving at once loses nothing.
    view.frame().contentWindow?.postMessage({ type: "scroll", x: 0, y: 2400 }, "*");
    await view.saved(({ scroll }) => scroll?.y === 2400);

    await screen.rerender(view.open("r1"));
    expect((await view.ask({ type: "look" })).y).toBe(0);
    await view.ask({ type: "grow", height: 5000 });
    await vi.waitFor(async () => expect((await view.ask({ type: "look" })).y).toBe(2400));

    await screen.rerender(view.open("r1"));
    await page.frameLocator(screen.getByTitle("Page")).getByText("Top").click();
    await view.ask({ type: "grow", height: 5000 });
    await view.ask({ type: "grow", height: 6000 });
    expect((await view.ask({ type: "look" })).y).toBe(0);
  });

  it("comes back in a thread pop-out", async () => {
    const host = document.createElement("iframe");
    host.style.cssText = "width: 400px; height: 300px; border: 0;";
    document.body.append(host);
    using _host = { [Symbol.dispose]: () => host.remove() };
    const popout = host.contentWindow;
    if (popout === null) throw new Error("expected pop-out iframe window");
    using view = setup("view-popout", growingPage, popout);
    const inPopout = (document: ReactNode) =>
      createPortal(
        <OwnerWindowContext value={popout}>{document}</OwnerWindowContext>,
        popout.document.body,
      );
    await using screen = await render(inPopout(view.open("r1")));
    await view.ask({ type: "grow", height: 5000 });
    view.frame().contentWindow?.postMessage({ type: "scroll", x: 0, y: 1300 }, "*");
    await view.saved(({ scroll }) => scroll?.y === 1300);
    await screen.rerender(inPopout(view.open("r1")));
    await view.ask({ type: "grow", height: 5000 });
    await vi.waitFor(async () => expect((await view.ask({ type: "look" })).y).toBe(1300));
  });
});

describe("BrowserDocumentFrame", () => {
  it("opens the next revision where the reader left the page", async () => {
    // The first page scrolls itself, as a reader would; the second is served without scrolling.
    const tall = '<div style="height:5000px">report</div>';
    using pages = (() => {
      const urls = [
        `${tall}<script>addEventListener("load",()=>scrollTo(0,1200))</script>`,
        tall,
      ].map((body) =>
        URL.createObjectURL(new Blob([body + FILE_PREVIEW_SCROLL_SCRIPT], { type: "text/html" })),
      );
      return { urls, [Symbol.dispose]: () => urls.forEach((url) => URL.revokeObjectURL(url)) };
    })();
    const [first, second] = pages.urls as [string, string];
    const reports: Array<{ source: MessageEventSource | null; y: number }> = [];
    const onMessage = (event: MessageEvent) => {
      const scroll = readFilePreviewScroll(event.data);
      if (scroll !== undefined) reports.push({ source: event.source, y: scroll.y });
    };
    window.addEventListener("message", onMessage);
    using _listener = { [Symbol.dispose]: () => window.removeEventListener("message", onMessage) };
    const frame = (revision: string, src: string) => (
      <div className="flex h-75 w-100 flex-col">
        <BrowserDocumentFrame
          src={src}
          title="Report"
          pdf={false}
          documentKey={`report:${revision}`}
          documentId="report"
        />
      </div>
    );
    await using screen = await render(frame("1", first));
    const iframes = () => Array.from(screen.container.querySelectorAll("iframe"));
    await vi.waitFor(() => expect(reports.map((report) => report.y)).toContain(1200));

    await screen.rerender(frame("2", second));
    await vi.waitFor(() => expect(iframes().map((element) => element.src)).toEqual([second]));
    const shown = iframes()[0]!.contentWindow;
    expect(
      reports.filter((report) => report.source === shown).map((report) => report.y),
      "the next revision was uncovered before it took the reader's position",
    ).toContain(1200);
  });

  it("reopens a page where the reader left it after switching threads", async () => {
    const tall = '<div style="height:5000px">report</div>';
    using pages = (() => {
      const urls = [
        `${tall}<script>addEventListener("load",()=>scrollTo(0,1200))</script>`,
        tall,
        tall,
      ].map((body) =>
        URL.createObjectURL(new Blob([body + FILE_PREVIEW_SCROLL_SCRIPT], { type: "text/html" })),
      );
      return { urls, [Symbol.dispose]: () => urls.forEach((url) => URL.revokeObjectURL(url)) };
    })();
    const [first, second, other] = pages.urls as [string, string, string];
    const reports: Array<{ source: MessageEventSource | null; y: number }> = [];
    const onMessage = (event: MessageEvent) => {
      const scroll = readFilePreviewScroll(event.data);
      if (scroll !== undefined) reports.push({ source: event.source, y: scroll.y });
    };
    window.addEventListener("message", onMessage);
    using _listener = { [Symbol.dispose]: () => window.removeEventListener("message", onMessage) };
    // Each visit mints a new URL, so only the preview's position key identifies the file.
    const frame = (positionKey: string, src: string) => (
      <PreviewPositionKey key={src} value={positionKey}>
        <div className="flex h-75 w-100 flex-col">
          <BrowserDocumentFrame
            src={src}
            title="Report"
            pdf={false}
            documentKey={`${src}:1`}
            documentId={src}
          />
        </div>
      </PreviewPositionKey>
    );
    await using screen = await render(frame("thread-a:report.html", first));
    await vi.waitFor(() => expect(reports.map((report) => report.y)).toContain(1200));

    await screen.rerender(frame("thread-b:report.html", other));
    const iframe = () => screen.container.querySelector("iframe")!;
    await vi.waitFor(() => expect(iframe().src).toBe(other));
    await screen.rerender(frame("thread-a:report.html", second));
    await vi.waitFor(() => expect(iframe().src).toBe(second));
    const shown = iframe().contentWindow;
    await vi.waitFor(() =>
      expect(
        reports.filter((report) => report.source === shown).map((report) => report.y),
        "the reopened page started from the top",
      ).toContain(1200),
    );
  });

  it("opens the next revision where the reader left the page in a thread pop-out", async () => {
    const tall = '<div style="height:5000px">report</div>';
    using pages = (() => {
      const urls = [
        `${tall}<script>addEventListener("load",()=>scrollTo(0,1200))</script>`,
        tall,
      ].map((body) =>
        URL.createObjectURL(new Blob([body + FILE_PREVIEW_SCROLL_SCRIPT], { type: "text/html" })),
      );
      return { urls, [Symbol.dispose]: () => urls.forEach((url) => URL.revokeObjectURL(url)) };
    })();
    const [first, second] = pages.urls as [string, string];
    const popoutWindow = window.open("about:blank", "", "popup,width=400,height=300");
    if (popoutWindow === null) throw new Error("expected pop-out window to open");
    using _popout = { [Symbol.dispose]: () => popoutWindow.close() };
    const reports: Array<{ source: MessageEventSource | null; y: number }> = [];
    const onMessage = (event: MessageEvent) => {
      const scroll = readFilePreviewScroll(event.data);
      if (scroll !== undefined) reports.push({ source: event.source, y: scroll.y });
    };
    popoutWindow.addEventListener("message", onMessage);
    using _listener = {
      [Symbol.dispose]: () => popoutWindow.removeEventListener("message", onMessage),
    };
    const frame = (revision: string, src: string) =>
      createPortal(
        <OwnerWindowContext value={popoutWindow}>
          <div
            style={{ display: "flex", flexDirection: "column", height: "300px", width: "400px" }}
          >
            <BrowserDocumentFrame
              src={src}
              title="Report"
              pdf={false}
              documentKey={`report:${revision}`}
              documentId="report"
            />
          </div>
        </OwnerWindowContext>,
        popoutWindow.document.body,
      );
    await using screen = await render(frame("1", first));
    const iframes = () => Array.from(popoutWindow.document.querySelectorAll("iframe"));
    await vi.waitFor(() => expect(reports.map((report) => report.y)).toContain(1200));

    await screen.rerender(frame("2", second));
    await vi.waitFor(() => expect(iframes().map((element) => element.src)).toEqual([second]));
    const shown = iframes()[0]!.contentWindow;
    expect(
      reports.filter((report) => report.source === shown).map((report) => report.y),
      "the next revision was uncovered before it took the reader's position",
    ).toContain(1200);
  });
});
