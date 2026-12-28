import { expect, it } from "vite-plus/test";

import { htmlRenderNavigation, takeHtmlRenderTouch } from "./htmlRenderLinks";

it("keeps app links inside, other schemes from Android and ordinary links as they were", () => {
  const document = { url: "https://server/page.html", local: false };
  const go = (url: string, isTopFrame?: boolean) =>
    htmlRenderNavigation({ url, isTopFrame }, document);
  const query = "?prompt=%D7%A9%20a%2Bb+c%26d&model=5";

  expect(go(`t3code://new${query}`)).toEqual({ kind: "prompt-link", appPath: `/new${query}` });
  expect(go(`https://app.t3.codes/threads/env/thread${query}`)).toEqual({
    kind: "prompt-link",
    appPath: `/env/thread${query}`,
  });
  for (const url of ["t3code://pair?host=evil", "intent://x#Intent;end", "https://evil.com/new"]) {
    expect(go(url)).toEqual({ kind: "block" });
  }
  expect(go("intent://x#Intent;end", false)).toEqual({ kind: "block" });
  expect(go("https://example.com/embed", false)).toEqual({ kind: "load" });
  expect(go("https://server/page.html#part")).toEqual({ kind: "load" });
  expect(go("mailto:a@example.com")).toEqual({ kind: "web-link", url: "mailto:a@example.com" });
});

it("lets one touch, seen by the view or by the activity, open one link", () => {
  let nativeTouchAt = Number.NEGATIVE_INFINITY;
  const touchedAt = { current: Number.NEGATIVE_INFINITY };
  const take = (now: number) =>
    takeHtmlRenderTouch({
      touchedAt,
      openedAt: 10_000,
      now,
      takeNativeTouch: (windowMs) => {
        const recent = now - nativeTouchAt <= windowMs;
        if (recent) nativeTouchAt = Number.NEGATIVE_INFINITY;
        return recent;
      },
    });

  nativeTouchAt = 9_900;
  expect(take(10_100)).toBe(false);

  nativeTouchAt = 11_000;
  touchedAt.current = 11_000;
  expect(take(11_050)).toBe(true);
  expect(take(11_060)).toBe(false);

  nativeTouchAt = 12_000;
  expect(take(12_050)).toBe(true);
  touchedAt.current = 13_000;
  expect(take(13_050)).toBe(true);
  touchedAt.current = 14_000;
  expect(take(30_000)).toBe(false);
});
