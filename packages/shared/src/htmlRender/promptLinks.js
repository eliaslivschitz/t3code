import { OPEN_LINK_METHOD } from "./protocol.ts";

/** Hands clicked links of one kind to the host, since a page's frame cannot open their scheme itself. */
function handLinksToHost(mark, scheme, post) {
  // A page can hold two copies: the one it was published with and the one added as it is served.
  if (window[mark]) return;
  window[mark] = true;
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
      if (!scheme.test(url.protocol)) return;
      event.preventDefault();
      post({
        jsonrpc: "2.0",
        id: mark + ++nextId,
        method: OPEN_LINK_METHOD,
        params: { url: url.href, metaKey: event.metaKey, ctrlKey: event.ctrlKey },
      });
    },
    true,
  );
}

/** The schemes `promptLinkAppPath` reads. The host decides whether the link itself is one. */
export const listenForPromptLinks = (post) =>
  handLinksToHost("__t3PromptLinks", /^t3code(?:-[a-z]+)?:$/, post);

/** Files on the thread's computer, which only the app can show. */
export const listenForFileLinks = (post) => handLinksToHost("__t3FileLinks", /^file:$/, post);
