import type { StudioTopics } from "@t3tools/client-runtime/studio/protocol";
import { button, complain, count, fill, h, icon } from "../dom.ts";
import type { Tab } from "../pipe-panel.ts";
import type { PipeDesk, Run, Values } from "../pipe.ts";
import type { See } from "../see.ts";

type Happened = StudioTopics["memory.state"]["data"]["events"][number] & {
  readonly env: string;
};

export const SERVICES = [
  ["honcho", "הונצ'ו"],
  ["lobu", "לובו"],
] as const;
export const modePath = (service: string) => `memory.${service}`;
/** The memory uses a service that agents get always or on demand in the same way. */
export const isUsed = (values: Values, service: string) =>
  ["always", "on-demand"].includes(String(values[modePath(service)]));
/** Whether this device may switch the services and see how they do. Unknown while it is away. */
export function mayManage(see: See) {
  const { here } = see;
  return here?.state === "on" ? here.can.providers : undefined;
}
/** What all computers told about their memory, put together. The newest event comes first. */
export function memoryOf(see: See) {
  const all = see.each("memory.state");
  if (!all?.length) return undefined;
  const sum = (count: (state: StudioTopics["memory.state"]["data"]) => number) =>
    all.reduce((n, { data }) => n + count(data), 0);
  return {
    facts: sum((s) => s.facts),
    copies: Object.fromEntries(
      SERVICES.map(([id]) => [
        id,
        {
          waiting: sum((s) => s.copies[id].waiting),
          arrived: sum((s) => s.copies[id].arrived),
          failed: sum((s) => s.copies[id].failed),
        },
      ]),
    ) as StudioTopics["memory.state"]["data"]["copies"],
    events: all
      .flatMap(({ env, data }) => data.events.map((event) => ({ ...event, env })))
      .toSorted((a, b) => b.at.localeCompare(a.at)),
  };
}

export const some = (n: number, one: string, more: string) => (n === 1 ? one : count(n) + more);
const things = (n: number) => some(n, "דבר אחד", " דברים"),
  updates = (n: number) => some(n, "עדכון אחד", " עדכונים"),
  lasted = (ms: number) => `${(ms / 1000).toFixed(1)} שנ'`;
/** The server names a model by its provider first. The name of the model itself can hold a slash. */
function modelOf({ model }: Happened, see: See) {
  if (model === null) return "";
  const at = model.indexOf("/");
  return see.model({ instanceId: model.slice(0, at), model: model.slice(at + 1) });
}

/** What happened, in a few words. */
function verdict({ kind, status, itemCount, failedBackends }: Happened) {
  if (status === "disabled") return "הזיכרון היה כבוי";
  if (kind === "extract")
    return status === "error"
      ? "הבחירה מה לזכור נכשלה"
      : itemCount
        ? `${updates(itemCount)} בזיכרון`
        : "לא היה מה לזכור";
  const found = itemCount
      ? `${things(itemCount)} ${itemCount === 1 ? "חזר" : "חזרו"} לשיחה`
      : "לא נמצא משהו שקשור",
    silent = SERVICES.filter(([id]) => failedBackends.includes(id)).map(([, name]) => name);
  if (silent.length)
    return `${found}. ${silent.join(" ו")} ${silent.length > 1 ? "לא ענו" : "לא ענה"}`;
  return status === "partial_failure" ? `${found}. מה שנאמר רגע קודם עוד לא נשמר` : found;
}

const WHEN = new Intl.DateTimeFormat("he", {
  day: "numeric",
  month: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
/** Lights the way that one event took on the canvas. */
function paint(desk: PipeDesk, e: Happened): Run {
  const used = SERVICES.map(([id]) => id).filter((id) => isUsed(desk.reading.values, id)),
    path = new Set<string>(),
    says = new Map<string, Run["says"] extends ReadonlyMap<string, infer S> ? S : never>(),
    time = lasted(e.durationMs);
  if (e.kind === "extract") {
    path.add("message").add("pick");
    says.set("pick", [
      [e.status === "error" ? "נכשל" : "", time, modelOf(e, desk.see)].filter(Boolean).join(" · "),
      e.status === "error" ? "failed" : "",
    ]);
    if (e.itemCount) {
      path.add("kept");
      says.set("kept", [updates(e.itemCount), ""]);
      for (const id of used) {
        path.add(id);
        says.set(id, ["העותק נשלח ברקע", ""]);
      }
    }
  } else {
    for (const id of ["ask", "search", "kept", "join", ...used, ...e.failedBackends]) path.add(id);
    for (const id of e.failedBackends) says.set(id, ["לא ענה", "failed"]);
    if (e.status === "partial_failure" && !e.failedBackends.length)
      says.set("search", ["לא חיכה עד שמה שנאמר קודם יישמר", "slow"]);
    says.set("join", [`${e.itemCount ? things(e.itemCount) : "לא נמצא כלום"} · ${time}`, ""]);
  }
  return {
    title: `${WHEN.format(new Date(e.at))}: ${verdict(e)}`,
    path,
    // A search goes to the same cards as a copy, and sends none.
    took: (wire) => e.kind === "extract" || wire.out !== "copy",
    says,
    above: (id) =>
      e.failedBackends.some((failed) => failed === id)
        ? h(
            "p",
            { class: "said bad" },
            "לא ענה בזמן, או שהייתה בו תקלה. אחרי תקלה מדלגים עליו לדקה.",
          )
        : undefined,
  };
}

/** How long the last answer is good for when the tab opens again. The settings page waits as long. */
const FRESH_MS = 30_000;
export const HISTORY: Tab = {
  id: "history",
  title: "מה קרה",
  open: (desk) => {
    const { server, see } = desk,
      list = h("div");
    let asked = -Infinity;
    const refresh = () => {
        asked = performance.now();
        return server.askEach("memory.refresh", null);
      },
      row = (e: Happened) =>
        h(
          "button",
          {
            type: "button",
            class: "item",
            onclick: () => {
              desk.look(paint(desk, e));
              void desk.shell.close();
            },
          },
          icon(e.kind === "extract" ? "memory" : "search"),
          h(
            "span",
            { class: "grow" },
            h("strong", {}, verdict(e)),
            h(
              "small",
              {},
              [
                WHEN.format(new Date(e.at)),
                lasted(e.durationMs),
                modelOf(e, see),
                see.nameOf(e.env),
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          ),
        );
    return {
      el: h(
        "div",
        {},
        h(
          "p",
          { class: "dim small" },
          "מה קרה בזיכרון לאחרונה, מאז ש־T3 Code הופעל. לחיצה מראה את הדרך על הקנבס.",
        ),
        list,
        h(
          "div",
          { class: "actions" },
          button("לרענן", "retry", () => void refresh().catch(complain), { class: "b" }),
        ),
      ),
      update: () => {
        const events = memoryOf(see)?.events;
        fill(
          list,
          events?.length
            ? events.map(row)
            : h(
                "p",
                { class: "empty" },
                events
                  ? "עוד לא קרה כאן כלום"
                  : mayManage(see) === false
                    ? "לחיבור הזה אין הרשאה לראות מה קרה"
                    : (see.lost ?? "עוד לא הגיע מידע"),
              ),
        );
      },
      follow: () => {
        if (performance.now() - asked > FRESH_MS) void refresh().catch(() => undefined);
        return () => undefined;
      },
    };
  },
};
