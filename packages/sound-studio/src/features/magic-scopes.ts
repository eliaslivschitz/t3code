import { count, h } from "../dom.ts";
import type { Doc, Docs, PipeDesk, Values } from "../pipe.ts";
import type { Source } from "../pipe-edit.ts";
import type { See } from "../see.ts";
import { PREFIX } from "./magic-stages.ts";

/** The canvas of what holds wherever nothing else was chosen. */
const ALL = "all",
  PROJECT = "project:",
  THREAD = "thread:",
  /** Before the computer that has it, because two of them can have the same project or chat. */
  AT = "@",
  /** The rules that a project or a chat chose itself, and what it is called. */
  OWN = "own",
  NAME = "name";
export const isAll = (doc: string) => doc === ALL || doc === "";
const isPlace = (at: string) => at.startsWith(PROJECT) || at.startsWith(THREAD),
  /** The place without its computer, as the app knows it. */
  placeIn = (doc: string) => doc.slice(0, doc.lastIndexOf(AT));
export const projectIn = (doc: string) =>
  doc.startsWith(PROJECT) ? placeIn(doc).slice(PROJECT.length) : undefined;
export const threadIn = (doc: string) =>
  doc.startsWith(THREAD) ? placeIn(doc).slice(THREAD.length) : undefined;

/** Where the rules of a canvas are. `shared` are settings that are the same in every place. */
export const sourcesOf = (
  doc: string,
  rules: readonly string[],
  shared: readonly string[],
): readonly Source[] =>
  isAll(doc)
    ? [{ from: "settings", paths: [...rules, ...shared] }]
    : [
        { from: "magic.rules", about: placeIn(doc), paths: [...rules, OWN, NAME] },
        { from: "settings", paths: shared },
      ];

const some = (n: number) => (n === 1 ? "כלל אחד משלו" : `${count(n)} כללים משלו`),
  someOfChat = (n: number) => (n === 1 ? "כלל אחד משלה" : `${count(n)} כללים משלה`);

/** Show a synced project once. Keep an open link on its exact target so its draft stays put. */
function projectsOf(see: See): readonly Doc[] {
  const told = new Map((see.each("magic.scopes") ?? []).map(({ env, data }) => [env, data])),
    found = (see.get("projects.all") ?? []).flatMap(({ title, on }) => {
      const here = on.flatMap(({ env, id }) => {
        const project = told.get(env)?.projects.find((p) => p.id === id);
        return project ? [{ ...project, env, id: PROJECT + id + AT + env }] : [];
      });
      const groups = new Map<string, typeof here>();
      for (const place of here) {
        const key = place.key ?? (place.title === undefined ? "" : place.id);
        const group = groups.get(key) ?? [];
        group.push(place);
        groups.set(key, group);
      }
      return [...groups.values()].flatMap((copies) => {
        const selected = copies.find((place) => place.id === see.doc) ?? see.usual(copies);
        return selected
          ? [
              {
                ...selected,
                title: groups.size > 1 ? (selected.title ?? title) : title,
                separate: groups.size > 1,
              },
            ]
          : [];
      });
    });
  return found
    .toSorted((a, b) => Number(b.own > 0) - Number(a.own > 0) || a.title.localeCompare(b.title))
    .map(({ env, id, own, title, separate }) => ({
      id,
      env,
      title,
      note: [`פרויקט · ${own ? some(own) : "כמו בכל המקומות"}`, separate ? see.nameOf(env) : ""]
        .filter(Boolean)
        .join(" · "),
      bare: own === 0,
    }));
}
const chatsOf = (see: See): readonly Doc[] =>
  (see.each("magic.scopes") ?? []).flatMap(({ env, data }) =>
    data.threads.map(({ id, title, projectId, own }) => ({
      id: THREAD + id + AT + env,
      env,
      title,
      note: [`שיחה ב־${see.project(projectId)}`, own ? someOfChat(own) : "כמו בפרויקט"]
        .filter(Boolean)
        .join(" · "),
      bare: own === 0,
    })),
  );

const nameIn = (values: Values | undefined) =>
  typeof values?.[NAME] === "string" ? values[NAME] : undefined;
export const DOCS: Docs = {
  title: "איפה הכללים האלה חלים",
  list(see, base) {
    const listed = [
        {
          id: ALL,
          title: "כללי",
          note: "בכל פרויקט ובכל שיחה שלא נבחר בהם משהו אחר",
          bare: true,
        },
        ...projectsOf(see),
        ...chatsOf(see),
      ],
      name = nameIn(base);
    if (!see.each("magic.scopes")) return undefined;
    // A link can open a chat that is too old for the list.
    return name === undefined || listed.some((d) => d.id === see.doc)
      ? listed
      : [
          ...listed,
          {
            id: see.doc,
            ...(see.env ? { env: see.env } : {}),
            title: name,
            note: projectIn(see.doc) === undefined ? "שיחה" : "פרויקט",
          },
        ];
  },
  first: () => ALL,
  opens: (at, env) => (at === ALL ? ALL : isPlace(at) ? at + AT + (env ?? "") : undefined),
  on: (doc) => (isPlace(doc) ? doc.slice(doc.lastIndexOf(AT) + AT.length) : undefined),
  gone: "מה שפתחת כאן לא נמצא במחשב הזה, ולא השתנה כלום. צריך לבחור איפה לשנות את הכללים.",
  newId: () => ALL,
  has: (values, doc) => doc !== "" && (isAll(doc) || values[OWN] !== null),
  without: (values, doc) => (isAll(doc) ? undefined : { ...values, [OWN]: [] }),
  final:
    "כל מה שנבחר רק כאן יימחק, ואי אפשר להחזיר אותו. מעכשיו זה יעבוד לפי מה שנקבע במקום הרחב יותר.",
  clears: {
    label: "לבטל את הכללים המיוחדים",
    ask: (title) => `לבטל את הכללים המיוחדים של "${title}"?`,
    done: (title) => `ב"${title}" אין יותר כללים מיוחדים`,
  },
  starts: [],
};

/** Says on an open card of a project or a chat whether what it holds was chosen there. */
export function originOf({ doc, base }: PipeDesk, paths: readonly string[]) {
  if (isAll(doc) || !base || !paths.length) return undefined;
  const own = (base[OWN] ?? []) as readonly string[],
    project = projectIn(doc) !== undefined,
    chosen = paths.some((path) => own.includes(path.slice(PREFIX.length)));
  return h(
    "p",
    { class: "dim small" },
    chosen
      ? `נקבע במיוחד ${project ? "לפרויקט הזה" : "לשיחה הזאת"}`
      : project
        ? "כמו בכללי. שינוי כאן יחול רק על הפרויקט הזה"
        : "כמו בפרויקט. שינוי כאן יחול רק על השיחה הזאת",
  );
}
