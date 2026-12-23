import { clean, defaults, DEFS, type Graph } from "./registry.ts";
import type { Device, Params } from "./types.ts";

export interface Preset {
  readonly id: string;
  readonly title: string;
  readonly note: string;
  /** type, column, row and settings of each node; wires are "a.port>b.port" with node numbers. */
  readonly nodes: readonly (readonly [
    type: string,
    column: number,
    row: number,
    params?: Params,
  ])[];
  readonly wires: string;
}
export const COLUMN = 236,
  ROW = 176;

export const PRESETS: readonly Preset[] = [
  {
    id: "talk",
    title: "תמלול חי עם דוברים",
    note: "מי אמר מה, תוך כדי שיחה. בלי הגבלת זמן.",
    nodes: [
      ["mic", 0.5, 0],
      ["zipformer", 0, 1],
      ["diarize", 1, 1],
      ["who-said", 0.5, 2],
    ],
    wires: "0>1 0>2 1>3 2>3.speakers",
  },
  {
    id: "clean",
    title: "איזה ניקוי עדיף",
    note: "אותו קול בכמה מסלולים במקביל. אחר כך משווים בלשונית ניסוי.",
    nodes: [
      ["mic", 1, 0],
      ["zipformer", 0, 2],
      ["gtcrn", 1, 1],
      ["zipformer", 1, 2],
      ["dpdfnet", 2, 1],
      ["zipformer", 2, 2],
    ],
    wires: "0>1 0>2 2>3 0>4 4>5",
  },
  {
    id: "mine",
    title: "רק הקול שלי",
    note: "מסיר קולות אחרים ומתמלל רק את מי ששמור בקולות.",
    nodes: [
      ["mic", 0.5, 0],
      ["isolate", 0, 1],
      ["voiceprint", 1, 1],
      ["zipformer", 0, 2],
      ["gate-text", 0.5, 3],
    ],
    wires: "0>1 0>2 1>3 3>4 2>4.gate",
  },
  {
    id: "password",
    title: "סיסמה: רק כשזה אני",
    note: "נפתח רק כשהמשפט הנכון נאמר בקול השמור.",
    nodes: [
      ["mic", 0.5, 0],
      ["zipformer", 0, 1],
      ["phrase", 0, 2, { phrase: "אבא תפתח" }],
      ["voiceprint", 1, 1],
      ["unlock", 0.5, 3],
      ["signal", 0.5, 4],
    ],
    wires: "0>1 1>2 0>3 2>4 3>4.gate 4>5",
  },
  {
    id: "hear",
    title: "לשמוע את הניקוי באוזניות",
    note: "ניקוי, יישור עוצמה והשמעה תוך כדי.",
    nodes: [
      ["mic", 0, 0],
      ["gtcrn", 0, 1],
      ["gain", 0, 2],
      ["listen", 0, 3],
    ],
    wires: "0>1 1>2 2>3",
  },
  {
    id: "wake",
    title: "מילת הפעלה שלי",
    note: "אומרים מילה שהקלטת, והטלפון מגיב. בלי תמלול ובלי אינטרנט.",
    nodes: [
      ["mic", 0, 0],
      ["keyword", 0, 1],
      ["signal", 0, 2],
    ],
    wires: "0>1 1>2",
  },
  {
    id: "sounds",
    title: "מה קורה מסביב",
    note: "בכי, דפיקה, כלב, מוזיקה, אזעקה ועוד עשרות צלילים.",
    nodes: [
      ["mic", 0.5, 0],
      ["sounds", 0, 1],
      ["vad", 1, 1],
    ],
    wires: "0>1 0>2",
  },
  {
    id: "english",
    title: "לתרגם לאנגלית",
    note: "תמלול חי בעברית, וכל משפט שהסתיים גם באנגלית.",
    nodes: [
      ["mic", 0, 0],
      ["zipformer", 0, 1],
      ["translate", 0, 2],
    ],
    wires: "0>1 1>2",
  },
];

export function build(preset: Preset, device: (type: string) => Device): Graph {
  const stamp = Date.now().toString(36).slice(-5),
    name = (i: string | number) => `${stamp}${i}`;
  return clean({
    nodes: preset.nodes.map(([type, column, row, params], i) => ({
      id: name(i),
      type,
      x: column * COLUMN,
      y: row * ROW,
      device: device(type),
      params: { ...defaults(DEFS.get(type)!), ...params },
    })),
    wires: preset.wires.split(" ").map((w) => {
      const [a, b] = w.split(">") as [string, string],
        [from, out] = a.split("."),
        [to, into] = b.split("."),
        target = DEFS.get(preset.nodes[Number(to)]![0])!;
      return {
        from: name(from!),
        out: out ?? DEFS.get(preset.nodes[Number(from)]![0])!.outputs[0]!.id,
        to: name(to!),
        in: into ?? target.inputs[0]!.id,
      };
    }),
  });
}

/** Rows follow the flow; inside a row nodes sit under what feeds them, without overlapping. */
export function tidy(graph: Graph, heightOf: (id: string) => number) {
  const row = new Map<string, number>(),
    feeds = (id: string) => graph.wires.filter((w) => w.to === id).map((w) => w.from);
  const depth = (id: string): number => {
    const known = row.get(id);
    if (known !== undefined) return known;
    const d = Math.max(-1, ...feeds(id).map(depth)) + 1;
    row.set(id, d);
    return d;
  };
  for (const n of graph.nodes) depth(n.id);
  // A second source joining lower down sits right above what it feeds.
  for (const n of graph.nodes)
    if (!feeds(n.id).length) {
      const next = graph.wires.filter((w) => w.from === n.id).map((w) => row.get(w.to)!);
      if (next.length) row.set(n.id, Math.min(...next) - 1);
    }
  const rows: string[][] = [];
  for (const [id, r] of row) (rows[r] ??= []).push(id);
  const x = new Map(graph.nodes.map((n) => [n.id, n.x]));
  const place = (ids: string[], want: (id: string) => number) => {
    const wanted = ids.map((id) => ({ id, at: want(id) })).toSorted((a, b) => a.at - b.at);
    let shift = 0;
    wanted.forEach((w, i) => {
      if (i) w.at = Math.max(w.at, wanted[i - 1]!.at + COLUMN);
    });
    for (const w of wanted) shift += want(w.id) - w.at;
    shift /= wanted.length || 1;
    for (const w of wanted) x.set(w.id, w.at + shift);
  };
  const middle = (ids: string[], fallback: number) =>
    ids.length ? ids.reduce((a, id) => a + x.get(id)!, 0) / ids.length : fallback;
  for (let pass = 0; pass < 4; pass++) {
    for (const ids of rows) place(ids, (id) => middle(feeds(id), x.get(id)!));
    for (const ids of rows.toReversed())
      place(ids, (id) =>
        middle(
          graph.wires.filter((w) => w.from === id).map((w) => w.to),
          x.get(id)!,
        ),
      );
  }
  let y = 0;
  for (const ids of rows) {
    for (const id of ids) {
      const n = graph.nodes.find((v) => v.id === id)!;
      n.x = Math.round(x.get(id)!);
      n.y = Math.round(y);
    }
    y += Math.max(...ids.map(heightOf)) + 72;
  }
}
