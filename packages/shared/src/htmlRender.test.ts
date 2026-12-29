import { describe, expect, it } from "vite-plus/test";

import {
  htmlRenderFrameHeight,
  htmlRenderFitHeight,
  injectHtmlRenderBootstrap,
  readHtmlRenderImageRequest,
  readHtmlRenderLinkRequest,
  readHtmlRenderPromptLinkRequest,
  readHtmlRenderThreadLinkRequest,
} from "./htmlRender.ts";
import { htmlRenderFromToolItem } from "./toolOutput.ts";

const reference = { attachmentId: "thread-abc-123.html", title: "Chart", height: 420 };

describe("htmlRenderFrameHeight", () => {
  const responsive = {
    attachmentId: "a",
    title: "Report",
    height: 600,
    heights: [
      [728, 350],
      [1000, 700],
      [1144, 250],
    ],
  } as const;

  it("preserves tall measurements through tool output while keeping scrolling frames capped", () => {
    const render = htmlRenderFromToolItem({
      toolName: "html_render",
      output: {
        htmlRender: {
          ...reference,
          height: 2000,
          heights: [
            [430, 7212],
            [520, 6156],
            [640, 5100],
            [728, 4572],
          ],
        },
      },
    })!;
    expect(htmlRenderFitHeight(render, 488)).toBe(6156);
    expect(htmlRenderFitHeight(render, 644)).toBe(5100);
    expect(htmlRenderFitHeight(render, 644, 5320)).toBe(5320);
    expect(htmlRenderFrameHeight(render, 488)).toBe(2000);
  });

  it("uses the last measured height at and above the widest sampled width", () => {
    expect(
      [1143, 1144, 1145, 1300].map((width) => htmlRenderFrameHeight(responsive, width)),
    ).toEqual([700, 250, 250, 250]);
  });
});

describe("injectHtmlRenderBootstrap", () => {
  it("puts the theme ahead of the page's own head content", () => {
    const html =
      "<!doctype html><html><head><style>:root{--background:red}</style></head><body>x</body></html>";
    const injected = injectHtmlRenderBootstrap(html);
    const themeAt = injected.indexOf('<style id="t3-theme">');
    expect(themeAt).toBeGreaterThan(injected.indexOf("<head>"));
    expect(themeAt).toBeLessThan(injected.indexOf(":root{--background:red}"));
    expect(injected).toContain('<meta charset="utf-8">');
    expect(injected).toContain('name="viewport"');
  });

  it("wraps fragments without a head and keeps existing meta tags", () => {
    const fragment =
      '<meta charset="utf-8"><meta data-if="a<b" name="viewport" content="width=device-width"><p>hi</p>';
    const injected = injectHtmlRenderBootstrap(fragment);
    expect(injected.startsWith("<!doctype html><head>")).toBe(true);
    expect(injected.match(/charset/g)).toHaveLength(1);
    expect(injected.match(/name="viewport"/g)).toHaveLength(1);
    expect(injected.endsWith("<p>hi</p>")).toBe(true);
  });

  it.each(["<!-->", "<!--->", "<!-- x --!>"])(
    "finds the head and viewport after the comment %s",
    (comment) => {
      const html = `${comment}<html><head><meta name="viewport" content="width=1"></head><body><!-- --></body></html>`;
      const injected = injectHtmlRenderBootstrap(html);
      expect(injected.indexOf('<meta charset="utf-8">')).toBe(
        html.indexOf("<head>") + "<head>".length,
      );
      expect(injected.match(/name="viewport"/g)).toHaveLength(1);
    },
  );
});

