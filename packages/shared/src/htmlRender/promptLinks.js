import { OPEN_LINK_METHOD } from "./protocol.ts";

// The schemes `promptLinkAppPath` reads. The host decides whether the link itself is one.
const APP_SCHEME = /^t3code(?:-[a-z]+)?:$/;

/** Hands clicked app links to the host, since a page's frame cannot open their scheme itself. */
export function listenForPromptLinks(post) {
  // A page can hold two copies: the one it was published with and the one added as it is served.
  if (window.__t3PromptLinks) return;
  window.__t3PromptLinks = true;
  let nextId = 0;
  document.addEventListener(
    "click",
    (event) => {
      if (!event.isTrusted) return;
      const link = event.composedPath().find((node) => node.matches?.("a[href]"));
      if (!link) return;
      let url;
      try {
        url = new URL(link.getAttribute("href"), document.baseURI);
      } catch {
        return;
      }
      if (!APP_SCHEME.test(url.protocol)) return;
      event.preventDefault();
      post({
        jsonrpc: "2.0",
        id: "t3-prompt-link-" + ++nextId,
        method: OPEN_LINK_METHOD,
        params: { url: url.href, metaKey: event.metaKey, ctrlKey: event.ctrlKey },
      });
    },
    true,
  );
}
