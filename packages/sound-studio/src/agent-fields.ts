import { choicesOf, type Field, type Options, type Params, type Value } from "./board.ts";
import type { Chosen, ModelRow, See } from "./see.ts";
import type { Server } from "./server.ts";

const MOST = 40;
/** The first ones of a list, and how many there are after them. */
export const few = (list: readonly string[], most = MOST) =>
  list.length > most ? [...list.slice(0, most), `${list.length - most} more`] : list;

/** Something an agent asked for that a person could not do on the canvas either, and what can be done. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- The page's code is plain TypeScript, without Effect.
export class Impossible extends Error {
  constructor(why: string, possible: readonly string[] = []) {
    super(possible.length ? `${why} Possible: ${few(possible).join(", ")}.` : why);
  }
}

interface Around {
  readonly see: See;
  readonly server: Server;
}
const choice = ([value, label]: Options[number]) =>
    value === label ? value : `${JSON.stringify(value)} (${label})`,
  /** A choice by its value, or by a label that only one of them has. */
  chosenOf = (f: Field, options: Options, wanted: unknown, kept: readonly string[]) => {
    const named = options.filter(([, label]) => label === wanted),
      found =
        options.find(([value]) => value === wanted)?.[0] ??
        kept.find((value) => value === wanted) ??
        (named.length === 1 ? named[0]![0] : undefined);
    if (found === undefined)
      throw new Impossible(
        options.length
          ? `"${f.id}" has no choice ${JSON.stringify(wanted)}.`
          : `Which choices "${f.id}" has is not known here.`,
        options.map(choice),
      );
    return found;
  };

function modelOf(raw: unknown, answers: boolean, now: Chosen | null, see: See): Chosen {
  const { instanceId, model, options } = (raw ?? {}) as Partial<Chosen>,
    provider = see.providers.find((p) => p.id === instanceId),
    suits = (p: See["providers"][number]) =>
      p.models.filter(
        (m) => !answers || m.answers || (now?.instanceId === p.id && now.model === m.slug),
      );
  if (!provider)
    throw new Impossible(
      'A model is {"instanceId", "model", "options"?: [{"id", "value"}]}, with an instanceId from here.',
      see.providers.map((p) => p.id),
    );
  const found = suits(provider).find((m) => m.slug === model);
  if (!found)
    throw new Impossible(
      `${provider.id} has no model ${JSON.stringify(model)} for this.`,
      suits(provider).map((m) => m.slug),
    );
  for (const option of options ?? []) {
    const known = found.options.find((o) => o.id === option.id);
    if (!known)
      throw new Impossible(
        `${found.slug} has no option ${JSON.stringify(option.id)}.`,
        found.options.map((o) => o.id),
      );
    if (
      known.choices
        ? !known.choices.some(([v]) => v === option.value)
        : typeof option.value !== "boolean"
    )
      throw new Impossible(
        `"${known.id}" of ${found.slug} cannot be ${JSON.stringify(option.value)}.`,
        known.choices?.map(choice) ?? ["true", "false"],
      );
  }
  return { instanceId: provider.id, model: found.slug, ...(options?.length ? { options } : {}) };
}

