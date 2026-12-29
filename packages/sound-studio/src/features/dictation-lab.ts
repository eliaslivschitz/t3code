import { deviceDictationSteps } from "@t3tools/client-runtime/voice-input/drawn-steps";
import { filesOf } from "@t3tools/sound-studio/chain";
import { ORT_CPU } from "../assets.ts";
import { button, clock, complain, fill, h, megabytes, toast } from "../dom.ts";
import { select } from "../fields.ts";
import { personalVoice } from "../focus.ts";
import { saveText } from "../host.ts";
import { hash, matrix } from "../lab/grid.ts";
import { setOf, summarize } from "../lab/judge.ts";
import { METRICS } from "../lab/measure.ts";
import { csv, leftOut, parseSpans, say, sureTables, VERDICTS } from "../lab/report.ts";
import { audioId, keyOf } from "../lab/run.ts";
import { FILES, MODELS } from "../models.ts";
import { isKept } from "../ort.ts";
import type { Case, Heard, LabRun, MetricId, Source, Sureness } from "../lab/types.ts";
import type { PipeDesk } from "../pipe.ts";
import type { Recording, Store } from "../store.ts";
import { SR } from "../types.ts";
import type { FromWorker, ToWorker } from "../worker.ts";
import { savedSteps, voicesFor, voicesOf } from "./dictation-voices.ts";
import { trialAudio } from "./trial-audio.ts";

const LONGEST = 60 * SR,
  /** Runs of which the last comparison is kept, to compare the next one with. */
  RUNS = 5;
interface Label {
  readonly reference: string;
  readonly foreign: string;
}
const LABELS = "lab-labels",
  HEARD = "lab-heard",
  LAST = "lab-runs";
/** What was heard before with this version of the code. Of another version nothing is of use. */
async function known(store: Store, code: string) {
  const was = await store.get<{ readonly code: string; readonly keys: readonly string[] }>(HEARD);
  if (was?.code === code) return new Set(was.keys);
  await forget(store);
  await store.set(HEARD, { code, keys: [] });
  return new Set<string>();
}
async function forget(store: Store) {
  const was = await store.get<{ readonly keys: readonly string[] }>(HEARD);
  for (const key of was?.keys ?? []) await store.set(`${HEARD}:${key}`, undefined);
  await store.set(HEARD, undefined);
}
async function keep(store: Store, code: string, key: string, heard: Heard) {
  await store.set(`${HEARD}:${key}`, heard);
  await store.update<{ readonly code: string; readonly keys: readonly string[] }>(HEARD, (was) => ({
    code,
    keys: [...(was?.keys ?? []), key],
  }));
}

interface Item {
  readonly id: string;
  readonly name: string;
  readonly samples: Float32Array;
  label: Label;
}
const SHOWN = [
  "wer",
  "leakedShare",
  "blockedShare",
  "firstTentative",
  "endToFinal",
  "rtf",
] as const satisfies readonly MetricId[];

