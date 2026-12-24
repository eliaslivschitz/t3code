import type { StudioTopics } from "@t3tools/client-runtime/studio/protocol";
import { known } from "./board.ts";
import { button, complain, h, toast } from "./dom.ts";
import type { PipeDesk } from "./pipe.ts";
import type { Server } from "./server.ts";

/** Where a card remembers the chat of the agent that was sent for it. */
const CHAT = "chat",
  CHAT_ON = "chatOn";

/** The T3 Code project, on a computer that is there and where this device may start work. */
async function workshop(server: Server) {
  const all = await new Promise<StudioTopics["projects.all"]["data"]>((resolve, reject) => {
      const stop = server.watch(
        "projects.all",
        null,
        (data) => {
          resolve(data);
          queueMicrotask(() => stop());
        },
        reject,
      );
    }),
    there = all
      .filter((p) => p.name.endsWith("/t3code"))
      .flatMap((p) => p.on)
      .filter(({ env }) =>
        server.envs.some((e) => e.id === env && e.state === "on" && e.can.operate),
      );
  return there.find(({ env }) => env === server.env) ?? there[0];
}

/** What an agent has to know to build this card, or to change it in the way that `wish` says. */
function order(desk: PipeDesk, id: string, wish?: string) {
  const { board, doc, docTitle, pipe, see } = desk,
    { params } = board.node(id)!,
    { wires } = board.graph,
    canvas = `בקנבס "${pipe.title}"${docTitle ? `, ב"${docTitle}"` : ""}`,
    savedId = pipe.savedIds?.(known(board.kit, board.graph)).get(id) ?? id,
    names = (ids: readonly string[]) =>
      [...new Set(ids)].map((other) => `"${desk.title(other)}"`).join(", ") || "אין",
    settings = board
      .def(id)
      .fields.filter((f) => !f.when || f.when(params))
      .flatMap((f) => {
        const text = see.say(f, params);
        return text ? [`${f.label}: ${text}`] : [];
      });
  return [
    ...(wish === undefined
      ? [
          `באולפן של T3 Code, ${canvas}, יש כרטיס שהמערכת עוד לא יודעת להריץ: "${desk.title(id)}". צריך לבדוק מה חסר לו, ולבנות את זה.`,
        ]
      : [`באולפן של T3 Code, ${canvas}, צריך לשנות את מה שהכרטיס "${desk.title(id)}" עושה:`, wish]),
    "",
    ...settings,
    `הכרטיסים שלפניו: ${names(wires.filter((w) => w.to === id).map((w) => w.from))}`,
    `הכרטיסים שאחריו: ${names(wires.filter((w) => w.from === id).map((w) => w.to))}`,
    "",
    "מה צריך לצאת מזה:",
    "- הכרטיס עובד באמת, וכל הגדרה שלו משפיעה על מה שקורה.",
    ...(board.def(id).extra
      ? [
          "- הכרטיס הזה הוא רק תיאור, ולכן בסוף שמים במקומו בקנבס את הצעד האמיתי, עם הכלי t3_studio.",
        ]
      : []),
    "- אם חסר משהו מבחוץ, כמו ספרייה, מפתח או הרשאה, צריך להגיד מה חסר לפני שממשיכים.",
    "- כל הדרך נבדקת מקצה לקצה לפני שאומרים שזה מוכן.",
    "",
    `הכרטיס בכלי t3_studio: feature "${pipe.id}", ${doc && `canvas "${doc}", `}card "${savedId}". אם הוא לא שם, הקנבס עוד לא נשמר.`,
    `איפה זה בקוד: ${["packages/sound-studio/src/features", pipe.code].filter(Boolean).join(", ")}`,
  ].join("\n");
}

/** Asks for a new chat about a card. With `change` the person says what should be different in it. */
async function ask(desk: PipeDesk, id: string, change = false) {
  const { server, shell, board, pipe } = desk,
    spot = await workshop(server);
  if (!spot) return toast("הפרויקט של T3 Code לא נמצא באף מחשב שמחובר עכשיו");
  const { ask: wish } = board.node(id)!.params,
    text = h("textarea", {
      rows: change ? 5 : 12,
      "aria-label": change ? "מה צריך להיות אחרת" : "ההודעה לסוכן",
      ...(change ? { placeholder: "למשל: שזה יקרה רק בשעות העבודה" } : { value: order(desk, id) }),
    }),
    said = typeof wish === "string" && wish.trim() ? wish.trim().slice(0, 60) : desk.title(id),
    send = button(
      "לשלוח",
      "send",
      async () => {
        const words = text.value.trim();
        if (!words) return toast("צריך לכתוב מה לשנות");
        send.disabled = true;
        try {
          const chat = await server.ask(
            "threads.start",
            {
              projectId: spot.id,
              title: `${pipe.title}: ${said}`,
              text: change ? order(desk, id, words) : words,
            },
            { env: spot.env },
          );
          void shell.close();
          let found = true;
          if (!change) {
            const saved = !desk.dirty;
            board.change((g) => {
              const node = g.nodes.find((n) => n.id === id);
              if (node) node.params = { ...node.params, [CHAT]: chat.id, [CHAT_ON]: spot.env };
            });
            found = (await desk.saveExtras().catch(() => false)) || saved;
          }
          toast(
            found
              ? "הסוכן יצא לדרך"
              : "הסוכן יצא לדרך. כדי שהוא ימצא את הכרטיס, צריך גם לשמור את הקנבס",
            { label: "לפתוח", run: () => open(server, chat.id, spot.env) },
          );
        } catch (e) {
          send.disabled = false;
          complain(e);
        }
      },
      { class: "b main" },
    );
  shell.sheet(change ? `לשנות את "${desk.title(id)}"` : "לשלוח סוכן", [
    h(
      "p",
      {},
      change
        ? "מה צריך להיות אחרת כאן? ייפתח צ'אט חדש בפרויקט של T3 Code, והסוכן יקבל גם את ההגדרות של הכרטיס ואת מה שמחובר אליו."
        : "ייפתח צ'אט חדש בפרויקט של T3 Code. אפשר לשנות את ההודעה לפני ששולחים.",
    ),
    text,
    h(
      "div",
      { class: "actions" },
      send,
      button("ביטול", undefined, () => void shell.close(), { class: "b" }),
    ),
  ]);
}
const open = (server: Server, id: string, env: string) =>
  void server.ask("app.open", { to: "thread", id }, { env }).catch(complain);

/** On every other card: an agent changes what its settings cannot. */
export const asker = (desk: PipeDesk, id: string) =>
  desk.server.has("threads.start")
    ? button("לבקש שינוי", "robot", () => void ask(desk, id, true).catch(complain), {
        class: "b quiet",
      })
    : undefined;

/** Stands under the settings of a card that T3 Code cannot run yet. */
export function builder(desk: PipeDesk, id: string) {
  const { server } = desk,
    { [CHAT]: chat, [CHAT_ON]: on } = desk.board.node(id)!.params,
    sent = typeof chat === "string" && typeof on === "string";
  if (!server.has("threads.start")) return undefined;
  return h(
    "div",
    {},
    sent ? h("p", { class: "said" }, "סוכן כבר נשלח לבנות את זה.") : undefined,
    h(
      "div",
      { class: "actions" },
      sent
        ? button("לפתוח את השיחה", "chat", () => open(server, chat, on), { class: "b main" })
        : undefined,
      button(
        sent ? "לשלוח עוד סוכן" : "לשלוח סוכן שיבנה את זה",
        "robot",
        () => void ask(desk, id).catch(complain),
        { class: sent ? "b" : "b main" },
      ),
    ),
  );
}
