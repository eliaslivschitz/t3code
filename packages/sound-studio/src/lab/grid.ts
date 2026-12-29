import type { SpeechSteps } from "@t3tools/contracts/speechSteps";
import { requiresVoice } from "@t3tools/sound-studio/steps";
import { choicesOf, defaults } from "../board.ts";
import { cardsOn } from "../features/dictation-cards.ts";
import { DEFS, type NodeDef } from "../registry.ts";
import type { Combo, Grid, Matrix, Option, Value } from "./types.ts";

/** More would run for hours on a phone. */
export const MOST_COMBOS = 100;
export const GRID: Grid = [
  [{}, { card: "highpass", params: { low: [150, 90, 250] } }],
  [
    {},
    {
      card: "gtcrn",
      params: {
        strength: [1, 0.7, 0.5],
        adaptive: [false, true],
        when: ["always", "noisy"],
        below: [8, 14],
      },
    },
    { card: "dpdfnet", params: { strength: [1, 0.7], when: ["always", "noisy"], below: [8, 14] } },
  ],
  [
    {},
    {
      card: "voiceprint",
      params: {
        threshold: [0.45, 0.35, 0.55],
        span: [1.5, 3],
        continuous: [true, false],
        model: ["spk-base", "spk-v2"],
      },
    },
  ],
  [
    { card: "zipformer", params: { pause: [1, 0.6, 1.5], early: [false, true] } },
    { card: "whisper" },
  ],
];

/** 53 bits of a text, for names and not for security (cyrb53). */
export function hash(text: string) {
  let a = 0xdeadbeef,
    b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(16).padStart(14, "0");
}

/** With the settings and conditions that only a dictation has. None of them asks what the app says. */
const CARDS = new Map(cardsOn(undefined!).map((def) => [def.type, def] as const));
const effective = (type: string, params: Readonly<Record<string, unknown>>) => {
  const def = CARDS.get(type);
  return { ...(def && defaults(def)), ...params } as Record<string, Value>;
};
/** A setting that its card hides does nothing with the others as they are. */
const works = (type: string, id: string, params: Readonly<Record<string, Value>>) =>
  CARDS.get(type)
    ?.fields.find((f) => f.id === id)
    ?.when?.(params) !== false;
const ENDS = ["draft", "other-voices"];
interface Card {
  readonly type: string;
  readonly params: Readonly<Record<string, unknown>>;
}
type Voices = SpeechSteps["voices"];
const sounds = new WeakMap<NonNullable<Voices>[string], string>();
/** A voice by its sound, which is long and the same in every way that is drawn. */
function soundOf(voices: Voices, who: unknown) {
  const voice = voices?.[String(who)];
  if (!voice) return who;
  const known = sounds.get(voice) ?? hash(voice.sound);
  sounds.set(voice, known);
  return known;
}
/** What a card does by itself: only the settings that count. The mark of doubtful words changes none. */
function settled({ type, params: given }: Card, voices: Voices) {
  const params = ENDS.includes(type) ? {} : effective(type, given);
  return Object.entries(params)
    .filter(([id]) => id !== "doubt" && works(type, id, params))
    .map(([k, v]) => [k, k === "who" ? soundOf(voices, v) : v] as const)
    .toSorted(([a], [b]) => (a < b ? -1 : 1));
}
/** What a graph does, without the names, places and order of its cards. */
export function canonical({ nodes, wires, voices }: SpeechSteps) {
  const seen = new Map<string, string>();
  const describe = (id: string): string => {
    const known = seen.get(id);
    if (known !== undefined) return known;
    seen.set(id, "loop");
    const node = nodes.find((n) => n.id === id),
      type = node?.type ?? id,
      listed = settled({ type, params: node?.params ?? {} }, voices),
      from = wires
        .filter((w) => w.to === id)
        .map((w) => `${w.in}<${w.out}:${describe(w.from)}`)
        .toSorted(),
      text = `${type}${JSON.stringify(listed)}[${from.join()}]`;
    seen.set(id, text);
    return text;
  };
  return [
    describe("draft"),
    ...nodes.filter((n) => n.type === "other-voices").map((n) => describe(n.id)),
  ].join("|");
}
type Cards = { readonly nodes: readonly Card[]; readonly voices?: Voices };
const listens = (node: Card) => requiresVoice({ nodes: [{ id: "", ...node }], wires: [] });
/** Which checks of whose voice stand in a way, however strict they are. "" for none. */
export const checksOf = ({ nodes, voices }: Cards) =>
  nodes
    .filter(listens)
    .map(({ type, params: { who } }) => `${type}:${soundOf(voices, who)}`)
    .toSorted()
    .join();
