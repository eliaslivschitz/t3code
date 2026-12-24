import { COLUMN, defaults, ROW } from "./board.ts";
import { clean, DEFS, type Graph } from "./registry.ts";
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
    id: "read",
    title: "להקריא טקסט",
    note: "כותבים או מדביקים טקסט, והאולפן קורא אותו בקול. אפשר לשמור כקובץ שמע.",
    nodes: [
      [
        "typed",
        0,
        0,
        { text: "שלום! כך נשמעת הקראה בעברית. כותבים כאן כל טקסט, ולוחצים על הקראה." },
      ],
      ["speak", 0, 1],
    ],
    wires: "0>1",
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
    id: "mine-first",
    title: "רק הקול שלי: לבדוק ואז לתמלל",
    note: "מסיר קולות אחרים, ורק מה שזוהה כקול השמור מגיע לתמלול.",
    nodes: [
      ["mic", 0.5, 0],
      ["isolate", 0.5, 1],
      ["voiceprint", 1, 2],
      ["gate-audio", 0.5, 3],
      ["zipformer", 0.5, 4],
    ],
    wires: "0>1 1>2 1>3 2>3.gate 3>4",
  },
  {
    id: "mine",
    title: "רק הקול שלי: לתמלל ואז לסנן",
    note: "מסיר קולות אחרים, מתמלל, ומשאיר רק מילים שנאמרו בקול השמור.",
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
  {
    id: "revoice",
    title: "לדבר בקול אחר",
    note: "כל משפט שאומרים נשמע מיד בקול שנבחר. צריך אוזניות.",
    nodes: [
      ["mic", 0, 0, { echo: true }],
      ["zipformer", 0, 1],
      ["speak", 0, 2],
      ["listen", 0, 3],
    ],
    wires: "0>1 1>2 2>3",
  },
  {
    id: "interpret",
    title: "לדבר בעברית ולהישמע באנגלית",
    note: "כל משפט מתורגם ונאמר באנגלית. צריך אוזניות.",
    nodes: [
      ["mic", 0, 0, { echo: true }],
      ["zipformer", 0, 1],
      ["translate", 0, 2],
      ["speak", 0, 3],
      ["listen", 0, 4],
    ],
    wires: "0>1 1>2 2>3 3>4",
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
