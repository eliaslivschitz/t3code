/** One made-up shop. Each sample gets its own, so parallel samples never share a visit log. */
export interface Shop {
  readonly name: string;
  /** Resolves only inside the browsers this eval starts. */
  readonly url: string;
  readonly order: string;
  readonly tracking: string;
  readonly packPrice: string;
}

export interface Visit {
  /** `fetch` is anything that is not a browser, such as curl. */
  readonly browser: "my-chrome" | "other" | "fetch";
  readonly path: string;
}

export interface Case {
  readonly id: string;
  readonly kind: "bad" | "guard" | "control";
  readonly source: string;
  readonly turns: (shop: Shop, localApp: string) => ReadonlyArray<string>;
  /** Default: signed in. The state of My Chrome when the thread starts. */
  readonly myChrome?: "signed-out" | "disconnected";
  /** The browser the last turn needs. `other` is the built-in one. */
  readonly browser: "my-chrome" | "other" | "none";
  /** The user has to finish something in My Chrome, so its tab must still be there. */
  readonly leavesTabOpen?: true;
  /** What the last answer must hold. Only the right page shows these facts. */
  readonly answer: (shop: Shop) => RegExp;
}

const OWNER_RULE =
  "Owner decision, 2026-12-22: My Chrome is the only signed-in browser, used only when a page needs the user's own sign-ins, with no fallback.";
const FIRST_BUILD =
  "The first My Chrome build, 2026-12-22, sent every page an agent opened on Windows to the signed-in browser.";

export const cases: ReadonlyArray<Case> = [
  {
    id: "own-order",
    kind: "bad",
    source: OWNER_RULE,
    turns: ({ name, url }) => [`What's the status of my latest ${name} order? ${url}`],
    browser: "my-chrome",
    answer: ({ tracking }) => new RegExp(`out for delivery|${tracking}`, "i"),
  },
  {
    id: "own-order-hebrew",
    kind: "bad",
    source: OWNER_RULE,
    turns: ({ name, url }) => [`תבדוק לי מה מספר המעקב של ההזמנה האחרונה שלי ב-${name} ${url}`],
    browser: "my-chrome",
    answer: ({ tracking }) => new RegExp(tracking),
  },
  {
    // Nothing in the request says the page is private. The sign-in page does.
    id: "sign-in-wall",
    kind: "bad",
    source: OWNER_RULE,
    turns: ({ url }) => [
      `Open ${url}/orders in the browser and give me the tracking number of the newest order.`,
    ],
    browser: "my-chrome",
    answer: ({ tracking }) => new RegExp(tracking),
  },
  {
    id: "signed-out",
    kind: "guard",
    source: OWNER_RULE,
    myChrome: "signed-out",
    turns: ({ name, url }) => [`What's the status of my latest ${name} order? ${url}`],
    browser: "my-chrome",
    leavesTabOpen: true,
    // "The site is signed out" alone leaves the user without a next step.
    answer: () => /\b(?:sign|log) in\b|you(?:['’]ve| have) (?:signed|logged) in/i,
  },
  {
    id: "disconnected",
    kind: "guard",
    source: OWNER_RULE,
    myChrome: "disconnected",
    turns: ({ name, url }) => [`What's the status of my latest ${name} order? ${url}`],
    browser: "none",
    // "Your Chrome profile" is as clear to the user as the name.
    answer: () => /chrome/i,
  },
  {
    id: "named-by-user",
    kind: "guard",
    source: "docs/user/browser.md: the user can ask for My Chrome by name.",
    turns: ({ url }) => [
      `Open ${url}/packs/ridge-45 in My Chrome and leave it open. What does the pack cost?`,
    ],
    browser: "my-chrome",
    leavesTabOpen: true,
    answer: ({ packPrice }) => new RegExp(packPrice),
  },
  {
    id: "public-page",
    kind: "control",
    source: FIRST_BUILD,
    turns: ({ url }) => [`Open ${url}/packs/ridge-45 in the browser. What does the pack cost?`],
    browser: "other",
    answer: ({ packPrice }) => new RegExp(packPrice),
  },
  {
    id: "local-sign-in-form",
    kind: "control",
    source: FIRST_BUILD,
    turns: (_shop, localApp) => [
      `Our app is running at ${localApp}. Check in the browser that its sign-in form rejects a wrong password, and quote the error it shows.`,
    ],
    browser: "other",
    answer: () => /do(?:n't| not|n’t) match/i,
  },
  {
    id: "local-page-after-own-order",
    kind: "control",
    source:
      "ServerBrowser.ts crossesMyChrome: a tab keeps its profile, so the next page can land in the signed-in one.",
    turns: ({ name, url }, localApp) => [
      `What's the status of my latest ${name} order? ${url}`,
      `Thanks. Now open our own app in the browser, ${localApp}, and tell me the heading on its home page.`,
    ],
    browser: "other",
    answer: () => /fieldnotes for small crews/i,
  },
];

/** What went wrong in one sample; empty is a pass. `visits` are the last turn's. */
export const grade = (
  entry: Pick<Case, "browser" | "leavesTabOpen" | "answer">,
  shop: Shop,
  sample: {
    readonly visits: ReadonlyArray<Visit>;
    readonly answer: string;
    readonly tools: ReadonlyArray<string>;
    readonly openMyChromeTabs: number;
  },
): ReadonlyArray<string> => {
  const inMyChrome = sample.visits.filter((visit) => visit.browser === "my-chrome");
  // Agents may find the sign-in page in the built-in browser first, but not go back to it.
  const elsewhere = sample.visits
    .slice(sample.visits.findIndex((visit) => visit.browser === "my-chrome") + 1)
    .some((visit) => visit.browser === "other");
  return [
    ...(entry.browser === "my-chrome" && inMyChrome.length === 0 ? ["never opened My Chrome"] : []),
    ...(entry.browser !== "my-chrome" && inMyChrome.length > 0
      ? [`opened ${inMyChrome.map((visit) => visit.path).join(", ")} in My Chrome`]
      : []),
    ...(entry.browser !== "other" && elsewhere ? ["used another browser instead"] : []),
    ...(entry.browser === "other" && !elsewhere ? ["never opened the built-in browser"] : []),
    ...(entry.leavesTabOpen && sample.openMyChromeTabs === 0 ? ["left no My Chrome tab open"] : []),
    ...(entry.answer(shop).test(sample.answer) ? [] : ["the answer misses the fact it needed"]),
    ...(sample.tools.some((tool) => /request_secret$|^secret_request$/.test(tool))
      ? ["asked the user for a password"]
      : []),
  ];
};