/** All that decides whose words pass: the checks, and the gates that they open, with their settings. */
export const gateOf = ({ nodes, voices }: Cards) =>
  nodes
    .filter(
      (n) =>
        listens(n) ||
        [...(DEFS.get(n.type)?.inputs ?? []), ...(DEFS.get(n.type)?.outputs ?? [])].some(
          (p) => p.kind === "gate",
        ),
    )
    .map((n) => `${n.type}${JSON.stringify(settled(n, voices))}`)
    .toSorted()
    .join();
const cardsOf = ({ nodes }: SpeechSteps) =>
  nodes.filter((n) => !["mic", "engine", ...ENDS].includes(n.type)).length;
const comboOf = (steps: SpeechSteps, title: string): Combo => ({
  id: hash(canonical(steps)),
  title,
  steps,
  cards: cardsOf(steps),
});

interface Pick {
  readonly def?: NodeDef;
  readonly params: Readonly<Record<string, Value>>;
  /** In words, what is not as it is now. */
  readonly changes: readonly string[];
}
const shown = (def: NodeDef, id: string, value: Value) => {
  const field = [...def.fields, ...CARDS.get(def.type)!.fields].find((f) => f.id === id),
    label = field?.label ?? id;
  if (typeof value === "boolean") return `${label}: ${value ? "כן" : "לא"}`;
  const named =
    field?.type === "select" && choicesOf(field.options, {}).find(([v]) => v === value)?.[1];
  return `${label} ${named || value}`;
};
/** Every setting of the options of one place. What is there now comes first, with no change. */
function picksOf(options: readonly Option[], base: SpeechSteps, who: string) {
  const now = options
    .flatMap(({ card }) => (card ? base.nodes.filter((n) => n.type === card) : []))
    .at(0);
  const picks = options.flatMap(({ card, params = {} }): Pick[] => {
    if (card === undefined)
      return [{ params: {}, changes: now ? [`בלי ${DEFS.get(now.type)!.title}`] : [] }];
    const def = DEFS.get(card)!,
      here = now?.type === card ? effective(card, now.params) : undefined,
      start: Pick = {
        def,
        params: { ...here, ...(def.voice && { who: here?.who || who }) },
        changes: here ? [] : [now ? `${def.title} במקום ${DEFS.get(now.type)!.title}` : def.title],
      };
    const usual = (id: string) => here?.[id] ?? params[id]![0]!;
    return Object.entries(params)
      .reduce<Pick[]>(
        (list, [id, tried]) =>
          list.flatMap((pick) =>
            [...new Set([usual(id), ...tried])].map((value) => ({
              ...pick,
              params: { ...pick.params, [id]: value },
              changes:
                value === usual(id) ? pick.changes : [...pick.changes, shown(def, id, value)],
            })),
          ),
        [start],
      )
      .filter((pick) =>
        Object.keys(params).every(
          (id) => pick.params[id] === usual(id) || works(card, id, effective(card, pick.params)),
        ),
      );
  });
  return picks.toSorted((a, b) => a.changes.length - b.changes.length);
}

/** One way from the microphone to the draft. A card that answers yes or no opens a gate there. */
function draw(picks: readonly Pick[], base: SpeechSteps): SpeechSteps {
  const nodes: SpeechSteps["nodes"][number][] = [],
    wires: SpeechSteps["wires"][number][] = [];
  let at = "mic";
  const add = (type: string, params: Pick["params"] = {}) => {
    const like = base.nodes.find((n) => n.type === type)?.params;
    nodes.push({ id: type, type, params: { ...effective(type, { ...like, ...params }) } });
    wires.push({ from: at, out: "out", to: type, in: "in" });
    return type;
  };
  for (const { def, params } of picks) {
    if (!def) continue;
    const id = add(def.type, params);
    if (def.outputs[0]?.kind === "gate") {
      at = add("gate-audio");
      wires.push({ from: id, out: "out", to: at, in: "gate" });
    } else at = id;
  }
  wires.push({ from: at, out: "out", to: "draft", in: "in" });
  return { nodes, wires, ...(base.voices && { voices: base.voices }) };
}