/** What the scores of one way are worth: in words first, and its tables for whoever opens them. */
function sureOf(one: Sureness, now: boolean) {
  const { facts, tables } = sureTables(one),
    [first, ...rest] = facts;
  return [
    now &&
      h("p", {}, h("strong", {}, "כמה המנוע בטוח במילים, במסלול השמור"), h("small", {}, first)),
    h(
      "details",
      {},
      h("summary", {}, now ? "הטבלאות של הציונים" : one.title),
      (now ? rest : facts).map((fact) => h("small", {}, fact)),
      tables.map(({ title, note, head, rows }) => [
        h("h3", {}, title),
        note && h("small", {}, note),
        rows.length > 0 &&
          h(
            "div",
            { class: "lab-table" },
            h(
              "table",
              {},
              h(
                "tr",
                {},
                head.map((cell) => h("th", {}, cell)),
              ),
              rows.map((row) =>
                h(
                  "tr",
                  {},
                  row.map((cell) => h("td", { class: "num" }, cell)),
                ),
              ),
            ),
          ),
      ]),
    ),
  ];
}
function shown(run: LabRun) {
  const { verdict, rows, baseline } = run,
    now = rows.findIndex((r) => r.combo === baseline),
    some = rows.filter((_, i) => i < 8 || i === now);
  return [
    h(
      "p",
      {},
      h("strong", {}, VERDICTS[verdict.kind]),
      h("small", {}, verdict.reasons.join(" · ")),
    ),
    verdict.kind === "change" &&
      h("p", {}, rows.find((r) => r.combo === verdict.winner)?.title ?? ""),
    h(
      "div",
      { class: "lab-table" },
      h(
        "table",
        {},
        h(
          "tr",
          {},
          h("th", {}, "מסלול"),
          SHOWN.map((id) => h("th", {}, METRICS[id].label)),
        ),
        some.map((row) =>
          h(
            "tr",
            { class: row.combo === baseline && "now" },
            h("td", {}, [row.title, row.failed && "נכשל", row.risk].filter(Boolean).join(" · ")),
            SHOWN.map((id) =>
              h("td", { class: "num", title: row.metrics[id].why }, say(id, row.metrics[id])),
            ),
          ),
        ),
      ),
    ),
    run.regressions.length > 0 &&
      h(
        "p",
        { class: "said warn" },
        `${run.regressions.length} מדדים ירדו מאז ההרצה הקודמת של אותן הקלטות`,
      ),
    run.sure
      .toSorted((a, b) => Number(b.combo === baseline) - Number(a.combo === baseline))
      .filter((one) => some.some((row) => row.combo === one.combo))
      .map((one) => sureOf(one, one.combo === baseline)),
  ];
}

