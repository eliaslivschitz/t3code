import type { StudioModel } from "@t3tools/client-runtime/studio/protocol";
import type { Field, Options, Value } from "./board.ts";
import { button, fill, h, iconButton } from "./dom.ts";
import { select, type FieldEdit } from "./fields.ts";
import type { Chosen, ModelRow, See } from "./see.ts";
import type { Server } from "./server.ts";

type ModelField = Extract<Field, { readonly type: "model" }>;
type ModelsField = Extract<Field, { readonly type: "models" }>;
type ThreadField = Extract<Field, { readonly type: "thread" }>;
type ProjectsField = Extract<Field, { readonly type: "projects" }>;

/** More than this is searched and not only looked through. */
const MANY = 8;
const nothing = (text: string) => h("p", { class: "empty", role: "status" }, text);
const searchFor = (what: string, id?: string) =>
  h("input", { type: "search", id, dir: "auto", placeholder: what, "aria-label": what });

const keyOf = (c: Pick<Chosen, "instanceId" | "model">) => JSON.stringify([c.instanceId, c.model]);
const modelOf = (see: See, c: Chosen | null) =>
  c && see.providers.find((p) => p.id === c.instanceId)?.models.find((m) => m.slug === c.model);

/** Every model by its provider. One that is saved but gone stays, so opening a card changes nothing. */
function models(
  id: string,
  see: See,
  now: Chosen | null,
  {
    none,
    answers,
    same,
    label,
  }: { none?: string | undefined; answers?: boolean; same?: boolean; label?: string },
  set: (next: Chosen | null) => void,
) {
  const el = h(
    "select",
    {
      id,
      "aria-label": label,
      onchange: () => {
        if (!el.value) return set(null);
        const [instanceId, model] = JSON.parse(el.value) as [string, string];
        set({ instanceId, model });
      },
    },
    none === undefined && now
      ? undefined
      : h(
          "option",
          { value: "" },
          none ?? (see.providers.length ? "לבחור מודל" : (see.lost ?? "טוען מודלים")),
        ),
    now && !modelOf(see, now)
      ? h("option", { value: keyOf(now) }, `לא נמצא: ${now.model}`)
      : undefined,
    see.providers.map((p) => {
      if (same && p.id !== now?.instanceId) return undefined;
      const shown = p.models.filter(
        (m) => !answers || m.answers || (now?.instanceId === p.id && now.model === m.slug),
      );
      return shown.length
        ? h(
            "optgroup",
            { label: p.ready ? p.name : `${p.name} (לא זמין)` },
            shown.map((m) =>
              h("option", { value: keyOf({ instanceId: p.id, model: m.slug }) }, m.name),
            ),
          )
        : undefined;
    }),
  );
  el.value = now ? keyOf(now) : "";
  return el;
}
/** The options that the next model has too, such as the same effort. */
function carried(from: Chosen | null, to: StudioModel | null | undefined): Chosen["options"] {
  return from?.options?.filter(({ id, value }) => {
    const option = to?.options.find((o) => o.id === id);
    return option?.choices
      ? option.choices.some(([v]) => v === value)
      : option !== undefined && typeof value === "boolean";
  });
}

/** A model with its own options, such as how hard it thinks. */
export function modelField(f: ModelField, { value, set }: FieldEdit, see: See) {
  const now = (value ?? null) as Chosen | null,
    save = (next: Chosen | null) => set(next as unknown as Value, true),
    withOptions = (chosen: Chosen, options: NonNullable<Chosen["options"]>): Chosen => ({
      instanceId: chosen.instanceId,
      model: chosen.model,
      ...(options.length ? { options } : {}),
    });
  return h(
    "div",
    { class: "field" },
    h("label", { for: `f-${f.id}` }, f.label),
    models(
      `f-${f.id}`,
      see,
      now,
      { none: f.none, answers: f.answers === true, same: f.same === true },
      (next) => save(next && withOptions(next, carried(now, modelOf(see, next)) ?? [])),
    ),
    now &&
      modelOf(see, now)?.options.map((option) => {
        const chosen = now.options?.find((o) => o.id === option.id)?.value,
          name = `f-${f.id}-${option.id}`,
          choices: Options = option.choices ?? [
            ["true", "כן"],
            ["false", "לא"],
          ],
          usual = choices.find(([v]) => v === String(option.value ?? ""))?.[1];
        return h(
          "div",
          { class: "row" },
          h("label", { for: name, class: "dim small" }, option.label),
          select(
            name,
            [["", usual ? `כרגיל (${usual})` : "כרגיל"], ...choices],
            chosen === undefined ? "" : String(chosen),
            (v) => {
              const rest = (now.options ?? []).filter((o) => o.id !== option.id);
              save(
                withOptions(
                  now,
                  v ? [...rest, { id: option.id, value: option.choices ? v : v === "true" }] : rest,
                ),
              );
            },
          ),
        );
      }),
    f.hint ? h("small", {}, f.hint) : undefined,
  );
}