describe("readHtmlRenderLinkRequest", () => {
  it("accepts only http(s) URLs in an MCP Apps ui/open-link request", () => {
    const link = (url: unknown, modifiers = {}) => ({
      jsonrpc: "2.0",
      id: 1,
      method: "ui/open-link",
      params: { url, ...modifiers },
    });
    expect(readHtmlRenderLinkRequest(link("https://example.com/a"))).toEqual({
      id: 1,
      url: "https://example.com/a",
      metaKey: false,
      ctrlKey: false,
    });
    expect(
      readHtmlRenderLinkRequest(link("https://example.com/a", { metaKey: true, ctrlKey: "yes" })),
    ).toEqual({ id: 1, url: "https://example.com/a", metaKey: true, ctrlKey: false });
    expect(readHtmlRenderLinkRequest(link("javascript:alert(1)"))).toBeUndefined();
    expect(readHtmlRenderLinkRequest(link("file:///etc/passwd"))).toBeUndefined();
    expect(
      readHtmlRenderLinkRequest({
        jsonrpc: "2.0",
        method: "ui/open-link",
        params: { url: "https://example.com" },
      }),
    ).toBeUndefined();
    expect(
      readHtmlRenderLinkRequest({ type: "t3-html-render-link", url: "https://example.com" }),
    ).toBeUndefined();
  });
});

describe("readHtmlRenderImageRequest", () => {
  it("accepts http(s) and inline image URLs in an open-image notification", () => {
    const image = (params: unknown) => ({
      jsonrpc: "2.0",
      method: "t3/notifications/open-image",
      params,
    });
    expect(
      readHtmlRenderImageRequest(image({ src: "data:image/png;base64,AA", name: " Chart " })),
    ).toEqual({ images: [{ src: "data:image/png;base64,AA", name: "Chart" }], index: 0 });
    expect(readHtmlRenderImageRequest(image({ src: "https://example.com/a.png" }))).toEqual({
      images: [{ src: "https://example.com/a.png", name: "Image" }],
      index: 0,
    });
    const boundaryImage = readHtmlRenderImageRequest(
      image({ src: "https://example.com/a.png", name: "a".repeat(199) + "😀" }),
    );
    expect(boundaryImage?.images[0]?.name.isWellFormed()).toBe(true);
    expect(boundaryImage?.images[0]?.name).toBe("a".repeat(199));
    const modifiedEmoji = readHtmlRenderImageRequest(
      image({ src: "https://example.com/a.png", name: "a".repeat(197) + "👍🏽" }),
    );
    expect(modifiedEmoji?.images[0]?.name).toBe("a".repeat(197));
    expect(readHtmlRenderImageRequest(image({ src: "javascript:alert(1)" }))).toBeUndefined();
    expect(readHtmlRenderImageRequest(image({ src: "data:text/html,<p>" }))).toBeUndefined();
    expect(readHtmlRenderImageRequest(image({ src: "blob:null/1" }))).toBeUndefined();
  });

  it("opens an image the page rendered from an octet-stream data URL", () => {
    const src = "data:application/octet-stream;base64,/9j/4AAQSkZJRg==";
    expect(
      readHtmlRenderImageRequest({
        jsonrpc: "2.0",
        method: "t3/notifications/open-image",
        params: { src, name: "Photo", images: [{ src, name: "Photo" }], index: 0 },
      }),
    ).toEqual({ images: [{ src, name: "Photo" }], index: 0 });
    for (const generic of ["data:binary/octet-stream;base64,AA", "data:;base64,AA"]) {
      expect(
        readHtmlRenderImageRequest({
          jsonrpc: "2.0",
          method: "t3/notifications/open-image",
          params: { src: generic },
        }),
      ).toEqual({ images: [{ src: generic, name: "Image" }], index: 0 });
    }
  });
});

describe("htmlRenderFromToolItem", () => {
  const result = { htmlRender: reference, message: "Rendered above your reply." };

  it("reads the reference from each provider's result envelope", () => {
    for (const [toolName, output] of [
      ["mcp__t3-code__html_render", [{ type: "text", text: JSON.stringify(result) }]],
      ["t3-code.html_render", { structuredContent: result, content: [] }],
      ["t3-code-thread_1_html_render", JSON.stringify(result)],
      ["html_render", result],
      // OpenCode 2 Code Mode reports a script's nested html_render call as one `execute` item.
      ["execute", JSON.stringify(result)],
      // Antigravity runs the `acp-mcp-call` terminal fallback and wraps its stdout.
      [
        "t3-code.html_render",
        {
          output: `Created At: 2026-11-19T02:54:02Z\nCompleted At: 2026-11-19T02:54:02Z\nCommand exited with code 0.\n\nCommand output:\n${JSON.stringify({ content: [], structuredContent: result, isError: false })}\r\n`,
          exit_code: 0,
        },
      ],
    ] as const) {
      expect(htmlRenderFromToolItem({ toolName, output })).toEqual(reference);
    }
  });
});

