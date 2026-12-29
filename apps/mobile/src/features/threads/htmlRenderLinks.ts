import { promptLinkAppPath } from "@t3tools/shared/promptLinks";
import { THREAD_PAGE_GESTURE_MS } from "@t3tools/shared/threadPage";

const withoutFragment = (url: string) => url.split("#", 1)[0];

export type HtmlRenderNavigation =
  | { readonly kind: "load" }
  | { readonly kind: "block" }
  | { readonly kind: "prompt-link"; readonly appPath: string }
  | { readonly kind: "web-link"; readonly url: string };

/**
 * What to do when the page tries to go somewhere. It sees every scheme, since the WebView hands
 * the ones it does not know to other apps by itself.
 */
export function htmlRenderNavigation(
  request: { readonly url: string; readonly isTopFrame?: boolean | undefined },
  document: { readonly url: string; readonly local: boolean },
): HtmlRenderNavigation {
  const { url } = request;
  const appPath = promptLinkAppPath(url);
  if (appPath !== null) return { kind: "prompt-link", appPath };
  if (request.isTopFrame === false) {
    return { kind: /^(?:https?:|about:(?:blank|srcdoc))/i.test(url) ? "load" : "block" };
  }
  if (/^(?:mailto|tel):/i.test(url)) return { kind: "web-link", url };
  const own =
    withoutFragment(url) === withoutFragment(document.url) ||
    (document.local && url === "about:blank");
  return { kind: own ? "load" : "block" };
}

/**
 * Whether a person just touched the page. It uses the touch up, so one press opens one link
 * however many ways the WebView reports it.
 */
export function takeHtmlRenderTouch(input: {
  readonly touchedAt: { current: number };
  readonly openedAt: number;
  readonly now: number;
  /** The activity's own record, for a touch that Android Fabric hid from the view. */
  readonly takeNativeTouch: (windowMs: number) => boolean;
}): boolean {
  const { touchedAt, openedAt, now } = input;
  // The press that opened this page was not one in it.
  const native = input.takeNativeTouch(Math.min(THREAD_PAGE_GESTURE_MS, now - openedAt));
  const local = now - touchedAt.current < THREAD_PAGE_GESTURE_MS;
  touchedAt.current = Number.NEGATIVE_INFINITY;
  return local || native;
}
