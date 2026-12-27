import type { StudioChange } from "@t3tools/client-runtime/studio/protocol";
import type { BoardNode, Graph } from "../board.ts";
import { count, fill, h } from "../dom.ts";
import type { Note, Reading, Values } from "../pipe.ts";
import { line, type Tab } from "../pipe-panel.ts";
import type { See } from "../see.ts";
import {
  nameOf,
  some,
  rowsOf,
  chain,
  isAll,
  LIST,
  SETTLED,
  SETUP,
  shownIn,
} from "./actions-saved.ts";

export type ActionListOrigin = "general" | "project-own" | "project-inherits";

export interface PreviewManualAction {
  readonly order: number;
  readonly nodeId: string;
  readonly name: string;
  readonly command: string;
  readonly shortcut: string | null;
  readonly stopOnSettle: boolean;
  readonly previewUrl: string | null;
  readonly autoOpenPreview: boolean;
  readonly runsOnSetup: boolean;
  readonly runsOnSettle: boolean;
  readonly shadowedMoments: readonly (typeof SETUP | typeof SETTLED)[];
  readonly problem: string | null;
}

export interface PreviewAutoTrigger {
  readonly moment: typeof SETUP | typeof SETTLED;
  readonly title: string;
  readonly when: string;
  readonly workingDirectoryRule: string;
  readonly winner: {
    readonly nodeId: string;
    readonly name: string;
    readonly command: string;
    readonly wait: boolean | null;
    readonly stopOnSettle: boolean;
    readonly problem: string | null;
  } | null;
  readonly shadowed: readonly { readonly nodeId: string; readonly name: string }[];
}

export interface ActionsPreview {
  readonly ready: boolean;
  readonly doc: string;
  readonly scopeTitle: string;
  readonly origin: ActionListOrigin;
  readonly originLabel: string;
  readonly draftState: "draft" | "saved";
  readonly draftLabel: string;
  readonly generalAdoptionNote: string | null;
  /** Always null in Studio because the studio protocol never exposes host filesystem paths. */
  readonly workingDirectoryPath: string | null;
  readonly workingDirectoryNote: string;
  readonly problems: readonly Note[];
  readonly manual: readonly PreviewManualAction[];
  readonly automatic: readonly [PreviewAutoTrigger, PreviewAutoTrigger];
  readonly stopOnSettle: readonly { readonly nodeId: string; readonly name: string }[];
  readonly safetyNote: string;
}

const textOf = (node: BoardNode, key: string) => String(node.params[key] ?? "").trim();