describe("readHtmlRenderThreadLinkRequest", () => {
  const link = (url: unknown) => ({
    jsonrpc: "2.0",
    id: 1,
    method: "ui/open-link",
    params: { url },
  });

  it("reads only t3-thread links, which the https reader leaves alone", () => {
    expect(readHtmlRenderThreadLinkRequest(link("t3-thread://v2/env/thread"))).toEqual({
      id: 1,
      url: "t3-thread://v2/env/thread",
    });
    expect(readHtmlRenderLinkRequest(link("t3-thread://v2/env/thread"))).toBeUndefined();
    expect(readHtmlRenderThreadLinkRequest(link("https://example.com"))).toBeUndefined();
    expect(readHtmlRenderThreadLinkRequest(link("t3-thread://v3/env/thread"))).toBeUndefined();
    expect(
      readHtmlRenderThreadLinkRequest(link(`t3-thread://v2/e/${"a".repeat(3000)}`)),
    ).toBeUndefined();
  });
});

describe("readHtmlRenderPromptLinkRequest", () => {
  const link = (url: unknown, rest: object = {}) => ({
    jsonrpc: "2.0",
    id: "1",
    method: "ui/open-link",
    params: { url },
    ...rest,
  });

  it("keeps the query of a link as written", () => {
    const query =
      "?prompt=%D7%A9%D7%9C%D7%95%D7%9D%20a%2Bb+c%26d%20%22q%22&repo=owner/name&model=5";
    for (const url of [`https://app.t3.codes/new${query}`, `t3code://new${query}`]) {
      expect(readHtmlRenderPromptLinkRequest(link(url))).toEqual({
        id: "1",
        appPath: `/new${query}`,
      });
    }
    const long = "a".repeat(8000);
    expect(readHtmlRenderPromptLinkRequest(link(`t3code://threads/env/t?prompt=${long}`))).toEqual({
      id: "1",
      appPath: `/env/t?prompt=${long}`,
    });
  });

  it("refuses other origins, other app links and malformed requests", () => {
    for (const url of [
      "https://app.t3.codes.evil.com/new?prompt=x",
      "https://app.t3.codes@evil.com/new?prompt=x",
      "http://app.t3.codes/new?prompt=x",
      "https://evil.com/new?prompt=x",
      "t3code://pair?host=evil.com#token=x",
      "javascript:location='t3code://new?prompt=x'",
      "https://app.t3.codes/settings",
      7,
    ]) {
      expect(readHtmlRenderPromptLinkRequest(link(url))).toBeUndefined();
    }
    const url = "t3code://new?prompt=x";
    expect(readHtmlRenderPromptLinkRequest(link(url, { jsonrpc: "1.0" }))).toBeUndefined();
    expect(readHtmlRenderPromptLinkRequest(link(url, { id: null }))).toBeUndefined();
    expect(readHtmlRenderPromptLinkRequest(link(url, { method: "ui/message" }))).toBeUndefined();
    expect(readHtmlRenderPromptLinkRequest(link(url, { params: null }))).toBeUndefined();
    expect(readHtmlRenderPromptLinkRequest(url)).toBeUndefined();
  });

  it("reads a self-hosted app's links only when the host names it", () => {
    const own = link("https://t3.example.com/new?prompt=x");
    expect(readHtmlRenderPromptLinkRequest(own)).toBeUndefined();
    expect(readHtmlRenderPromptLinkRequest(own, "https://t3.example.com")?.appPath).toBe(
      "/new?prompt=x",
    );
  });
});
