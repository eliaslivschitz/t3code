import type { Json } from "@t3tools/client-runtime/studio/protocol";
import { bind } from "../bind.ts";
import type { BoardNode, Field } from "../board.ts";
import { h } from "../dom.ts";
import type { Note, PipeDesk, Values } from "../pipe.ts";
import type { Chosen, See } from "../see.ts";
import { said } from "./tasks-when.ts";

/** The card of the model that a new chat starts with. */
export const MODEL = "model";
const FIRST = "defaultModelSelection",
  SECOND = "fallbackModelSelection";
export const MODEL_BINDS = [bind(MODEL, "first", FIRST), bind(MODEL, "second", SECOND)];
export const MODEL_HINT =
  "מודל שנבחר לשיחה עצמה קובע, אחריו המודל של הפרויקט ואחריו המודל הראשון כאן, והשני נכנס רק במקום ברירת מחדל שנגמרה לה המכסה ואף פעם לא במקום מודל שנבחר ביד.";
export const MODEL_FIELDS: readonly Field[] = [
  {
    id: "first",
    type: "model",
    label: "המודל הראשון",
    hint: "בלי מודל קבוע, שיחה חדשה ממשיכה לרוב עם המודל האחרון שהיה בשימוש.",
    none: "בלי מודל קבוע",
    value: null,
  },
  {
    id: "second",
    type: "model",
    label: "המודל השני",
    hint: "כדאי מודל של ספק אחר, כי המכסה היא לרוב של כל הספק.",
    none: "בלי מודל שני",
    value: null,
  },
];

const chosenIn = (value: Json | undefined) => (value ?? null) as unknown as Chosen | null;
/** What the computer knows about a chosen model now. Its provider may not tell how much is left. */
function stateOf(chosen: Chosen | null, see: See) {
  const provider = see.providers.find((p) => p.id === chosen?.instanceId),
    model = provider?.models.find((m) => m.slug === chosen?.model),
    until = model?.spentUntil;
  return {
    name: chosen ? see.model(chosen) : "",
    away: chosen !== null && see.get("models") !== undefined && provider?.ready !== true,
    spent: until === null || (until !== undefined && Date.parse(until) > Date.now()),
    until,
    tells: model !== undefined && provider?.tellsUsage === true,
  };
}
const bothOf = (values: Values, see: See) => {
  const first = chosenIn(values[FIRST]),
    second = chosenIn(values[SECOND]);
  return {
    first: first && stateOf(first, see),
    second: second && stateOf(second, see),
    same: first?.instanceId === second?.instanceId && first?.model === second?.model,
  };
};

export function modelSays(values: Values, see: See) {
  const { first, second, same } = bothOf(values, see);
  if (!first) return second ? `בלי מודל קבוע · השני: ${second.name}` : "בלי מודל קבוע";
  if (!second || same) return `עם ${first.name}, בלי מודל שני`;
  return first.spent && !second.spent && !second.away
    ? `עכשיו ${second.name}, כי ל־${first.name} נגמרה המכסה`
    : `קודם ${first.name}, וכשנגמרת המכסה ${second.name}`;
}

export function modelWarnings(values: Values, see: See): readonly Note[] {
  const { first, second, same } = bothOf(values, see),
    note = (text: string): readonly Note[] => [{ node: MODEL, text }];
  if (first && second && same) return note("המודל השני זהה לראשון, אז אין למה לעבור");
  if (first?.away) return note("הספק של המודל הראשון לא זמין עכשיו");
  if (second?.away) return note("הספק של המודל השני לא זמין עכשיו, אז לא יהיה מעבר אליו");
  if (first?.spent && second?.spent)
    return note("נגמרה המכסה של שני המודלים, אז שיחה חדשה נשארת עם הראשון");
  if (first?.spent && !second) return note("נגמרה המכסה של המודל הזה, ולא נבחר מודל שני");
  if (!first && second) return note("בלי מודל ראשון, השני כמעט אף פעם לא נכנס");
  return [];
}

/** How the two models stand now, and which chats go another way. */
export function modelBelow(node: BoardNode, { reading, see }: PipeDesk) {
  if (node.type !== MODEL) return undefined;
  const { first, second } = bothOf(reading.values, see),
    own = see.get("projects")?.filter((p) => p.ownModel).length ?? 0,
    say = (text: string) => h("p", { class: "dim small" }, text),
    usage = (state: typeof first) =>
      state && (state.spent || state.tells)
        ? say(
            state.spent
              ? `המכסה של ${state.name} נגמרה${state.until ? ` ותחזור ${said(state.until, null)}` : ""}.`
              : `יש עכשיו מכסה ל־${state.name}.`,
          )
        : undefined;
  return h(
    "div",
    {},
    usage(first),
    usage(second),
    own
      ? say(
          `${own === 1 ? "לפרויקט אחד יש מודל משלו" : `ל־${own} פרויקטים יש מודל משלהם`}, והוא קובע שם במקום המודל הראשון.`,
        )
      : undefined,
    say(
      "משימה מתוזמנת ו־Magic Composer בוחרים מודל בעצמם. שיחה של סרטון מהמצלמה נפתחת עם המודל הראשון גם כשנגמרה לו המכסה.",
    ),
  );
}