const SHAPES = {
  time: [/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM"],
  "datetime-local": [/^\d{4}-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d$/, "YYYY-MM-DDTHH:MM"],
} as const;

/** What a field keeps for this value, the way its control on the page would have kept it. */
export async function valueFor(
  f: Field,
  raw: unknown,
  params: Params,
  { see, server }: Around,
): Promise<Value> {
  const now = params[f.id],
    no = (what: string) => new Impossible(`"${f.id}" (${f.label}) takes ${what}.`);
  if (raw === null && f.unset !== undefined) return null;
  switch (f.type) {
    case "toggle":
      if (typeof raw !== "boolean") throw no("true or false");
      return raw;
    case "number":
    case "range": {
      const step = f.type === "range" ? f.step : 1,
        steps = typeof raw === "number" ? (raw - f.min) / step : NaN;
      if (
        typeof raw !== "number" ||
        raw < f.min ||
        raw > f.max ||
        Math.abs(steps - Math.round(steps)) > 1e-6
      )
        throw no(`a number from ${f.min} to ${f.max}${step === 1 ? "" : ` in steps of ${step}`}`);
      return raw;
    }
    case "select":
      return chosenOf(f, choicesOf(f.options, params), raw, typeof now === "string" ? [now] : []);
    case "many": {
      if (!Array.isArray(raw)) throw no("a list");
      const options = choicesOf(f.options, params),
        kept = (Array.isArray(now) ? now : []) as readonly string[],
        chosen = new Set(raw.map((v) => chosenOf(f, options, v, kept)));
      // In the order of the list, like the page.
      return [...new Set([...options.map(([v]) => v), ...kept])].filter((v) => chosen.has(v));
    }
    case "projects": {
      if (!Array.isArray(raw)) throw no("a list");
      const held = (now ?? []) as readonly string[],
        { known, lost } = see.projectRows(held),
        options = known.map((p) => [p.name, p.title] as const),
        named = raw.map((v) =>
          chosenOf(f, options, known.find((p) => p.ids.includes(v))?.name ?? v, []),
        ),
        chosen = known.filter((p) => named.includes(p.name));
      // What stands for a project that is not known here stays, or a rule would be lost there.
      return [
        ...held.filter((id) => lost.includes(id) || chosen.some((p) => p.ids.includes(id))),
        ...chosen.flatMap((p) => (p.has ? [] : p.chosen)),
      ];
    }
    case "text": {
      if (typeof raw !== "string" || /[\r\n]/.test(raw)) throw no("one line of text");
      const [shape, said] = f.input ? SHAPES[f.input] : [];
      if (shape && !shape.test(raw)) throw no(`text like ${said}`);
      return raw;
    }
    case "area":
      if (typeof raw !== "string") throw no("text");
      return raw;
    case "model":
      if (raw === null && f.none !== undefined) return null;
      return modelOf(
        raw,
        f.answers === true,
        (now ?? null) as Chosen | null,
        see,
      ) as unknown as Value;
    case "models":
      if (!Array.isArray(raw)) throw no('a list of {"model", "note"}');
      return raw.map((row: Partial<ModelRow> | null) => ({
        model: modelOf(row?.model, false, null, see),
        note: String(row?.note ?? ""),
      })) as unknown as Value;
    case "thread": {
      if (raw === null || raw === "") return "";
      const projectId = f.project ? params[f.project] : undefined,
        inside = projectId ? { projectId: String(projectId) } : {},
        [found] = await server.ask("threads.find", { ids: [String(raw)] });
      if (!found || (projectId && found.projectId !== projectId)) {
        const like = await server.ask("threads.find", { text: String(raw), limit: 8, ...inside });
        throw new Impossible(
          `"${f.id}" takes the id of a chat${projectId ? " in the project of this card" : ""}, and ${JSON.stringify(raw)} is none.`,
          like.map((t) => choice([t.id, t.title])),
        );
      }
      see.threads.set(found.id, found);
      return found.id;
    }
    default:
      throw new Impossible(`"${f.id}" can only be changed on the canvas itself.`);
  }
}

/** Everything a field can hold, for an agent that is about to fill it. */
export function described(f: Field, params: Params, see: See) {
  const said = {
    id: f.id,
    label: f.label,
    ...(f.hint ? { hint: f.hint } : {}),
    ...(f.agents ? { howTo: f.agents } : {}),
    kind: f.type,
    value: params[f.id] ?? null,
    ...(f.unset === undefined ? {} : { null: f.unset }),
  };
  // Something else on the card has to make it matter first, and its choices may need that too.
  if (f.when?.(params) === false) return { ...said, hidden: true };
  switch (f.type) {
    case "number":
    case "range":
      return {
        ...said,
        min: f.min,
        max: f.max,
        ...(f.type === "range" && f.step !== 1 ? { step: f.step } : {}),
        ...(f.unit ? { unit: f.unit } : {}),
      };
    case "select":
    case "many":
      return { ...said, choices: few(choicesOf(f.options, params).map(choice)) };
    case "projects": {
      const { known, lost } = see.projectRows((params[f.id] ?? []) as readonly string[]);
      return {
        ...said,
        value: known.filter((p) => p.has).map((p) => p.name),
        ...(lost.length ? { stay: `${lost.length} that only other computers know` } : {}),
        choices: few(known.map((p) => choice([p.name, p.title]))),
      };
    }
    case "text":
      return { ...said, like: f.input ? SHAPES[f.input][1] : f.placeholder };
    case "area":
      return { ...said, like: f.placeholder };
    case "model":
    case "thread":
      return { ...said, ...(f.none === undefined ? {} : { null: f.none }) };
    default:
      return said;
  }
}