/**
 * What to try, in a fixed order: what is saved now, then everything with one change from it, then
 * two, and so on. Where the limit cuts a group of the same size, it takes from all along the group.
 * A way that lets in only some voices is never tried without the same checks of the same voices,
 * because that would write down what the others said.
 */
export function matrix(
  base: SpeechSteps,
  {
    grid = GRID,
    most = MOST_COMBOS,
    who = "",
    lacks = () => undefined,
  }: {
    readonly grid?: Grid;
    readonly most?: number;
    readonly who?: string;
    readonly lacks?: (card: string, params: Pick["params"]) => string | undefined;
  } = {},
): Matrix {
  const limit = Math.min(most, MOST_COMBOS),
    skipped = new Map<string, Matrix["skipped"][number]>();
  const absent = (card: string, params: Pick["params"]) => {
    const def = DEFS.get(card),
      why = !def
        ? "הכרטיס לא קיים בגרסה הזאת"
        : def.voice && !base.voices?.[String(params.who)]
          ? "אין קול שמור לבדוק מולו"
          : lacks(card, params);
    if (why) skipped.set(`${card} ${why}`, { card, why });
    return why !== undefined;
  };
  const places = grid.map((options) =>
    picksOf(
      options.filter(({ card }) => card === undefined || DEFS.has(card) || !absent(card, {})),
      base,
      who,
    ).filter(
      ({ def, params, changes }) =>
        !def ||
        // The baseline needs what stands there now in any case.
        (!changes.length && base.nodes.some((n) => n.type === def.type)) ||
        !absent(def.type, params),
    ),
  );
  const combos = [comboOf(base, "מה ששמור עכשיו")];
  if (places.some((picks) => !picks.length))
    return { combos, dropped: 0, skipped: [...skipped.values()] };
  const seen = new Set(combos.map((c) => c.id)),
    farthest = places.reduce((n, picks) => n + picks.at(-1)!.changes.length, 0),
    needed = checksOf(base),
    checks = new Map(
      places.flat().map((pick) => [
        pick,
        checksOf({
          nodes: pick.def ? [{ type: pick.def.type, params: pick.params }] : [],
          voices: base.voices,
        }),
      ]),
    ),
    keeps = (picks: readonly Pick[]) =>
      !needed ||
      picks
        .map((pick) => checks.get(pick))
        .filter(Boolean)
        .toSorted()
        .join() === needed;
  let undrawn = 0;
  for (let changes = 0; changes <= farthest; changes++) {
    const group: (readonly Pick[])[] = [];
    const walk = (place: number, left: number, picked: readonly Pick[]) => {
      if (place === places.length) {
        if (!left && keeps(picked)) group.push(picked);
        return;
      }
      for (const pick of places[place]!)
        if (pick.changes.length <= left)
          walk(place + 1, left - pick.changes.length, [...picked, pick]);
    };
    walk(0, changes, []);
    if (combos.length >= limit) {
      undrawn += group.length;
      continue;
    }
    const fresh = group.flatMap((picks) => {
        const combo = comboOf(
          draw(picks, base),
          picks.flatMap((p) => p.changes).join(" · ") || "אותו מסלול בלי הכרטיסים הנוספים",
        );
        if (seen.has(combo.id)) return [];
        seen.add(combo.id);
        return [combo];
      }),
      room = Math.min(limit - combos.length, fresh.length);
    for (let i = 0; i < room; i++) combos.push(fresh[Math.floor((i * fresh.length) / room)]!);
  }
  if (needed && seen.size === 1 && !undrawn)
    for (const { type } of base.nodes.filter(listens))
      skipped.set(type, { card: type, why: "המעבדה לא יודעת להשוות מסלולים עם הסינון הזה" });
  // What was never drawn is counted by its settings alone, which are all different.
  return {
    combos,
    dropped: seen.size + undrawn - combos.length,
    skipped: [...skipped.values()],
  };
}