function generalAdoption(see: See): string | null {
  const rows = rowsOf(see);
  if (!rows?.length) return null;
  const own = rows.filter((r) => r.own !== null).length,
    following = rows.length - own;
  const parts = [
    following
      ? `${following === 1 ? "פרויקט אחד" : `${count(following)} פרויקטים`} לפי הרשימה הכללית`
      : "",
    own ? `${own === 1 ? "פרויקט אחד" : `${count(own)} פרויקטים`} עם רשימה משלו` : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

/**
 * Pure read-only preview of the current actions draft. Never runs commands, never mutates settings,
 * and never invents a filesystem working directory path that Studio does not know.
 */
export function previewActions(input: {
  readonly graph: Graph;
  readonly base: Values | undefined;
  readonly see: See;
  readonly doc: string;
  readonly reading: Reading;
  readonly changes: readonly StudioChange[];
}): ActionsPreview {
  const { graph, base, see, doc, reading, changes } = input,
    all = isAll(doc),
    listNode = graph.nodes.find((n) => n.id === LIST),
    ready = base !== undefined && listNode !== undefined,
    scopeTitle = all ? "הרשימה הכללית" : `פרויקט: ${see.project(doc)}`,
    cards = chain(graph),
    problemsByNode = new Map(
      reading.problems.flatMap((p) => (p.node ? [[p.node, p.text] as const] : [])),
    ),
    usesOwn = all ? false : listNode?.params.use === "own",
    wasOwn = base ? shownIn(base).own : false,
    origin: ActionListOrigin = all ? "general" : usesOwn ? "project-own" : "project-inherits",
    originLabel =
      origin === "general"
        ? "ברירת מחדל לכל פרויקט שאין לו רשימה משלו"
        : origin === "project-own"
          ? wasOwn
            ? "רשימה של הפרויקט (דורסת את הרשימה הכללית)"
            : "תהפוך לרשימה של הפרויקט בשמירה (תדרוס את הרשימה הכללית)"
          : wasOwn
            ? "חוזרת לרשימה הכללית בשמירה (הרשימה הפרטית תימחק)"
            : "בירושה מהרשימה הכללית",
    draftState = changes.length > 0 ? "draft" : "saved",
    draftLabel =
      changes.length > 0
        ? "לפי הטיוטה הנוכחית (כולל שינויים שטרם נשמרו)"
        : "לפי ההגדרות השמורות עכשיו",
    setupMatches = cards.filter((n) => n.params[SETUP] === true),
    settleMatches = cards.filter((n) => n.params[SETTLED] === true),
    [setupWinner, ...setupShadowed] = setupMatches,
    [settleWinner, ...settleShadowed] = settleMatches;

  const manual: PreviewManualAction[] = cards.map((node, index) => {
    const previewUrl = textOf(node, "preview") || null,
      shortcut = textOf(node, "keys").toLowerCase() || null,
      shadowedMoments: (typeof SETUP | typeof SETTLED)[] = [];
    if (setupShadowed.includes(node)) shadowedMoments.push(SETUP);
    if (settleShadowed.includes(node)) shadowedMoments.push(SETTLED);
    return {
      order: index + 1,
      nodeId: node.id,
      name: nameOf(node),
      command: textOf(node, "command"),
      shortcut,
      stopOnSettle: node.params.stop === true,
      previewUrl,
      autoOpenPreview: previewUrl !== null && node.params.open === true,
      runsOnSetup: setupWinner === node,
      runsOnSettle: settleWinner === node,
      shadowedMoments,
      problem: problemsByNode.get(node.id) ?? null,
    };
  });

  const automatic: readonly [PreviewAutoTrigger, PreviewAutoTrigger] = [
    {
      moment: SETUP,
      title: "תיקייה חדשה לשיחה",
      when: "רצה כשיוצרים או משחזרים תיקיית עבודה נפרדת לשיחה.",
      workingDirectoryRule:
        "תיקיית עבודה: התיקייה הנפרדת החדשה של השיחה (הנתיב נקבע ביצירה ואינו זמין כאן).",
      winner: setupWinner
        ? {
            nodeId: setupWinner.id,
            name: nameOf(setupWinner),
            command: textOf(setupWinner, "command"),
            wait: setupWinner.params.wait === true,
            stopOnSettle: setupWinner.params.stop === true,
            problem: problemsByNode.get(setupWinner.id) ?? null,
          }
        : null,
      shadowed: setupShadowed.map((n) => ({ nodeId: n.id, name: nameOf(n) })),
    },
    {
      moment: SETTLED,
      title: "כשהשיחה נסגרת",
      when: "רצה אוטומטית רק בסגירת שיחה עם תיקייה נפרדת, ואחרי שגם שיחות פתוחות אחרות באותה תיקייה נסגרות.",
      workingDirectoryRule: "תיקיית עבודה: התיקייה הנפרדת של השיחה בלבד (הנתיב אינו זמין כאן).",
      winner: settleWinner
        ? {
            nodeId: settleWinner.id,
            name: nameOf(settleWinner),
            command: textOf(settleWinner, "command"),
            wait: null,
            stopOnSettle: settleWinner.params.stop === true,
            problem: problemsByNode.get(settleWinner.id) ?? null,
          }
        : null,
      shadowed: settleShadowed.map((n) => ({ nodeId: n.id, name: nameOf(n) })),
    },
  ];

  const stopOnSettle = cards
    .filter((n) => n.params.stop === true)
    .map((n) => ({ nodeId: n.id, name: nameOf(n) }));

  return {
    ready,
    doc,
    scopeTitle,
    origin,
    originLabel,
    draftState,
    draftLabel,
    generalAdoptionNote: all ? generalAdoption(see) : null,
    workingDirectoryPath: null,
    workingDirectoryNote:
      "תיקיית העבודה המדויקת אינה זמינה בסטודיו. הפעלה ידנית רצה בתיקיית השיחה (או בתיקייה הנפרדת שלה); פעולות אוטומטיות רצות רק בתיקייה נפרדת של שיחה.",
    problems: reading.problems,
    manual,
    automatic,
    stopOnSettle,
    safetyNote: "תצוגה מקדימה לקריאה בלבד של הטיוטה הנוכחית. שום פקודה לא רצה ושום הגדרה לא נשמרת.",
  };
}

function commandLine(command: string) {
  return command
    ? h(
        "small",
        {
          dir: "ltr",
          class: "detail",
          style: "white-space:pre-wrap;font-family:var(--font-mono,ui-monospace,monospace)",
        },
        command,
      )
    : h("small", { class: "bad" }, "חסרה פקודה");
}

function renderManualRow(item: PreviewManualAction, goTo: (nodeId: string) => void) {
  const notes: string[] = [];
  if (item.runsOnSetup) notes.push("רצה לבד בתיקייה חדשה");
  if (item.runsOnSettle) notes.push("רצה לבד כשהשיחה נסגרת");
  if (item.stopOnSettle) notes.push("נעצרת כשהשיחה נסגרת");
  if (item.shortcut) notes.push(`קיצור: ${item.shortcut}`);
  if (item.previewUrl)
    notes.push(
      item.autoOpenPreview
        ? `תצוגה (${item.previewUrl}) נפתחת בהפעלה ידנית באפליקציית המחשב`
        : `כתובת לתצוגה: ${item.previewUrl} (באפליקציית המחשב בלבד)`,
    );

  return h(
    "button",
    { type: "button", class: "item", onclick: () => goTo(item.nodeId) },
    h(
      "span",
      { class: "grow" },
      h("strong", {}, `${count(item.order)}. ${item.name}`),
      commandLine(item.command),
      notes.length ? h("small", {}, notes.join(" · ")) : undefined,
      item.problem ? h("small", { class: "bad" }, `לתקן: ${item.problem}`) : undefined,
    ),
  );
}

/** Read-only Hebrew preview tab of resolved manual & automatic project actions for the current draft. */
export const ACTIONS_PREVIEW: Tab = {
  id: "preview",
  title: "תצוגה מקדימה",
  open(desk) {
    const body = h("div", { class: "pipe-summary" }),
      el = h("div", { class: "pipe-state" }, body);

    return {
      el,
      update() {
        const view = previewActions({
          graph: desk.board.graph,
          base: desk.base,
          see: desk.see,
          doc: desk.doc,
          reading: desk.reading,
          changes: desk.changes,
        });
        if (!view.ready) {
          fill(body, h("p", { class: "empty" }, "טוען את הפעולות..."));
          return;
        }
        const goTo = (id: string) => desk.goTo(id);

        fill(
          body,
          h("h3", {}, "הטיוטה הנוכחית"),
          line(
            desk,
            { node: LIST, text: `${view.originLabel} · ${view.draftLabel}` },
            { title: view.scopeTitle },
          ),
          view.generalAdoptionNote
            ? h(
                "div",
                { class: "item" },
                h("span", { class: "grow" }, h("small", {}, view.generalAdoptionNote)),
              )
            : undefined,
          h(
            "div",
            { class: "item" },
            h(
              "span",
              { class: "grow" },
              h("strong", {}, "תיקיית עבודה"),
              h("small", {}, view.workingDirectoryNote),
            ),
          ),
          view.problems.length
            ? h(
                "small",
                { class: "bad" },
                `יש ${view.problems.length === 1 ? "בעיה אחת" : `${count(view.problems.length)} בעיות`} בטיוטה שיידרשו תיקון לפני שמירה.`,
              )
            : undefined,

          h("h3", {}, "ריצה אוטומטית"),
          view.automatic.map((trigger) => {
            const { winner } = trigger;
            const waitNote =
              winner?.wait === true
                ? "ממתינה לפני הסוכן (אם תיכשל, הסוכן לא יתחיל)"
                : winner?.wait === false
                  ? "רצה ברקע (הסוכן לא מחכה לסיום)"
                  : "";
            const meta = [
              waitNote,
              winner?.stopOnSettle ? "נעצרת כשהשיחה נסגרת" : "",
              trigger.when,
              trigger.workingDirectoryRule,
            ]
              .filter(Boolean)
              .join(" · ");
            return [
              h(
                "button",
                {
                  type: "button",
                  class: "item",
                  onclick: () => goTo(winner ? winner.nodeId : trigger.moment),
                },
                h(
                  "span",
                  { class: "grow" },
                  h(
                    "strong",
                    {},
                    winner
                      ? `${trigger.title}: ${winner.name}`
                      : `${trigger.title}: לא נבחרה פעולה`,
                  ),
                  winner ? commandLine(winner.command) : undefined,
                  h("small", {}, meta),
                  winner?.problem
                    ? h("small", { class: "bad" }, `לתקן: ${winner.problem}`)
                    : undefined,
                ),
              ),
              trigger.shadowed.map((skipped) =>
                line(
                  desk,
                  {
                    node: skipped.nodeId,
                    text: `לא תרוץ לבד (${trigger.title}), כי "${winner!.name}" לפניה ברשימה`,
                  },
                  { title: skipped.name, look: "warn" },
                ),
              ),
            ];
          }),

          view.stopOnSettle.length
            ? [
                h("h3", {}, "נעצרות כשהשיחה נסגרת"),
                view.stopOnSettle.map((item) =>
                  line(
                    desk,
                    { node: item.nodeId, text: "הטרמינל של הפקודה נסגר אוטומטית כשהשיחה נסגרת" },
                    { title: item.name },
                  ),
                ),
              ]
            : undefined,

          h("h3", {}, `פקודות ידניות לפי סדר התפריט (${some(view.manual.length)})`),
          view.manual.length
            ? view.manual.map((item) => renderManualRow(item, goTo))
            : h("p", { class: "empty" }, "אין פעולות ברשימה הזו"),

          h("p", { class: "dim small about" }, view.safetyNote),
        );
      },
    };
  },
};
