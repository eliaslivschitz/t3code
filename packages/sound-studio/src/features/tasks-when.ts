import type { StudioTopics } from "@t3tools/client-runtime/studio/protocol";
import type { See } from "../see.ts";

export type Task = StudioTopics["tasks.list"]["data"][number];

export interface Condition {
  readonly path: string;
  readonly op: string;
  readonly value?: string | readonly string[];
}
interface Dedupe {
  readonly replayKey?: string;
  readonly coalesceKey?: string;
  readonly coalesceWindowSeconds?: number;
  readonly replayDays?: number;
}
/** When a task runs, as the app saves it. A webhook tells only whether it checks a signature. */
export type Schedule =
  | { readonly type: "interval"; readonly everyMs: number }
  | {
      readonly type: "fixed_time";
      readonly timeOfDay: string;
      readonly weekdays?: readonly number[];
      readonly graceMinutes?: number;
    }
  | { readonly type: "once"; readonly runAt: string }
  | {
      readonly type: "webhook";
      readonly signed: boolean;
      readonly maxDeliveryAgeMinutes?: number | null;
      readonly dedupe?: Dedupe;
      readonly filters?: readonly Condition[];
      readonly maxPerMinute?: number;
      readonly maxWaiting?: number;
    };

/** The tasks of all computers, each with the one that it runs on. */
export const tasksOf = (see: See) =>
  see.each("tasks.list")?.flatMap(({ env, data }) => data.map((task) => ({ ...task, env })));
export const taskOf = (see: See, id: string) => tasksOf(see)?.find((t) => t.id === id);

/** Hours are read in the zone of the computer that runs the task, where this device knows it. */
function zoned(zone: string | null, options: Intl.DateTimeFormatOptions, language = "he") {
  try {
    return new Intl.DateTimeFormat(language, { ...options, timeZone: zone ?? undefined });
  } catch {
    return new Intl.DateTimeFormat(language, options);
  }
}
/** What the clock and the calendar of that computer show, the way a date field holds it. */
export function wallOf(at: string | number, zone: string | null) {
  const parts = new Map(
    zoned(
      zone,
      {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      },
      "en",
    )
      .formatToParts(new Date(at))
      .map((p) => [p.type, p.value]),
  );
  return `${parts.get("year")}-${parts.get("month")}-${parts.get("day")}T${parts.get("hour")}:${parts.get("minute")}`;
}
/** The moment when that computer shows this, or nothing when it is not a time. */
export function momentOf(wall: string, zone: string | null) {
  const want = Date.parse(`${wall}Z`);
  if (Number.isNaN(want)) return undefined;
  let at = want;
  // The second pass is for a clock that moves between the first guess and the answer.
  for (let i = 0; i < 2; i++) at += want - Date.parse(`${wallOf(at, zone)}Z`);
  return new Date(at).toISOString();
}
/** The name of that computer's clock, when it is not the one on this device. */
export function otherClock(zone: string | null) {
  const name = (z: string | null) =>
      zoned(z, { timeZoneName: "longGeneric" })
        .formatToParts()
        .find((p) => p.type === "timeZoneName")?.value,
    theirs = name(zone);
  return theirs === name(null) ? "" : (theirs ?? "");
}

const DAY = 86_400_000;
/** A moment in a few words, such as "מחר ב־09:00". */
export function said(at: string, zone: string | null) {
  const [date = "", time = ""] = wallOf(at, zone).split("T"),
    now = Date.now(),
    near = (
      [
        [0, "היום"],
        [DAY, "מחר"],
        [-DAY, "אתמול"],
      ] as const
    ).find(([by]) => wallOf(now + by, zone).startsWith(date));
  if (near) return `${near[1]} ב־${time}`;
  const [, month, day] = date.split("-").map(Number);
  return `${zoned(zone, { weekday: "long" }).format(new Date(at))} ${day}.${month} ב־${time}`;
}

export const UNITS = [
  [String(60_000), "דקות"],
  [String(3_600_000), "שעות"],
  [String(DAY), "ימים"],
] as const;
const ONE: Readonly<Record<string, readonly [one: string, two: string]>> = {
  [UNITS[0][0]]: ["דקה", "שתי דקות"],
  [UNITS[1][0]]: ["שעה", "שעתיים"],
  [UNITS[2][0]]: ["יום", "יומיים"],
};
/** The largest unit that goes into an interval without a rest. */
export const unitOf = (ms: number) =>
  UNITS.findLast(([unit]) => ms % Number(unit) === 0)?.[0] ?? UNITS[0][0];
export function every(count: number, unit: string) {
  if (count === 1 || count === 2) return `כל ${ONE[unit]![count - 1]}`;
  return `כל ${count} ${UNITS.find(([u]) => u === unit)![1]}`;
}

export const DAYS = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "שבת"].map(
  (label, i) => [String(i), label] as const,
);
export const ALL_DAYS = DAYS.map(([v]) => v);
/** Days of the week, in the order of the week. */
export function onDays(days: readonly string[]) {
  if (days.length === DAYS.length) return "כל יום";
  const name = (v: string) => DAYS[Number(v)]![1],
    inRow = days.every((v, i) => i === 0 || Number(v) === Number(days[i - 1]) + 1);
  return inRow && days.length > 2
    ? `ימים ${name(days[0]!)} עד ${name(days.at(-1)!)}`
    : `${days.length === 1 && days[0] !== "6" ? "יום" : days.length === 1 ? "" : "ימים"} ${days.map(name).join(", ")}`.trim();
}