/** Compares many ways over the same recordings, in a worker of its own. It saves nothing in the way. */
export function laboratory(desk: PipeDesk) {
  const { store } = desk,
    items: Item[] = [];
  /** Files of models that are on this device already, by their addresses. */
  const kept = new Set<string>();
  let most = "20",
    all = false,
    worker: Worker | undefined,
    result: LabRun | undefined,
    recordings: readonly Recording[] = [];
  const plan = () => {
    const base = deviceDictationSteps(savedSteps(desk.base)),
      who = personalVoice(voicesOf(desk.see, "person")) ?? "",
      voices = { ...voicesFor(who ? [who] : [], desk.base ?? {}, desk.see), ...base.voices };
    return matrix(
      { ...base, voices },
      {
        most: Number(most),
        who: who || Object.keys(voices)[0] || "",
        lacks: (type, params) =>
          all || [...filesOf({ id: type, type, params }).values()].every((f) => kept.has(f.url))
            ? undefined
            : "המודל עוד לא ירד למכשיר",
      },
    );
  };
  const about = h("div", { class: "story" }),
    list = h("div", { class: "story" }),
    status = h("p", { role: "status" }),
    acts = h("div", { class: "actions" }),
    out = h("div", { class: "story" }),
    picker = h("input", {
      type: "file",
      accept: "audio/*",
      multiple: true,
      hidden: true,
      onchange: () => {
        const files = [...(picker.files ?? [])];
        picker.value = "";
        void addFiles(files).catch(complain);
      },
    }),
    el = h("div", {}, about, picker, list, acts, status, out);

  const add = async (name: string, samples: Float32Array) => {
    if (samples.length < SR) throw new Error("ההקלטה קצרה מדי.");
    const id = await audioId(samples),
      labels = await store.get<Readonly<Record<string, Label>>>(LABELS);
    if (items.some((one) => one.id === id)) return;
    items.push({ id, name, samples, label: labels?.[id] ?? { reference: "", foreign: "" } });
    draw();
  };
  const addFiles = async (files: readonly File[]) => {
    for (const file of files) {
      status.textContent = `קורא את ${file.name}`;
      await add(
        file.name.replace(/\.[^.]+$/, ""),
        (await trialAudio(file, new AbortController().signal, () => undefined)).slice(),
      ).finally(() => (status.textContent = ""));
    }
  };
  const relabel = (item: Item, change: Partial<Label>) => {
    item.label = { ...item.label, ...change };
    void store
      .update<Readonly<Record<string, Label>>>(LABELS, (was) => ({ ...was, [item.id]: item.label }))
      .catch(complain);
  };
  const casesOf = () =>
    items.map(({ id, name, samples, label }): Case => {
      const foreign = label.foreign.trim() ? parseSpans(label.foreign) : undefined;
      return {
        id,
        name,
        samples,
        ...(label.reference.trim() && { reference: label.reference }),
        ...(foreign && { foreign }),
      };
    });

  const stop = (text = "") => {
    worker?.terminate();
    worker = undefined;
    status.textContent = text;
    draw();
  };
  const run = async () => {
    const cases = casesOf(),
      ways = plan(),
      source = desk.shell.workerSource,
      code = hash(source),
      done = await known(store, code),
      wanted = ways.combos.flatMap((combo, i) =>
        cases.flatMap((one) => [
          keyOf(code, one, combo),
          ...(i ? [] : [keyOf(code, one, combo, true)]),
        ]),
      ),
      heard = new Map<string, Heard>();
    for (const key of wanted) {
      const was = done.has(key) ? await store.get<Heard>(`${HEARD}:${key}`) : undefined;
      if (was) heard.set(key, was);
    }
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" })),
      mine = new Worker(url),
      before = heard.size,
      began = performance.now();
    URL.revokeObjectURL(url);
    worker = mine;
    result = undefined;
    draw();
    const progress = () => {
      const fresh = heard.size - before,
        left = wanted.length - heard.size,
        minutes = fresh ? Math.ceil((((performance.now() - began) / fresh) * left) / 60_000) : 0;
      status.textContent =
        `${heard.size} מתוך ${wanted.length}` + (minutes ? ` · נשארו בערך ${minutes} דק׳` : "");
    };
    progress();
    const finish = async (sources: ReadonlyMap<string, Source>) => {
      const set = setOf(cases),
        runs = (await store.get<readonly LabRun[]>(LAST)) ?? [],
        made = summarize({
          cases,
          matrix: ways,
          sources,
          heard,
          code,
          machine: "CPU בתוך הדף",
          at: Date.now(),
          previous: runs.findLast((one) => one.set === set),
        });
      await store.update<readonly LabRun[]>(LAST, (was = []) =>
        [...was.filter((one) => one.set !== set), made].slice(-RUNS),
      );
      if (worker !== mine) return;
      result = made;
      stop();
      await look();
    };
    mine.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (worker !== mine) return;
      if (data.op === "failed") return stop(data.message);
      if (data.op === "load")
        status.textContent = `${data.label} · ${Math.round((100 * data.got) / data.total)}%`;
      if (data.op !== "lab") return;
      if ("sources" in data.part)
        return void finish(data.part.sources).catch((e: Error) => stop(e.message));
      const { key, heard: one } = data.part;
      heard.set(key, one);
      if (!one.failed) void keep(store, code, key, one).catch(complain);
      progress();
    };
    mine.onerror = (e) => worker === mine && stop(e.message);
    mine.postMessage(
      {
        op: "lab",
        node: "lab",
        ask: { cases, combos: ways.combos, code, done: [...heard.keys()] },
      } satisfies ToWorker,
      [],
    );
  };

  const row = (item: Item) =>
    h(
      "details",
      {},
      h("summary", {}, `${item.name} · ${clock(item.samples.length / SR)}`),
      h(
        "div",
        { class: "field" },
        h("label", { for: `lab-said-${item.id}` }, "מה באמת נאמר"),
        h("textarea", {
          id: `lab-said-${item.id}`,
          dir: "auto",
          rows: 3,
          value: item.label.reference,
          onchange: (e: Event) =>
            relabel(item, { reference: (e.target as HTMLTextAreaElement).value }),
        }),
      ),
      h(
        "div",
        { class: "field" },
        h("label", { for: `lab-other-${item.id}` }, "מתי מדבר מישהו אחר"),
        h("input", {
          type: "text",
          id: `lab-other-${item.id}`,
          dir: "ltr",
          placeholder: "0:12-0:18, 0:40-0:44",
          value: item.label.foreign,
          onchange: (e: Event) => {
            const { value } = e.target as HTMLInputElement;
            try {
              if (value.trim()) parseSpans(value);
              relabel(item, { foreign: value });
            } catch (error) {
              complain(error);
            }
          },
        }),
      ),
      h(
        "div",
        { class: "actions" },
        button(
          "להוציא מההשוואה",
          "close",
          () => {
            items.splice(items.indexOf(item), 1);
            draw();
          },
          { class: "b" },
        ),
      ),
    );
  const draw = () => {
    const busy = worker !== undefined,
      { combos, dropped, skipped } = plan(),
      files = new Map(
        [
          ...Object.values(ORT_CPU),
          ...combos.flatMap(({ steps }) => steps.nodes.flatMap((n) => [...filesOf(n).values()])),
        ]
          .filter((f) => !kept.has(f.url))
          .map((f) => [f.url, f.bytes]),
      );
    fill(
      about,
      h(
        "small",
        {},
        "אותן הקלטות עוברות בהרבה מסלולים, ומושוות למסלול ששמור עכשיו. הכול קורה בתוך הדף במכשיר הזה, על ה־CPU, אז הזמנים כאן ארוכים מאלה של הכתבה. המסלול השמור לא משתנה.",
      ),
      h(
        "small",
        {},
        [
          `${combos.length} מסלולים`,
          dropped > 0 && `${dropped} נשארו מחוץ למגבלה`,
          ...leftOut(skipped),
          files.size > 0 &&
            `ירדו ${megabytes([...files.values()].reduce((a, b) => a + b, 0))} של מודלים`,
        ]
          .filter(Boolean)
          .join(" · "),
      ),
    );
    fill(list, items.map(row));
    fill(
      acts,
      busy
        ? button("לעצור", "stop", () => stop("נעצר. ההרצה הבאה תמשיך מכאן."), { class: "b main" })
        : [
            button("לבחור קבצים", "upload", () => picker.click(), { class: "b" }),
            recordings.length > 0 &&
              select(
                "lab-recording",
                [
                  ["", "מההקלטות באולפן"],
                  ...recordings.map((r) => [r.id, `${r.name} · ${clock(r.samples / SR)}`] as const),
                ],
                "",
                (id) => {
                  const r = recordings.find((one) => one.id === id);
                  if (r)
                    void store
                      .track(r.id, r.samples)
                      .read(0, Math.min(LONGEST, r.samples))
                      .then((x) => add(r.name, x))
                      .catch(complain);
                },
              ),
            select(
              "lab-most",
              ["10", "20", "50", "100"].map((n) => [n, `עד ${n} מסלולים`] as const),
              most,
              (value) => {
                most = value;
                draw();
              },
            ),
            all || kept.size === 0
              ? undefined
              : button(
                  "גם מודלים שעוד לא ירדו",
                  "download",
                  () => {
                    all = true;
                    draw();
                  },
                  { class: "b" },
                ),
            button("להשוות", "tune", () => void run().catch((e: Error) => stop(e.message)), {
              class: "b main",
              disabled: !items.length,
            }),
          ],
    );
    fill(
      out,
      result && shown(result),
      !busy &&
        h(
          "div",
          { class: "actions" },
          result &&
            button(
              "לשמור את הטבלה",
              "download",
              () =>
                void saveText("מעבדת הכתבה", csv(result!)).then((said) => toast(said), complain),
              { class: "b" },
            ),
          button(
            "למחוק את נתוני המעבדה",
            "trash",
            () =>
              void Promise.all([forget(store), store.set(LABELS, {}), store.set(LAST, [])]).then(
                () => {
                  items.splice(0);
                  result = undefined;
                  draw();
                },
                complain,
              ),
            { class: "b" },
          ),
        ),
    );
  };
  /** What a run brought from the internet is here for the next one. */
  const look = async () => {
    const files = [
        ...Object.values(ORT_CPU),
        ...Object.values(FILES),
        ...Object.values(MODELS).map((m) => m.cpu),
      ],
      there = await Promise.all(files.map(isKept));
    for (const [i, { url }] of files.entries()) if (there[i]) kept.add(url);
    recordings = (await store.recordings()).filter((r) => !r.open && r.samples >= SR);
    draw();
  };
  void look().catch(complain);
  let base: unknown;
  return {
    el,
    update: () => {
      if (worker || base === desk.base) return;
      base = desk.base;
      draw();
    },
  };
}