/** A list of models, each with a few words on when to use it. */
export function modelsField(f: ModelsField, { value, set }: FieldEdit, see: See) {
  let rows = (Array.isArray(value) ? value : []) as unknown as readonly ModelRow[];
  // A note is kept without drawing the list again, so what comes next starts from here.
  const save = (next: readonly ModelRow[], redraw = true) => {
      rows = next;
      set(next as unknown as Value, redraw);
    },
    edit = (i: number, part: Partial<ModelRow>, redraw?: boolean) =>
      save(
        rows.map((r, at) => (at === i ? { ...r, ...part } : r)),
        redraw,
      );
  return h(
    "div",
    { class: "field", role: "group", "aria-label": f.label },
    h("span", { class: "label" }, f.label),
    rows.length ? undefined : nothing("עוד לא נבחרו מודלים"),
    rows.map((row, i) => {
      const note = h("textarea", {
        rows: 2,
        dir: "auto",
        placeholder: "מתי להשתמש בו",
        "aria-label": "מתי להשתמש בו",
        value: row.note,
        onchange: () => edit(i, { note: note.value }, false),
      });
      return h(
        "div",
        { class: "model" },
        h(
          "div",
          { class: "row" },
          models(`f-${f.id}-${i}`, see, row.model, { label: `מודל ${i + 1}` }, (model) =>
            edit(i, { model }),
          ),
          iconButton("הסרת המודל", "trash", () => save(rows.filter((_, at) => at !== i))),
        ),
        note,
      );
    }),
    button("הוספת מודל", "plus", () => save([...rows, { model: null, note: "" }]), { class: "b" }),
    f.hint ? h("small", {}, f.hint) : undefined,
  );
}

/** One switch for each project, on all the computers that have it. */
export function projectsField(f: ProjectsField, { value, set }: FieldEdit, see: See) {
  const held = value as readonly string[],
    { known, lost } = see.projectRows(held),
    chip = (title: string, has: boolean, next: () => readonly string[]) =>
      h(
        "button",
        {
          type: "button",
          class: "chip",
          "aria-pressed": String(has),
          onclick: () => set(next(), true),
        },
        title,
      ),
    without = (ids: readonly string[]) => held.filter((id) => !ids.includes(id)),
    search = known.length > MANY ? searchFor("חיפוש פרויקט", `f-${f.id}`) : undefined,
    picks = h("div", { class: "picks" }),
    draw = () => {
      const q = search?.value.trim().toLowerCase() ?? "",
        fits = known.filter((p) => p.title.toLowerCase().includes(q));
      fill(
        picks,
        fits.map((p) =>
          chip(p.title, p.has, () => (p.has ? without(p.ids) : [...held, ...p.chosen])),
        ),
        lost.length && !q
          ? chip(
              lost.length > 1
                ? `${lost.length} פרויקטים שלא נמצאים עכשיו`
                : "פרויקט שלא נמצא עכשיו",
              true,
              () => without(lost),
            )
          : undefined,
        fits.length || (lost.length && !q)
          ? undefined
          : nothing(q ? "אין פרויקט כזה" : "אין פרויקטים"),
      );
    };
  search?.addEventListener("input", draw);
  draw();
  return h(
    "div",
    { class: "field", role: "group", "aria-label": f.label },
    h("span", { class: "label" }, f.label),
    see.get("projects.all") ? [search, picks] : nothing(see.lost ?? "טוען פרויקטים"),
    f.hint ? h("small", {}, f.hint) : undefined,
  );
}

/** Finds one chat by its name. */
export function threadField(
  f: ThreadField,
  { value, params, set }: FieldEdit,
  see: See,
  server: Server,
  reset?: HTMLButtonElement,
): HTMLElement {
  const id = `f-${f.id}`,
    projectId = f.project && params[f.project],
    found = h("div", { class: "found" }),
    search = searchFor("חיפוש שיחה", id),
    chosen = h("strong", { dir: "auto" }),
    now = typeof value === "string" ? value : "",
    name = () => {
      const known = see.threads.get(now);
      chosen.textContent = now
        ? known === null
          ? "השיחה כבר לא קיימת"
          : (known?.title ?? "")
        : f.none;
    };
  let asked = 0;
  const find = async () => {
    if (!found.childElementCount) fill(found, nothing("טוען שיחות"));
    const mine = ++asked,
      wanted = {
        text: search.value.trim(),
        limit: 8,
        ...(projectId ? { projectId: String(projectId) } : {}),
      },
      list = await (f.anywhere ? see.chats(wanted) : server.ask("threads.find", wanted)).catch(
        () => undefined,
      );
    if (mine !== asked) return;
    if (!list?.length) {
      fill(found, nothing(list ? "אין שיחה כזאת" : (see.lost ?? "לא הגיעה תשובה")));
      return;
    }
    for (const t of list) see.threads.set(t.id, t);
    fill(
      found,
      list
        .slice(0, wanted.limit)
        .map((t) =>
          h(
            "button",
            { type: "button", class: "item", onclick: () => set(t.id, true) },
            h(
              "span",
              { class: "grow" },
              h("strong", { dir: "auto" }, t.title),
              h("small", { dir: "auto" }, see.project(t.projectId)),
            ),
          ),
        ),
    );
  };
  search.addEventListener("input", () => void find());
  search.addEventListener("focus", () => void find());
  name();
  if (now && !see.threads.has(now))
    void (
      f.anywhere
        ? see.findChat(now)
        : server
            .ask("threads.find", { ids: [now] })
            .then(([thread]) => see.threads.set(now, thread ?? null))
    ).then(name, () => undefined);
  return h(
    "div",
    { class: "field" },
    h("label", { for: id }, f.label),
    h(
      "div",
      { class: "row" },
      h("span", { class: "grow" }, chosen),
      reset ?? (now ? iconButton(f.none, "close", () => set("", true)) : undefined),
    ),
    search,
    found,
    f.hint ? h("small", {}, f.hint) : undefined,
  );
}
