/**
 * The canvases of dictation for a menu at the microphone, which has no room for a canvas. What
 * they mean, and what choosing one saves, comes from the same feature that the page draws.
 */
import { equalJson } from "@t3tools/client-runtime/studio/changes";
import { REHEARING_CARD } from "@t3tools/client-runtime/voice-input/rehearing";
import { openStudioSession } from "@t3tools/client-runtime/studio/session";
import type { StudioChange, ToStudio } from "@t3tools/client-runtime/studio/protocol";
import type { SpeechSteps } from "@t3tools/contracts/speechSteps";
import type * as Ways from "../ways.d.ts";
import type { Voice } from "./app.ts";
import { defaults, type Graph } from "./board.ts";
import { dictation, ENGINE_PATHS } from "./features/dictation.ts";
import { cardsOn, DRAFT, needsVoice, voiceKind } from "./features/dictation-cards.ts";
import { COMPUTER_STEPS, effectiveSteps, onTheWay } from "./features/dictation-steps.ts";
import { savedSteps, STEPS, voicesOf } from "./features/dictation-voices.ts";
import {
  CLEANUP,
  CORRECTION,
  CUE,
  MODEL,
  PROMPT,
  onDevice,
  unavailableRoute,
} from "./features/dictation-way.ts";
import { WORDS } from "./features/dictation-words.ts";
import { PipeEdit } from "./pipe-edit.ts";
import type { See } from "./see.ts";
import type { Values } from "./pipe.ts";
import { Refusal, Server } from "./server.ts";
import { Shelf } from "./shelf.ts";
import { Store } from "./store.ts";

/** What says which cards work here. Without it, a list would only change again. */
const FIRST = ["voice.device", "voice.status"] as const;
/** After this long, whatever did not come is not worth waiting for. */
const PATIENCE = 4000;
/** A saved canvas has these too, but they are about this device and this person, and not the way. */
const APART: readonly string[] = [CORRECTION, CLEANUP, PROMPT, CUE, WORDS];
/** Choosing a way on a phone that listens by itself must not rewrite the computer's engine. */
const COMPUTER_ENGINE: readonly string[] = [...ENGINE_PATHS, MODEL];

interface Way extends Ways.DictationWay {
  readonly graph: () => Graph;
}

// A saved copy can have a new name and new node IDs. Match the actual signal path.
function pipeline(graph: Graph) {
  const types = new Map(graph.nodes.map((node) => [node.id, node.type]));
  const edges = graph.wires
    .filter((w) => w.out !== DRAFT && w.from !== "cleanup")
    .map((w) => {
      return JSON.stringify([
        types.get(w.from),
        w.out,
        w.to === "cleanup" ? "draft" : types.get(w.to),
        w.in,
      ]);
    });
  return JSON.stringify(edges.sort());
}

const two = (n: number) => String(n).padStart(2, "0");
const nameOfNow = (now = new Date()) =>
  `הקנבס של ${now.getDate()}.${now.getMonth() + 1}, ${two(now.getHours())}:${two(now.getMinutes())}`;

/** The same cards on the same way say the same, whatever ids they were drawn with. */
function meaning(values: Values, see: See) {
  const steps = effectiveSteps(values, see);
  const usual = new Map(cardsOn(see).map((def) => [def.type, defaults(def)] as const));
  const names = new Map<string, string>(),
    count = new Map<string, number>();
  for (const { id, type } of steps.nodes) {
    const n = count.get(type) ?? 0;
    names.set(id, `${type}/${n}`);
    count.set(type, n + 1);
  }
  const name = (id: string) => names.get(id) ?? id,
    lines = [
      ...steps.nodes.map((n) => {
        // The phone app runs this too, and Hermes has no `toSorted`.
        // A canvas saved before its card got a new setting means the usual by it.
        const params = Object.entries({ ...usual.get(n.type), ...n.params }).sort(([a], [b]) =>
          a < b ? -1 : 1,
        );
        return JSON.stringify([name(n.id), params]);
      }),
      ...steps.wires.map((w) => JSON.stringify([name(w.from), w.out, name(w.to), w.in])),
    ];
  return JSON.stringify(lines.sort());
}

const menuShelf = "menu.dictation";
class Menu {
  private readonly tell: (view: Ways.DictationWaysView) => void;
  private readonly edit: PipeEdit;
  private readonly shelf: Shelf;
  private readonly stops: (() => void)[] = [];
  /** What was asked for and is not here yet. */
  private readonly missing = new Set<string>();
  private lost: Refusal | undefined;
  /** Why the last choice did not work. */
  private refused: string | undefined;
  private repair: Ways.DictationWaysView["repair"];
  private ways: readonly Way[] = [];
  private late = false;
  private due: ReturnType<typeof setTimeout> | undefined;
  private readonly end: ReturnType<typeof setTimeout>;
  private choosing: string | undefined;
  private readonly deviceWay: Ways.DeviceDictationWay | undefined;
  private shared: Values | undefined;
  private readonly choices: ReadonlyMap<string, boolean>;
  private readonly includeHidden: boolean;
  private readonly preferred: string | undefined;

  constructor(
    server: Server,
    shelf: Shelf,
    recorded: readonly Voice[],
    tell: (view: Ways.DictationWaysView) => void,
    choices: ReadonlyMap<string, boolean>,
    includeHidden: boolean,
    preferred: string | undefined,
    deviceWay?: Ways.DeviceDictationWay,
  ) {
    this.deviceWay = deviceWay;
    this.choices = choices;
    this.includeHidden = includeHidden;
    this.preferred = preferred;
    this.tell = tell;
    this.shelf = shelf;
    this.edit = new PipeEdit(dictation, server);
    this.edit.see.recorded = recorded;
    shelf.onChange = () => this.soon();
    server.onEnv((moved) => {
      if (moved || (this.lost && server.here?.state === "on")) this.listen();
      this.settle();
    });
    this.end = setTimeout(() => {
      this.late = true;
      this.soon();
    }, PATIENCE);
    server.stay(dictation.on?.(this.edit));
    this.listen();
  }
  close() {
    clearTimeout(this.end);
    clearTimeout(this.due);
  }

  /** Reads the settings behind the canvas on the computer that dictation works with now. */
  private listen() {
    const { edit } = this,
      { server, see } = edit;
    for (const stop of this.stops.splice(0)) stop();
    this.lost = undefined;
    this.refused = undefined;
    this.repair = undefined;
    edit.base = undefined;
    this.shared = undefined;
    see.forget();
    for (const topic of dictation.topics ?? []) {
      const first = FIRST.some((t) => t === topic);
      if (first) this.missing.add(topic);
      this.stops.push(
        server.watch(
          topic,
          null,
          (data) => {
            see.set(topic, data);
            this.missing.delete(topic);
            this.settle();
          },
          () => {
            this.missing.delete(topic);
            this.settle();
          },
        ),
      );
    }
    const { sources } = edit,
      parts = new Map<(typeof sources)[number], Values>();
    for (const source of sources)
      this.stops.push(
        server.watch(
          source.from,
          { paths: source.paths },
          (data) => {
            parts.set(source, data);
            if (sources.every((s) => s.late || parts.has(s))) {
              edit.base = Object.assign({}, ...parts.values()) as Values;
              this.shared = edit.base;
            }
            this.soon();
          },
          (no) => {
            if (!source.late) this.lost = no;
            this.soon();
          },
        ),
      );
  }
  private settle() {
    if (this.edit.server.stay(dictation.on?.(this.edit))) this.listen();
    this.soon();
  }
  /** Many things arrive together, and every canvas is read for a list. */
  private soon() {
    this.due ??= setTimeout(() => {
      this.due = undefined;
      // What is on the canvas now is on its way to be saved.
      if (this.choosing !== undefined) return;
      try {
        this.look();
      } catch (no) {
        this.tell({ trouble: String(no) });
      }
    });
  }
  private look() {
    const { edit, lost, late } = this;
    if (lost) return this.tell({ trouble: lost.message });
    if (!edit.base) return late ? this.tell({ trouble: "אין תשובה מהמחשב" }) : undefined;
    const device = edit.see.get("voice.device");
    if (!device) {
      this.ways = [];
      return !late && this.missing.has("voice.device")
        ? undefined
        : this.tell({ trouble: "לא הצלחתי לקרוא את הגדרות הקול במכשיר." });
    }
    const blocked = unavailableRoute(edit.see);
    if (blocked) {
      this.ways = [];
      return this.tell({ trouble: blocked });
    }
    if (!late && device?.route !== "device" && this.missing.has("voice.status")) return;
    if (this.deviceWay && this.shared) {
      const steps = onDevice(edit.see) ? this.deviceWay.read() : undefined;
      edit.base =
        steps === undefined
          ? this.shared
          : {
              ...this.shared,
              [STEPS]: steps as unknown as Values[string],
            };
    }
    this.ways = this.list();
    this.show();
  }
  private show() {
    const { choosing, refused, ways } = this;
    const rows: Ways.DictationWay[] = ways.map(({ graph: _, ...way }) => way);
    if (onDevice(this.edit.see) && this.deviceWay?.read() !== undefined) {
      rows.push({
        id: "shared",
        title: "לפי ההגדרה בסטודיו",
        note: "ביטול הבחירה המקומית וחזרה למסלול המשותף",
        current: false,
        saved: false,
      });
    }
    this.tell({
      ways: rows,
      ...(choosing === undefined ? {} : { choosing }),
      ...(refused === undefined ? {} : { trouble: refused }),
      ...(refused && this.repair ? { repair: this.repair } : {}),
    });
  }

  /** Shows what is saved now, which a ready-made canvas builds on. */
  private reset() {
    const { edit } = this;
    edit.board.open(edit.toGraph(edit.base!));
    edit.check();
  }
  private put(graph: () => Graph) {
    this.reset();
    this.edit.load(graph());
  }
  /** Paths that choosing a way leaves alone for this device. */
  private get apart() {
    return onDevice(this.edit.see) ? [...APART, ...COMPUTER_ENGINE] : APART;
  }
  /** What choosing the open canvas saves. */
  private get changes() {
    if (this.deviceWay && onDevice(this.edit.see)) {
      return this.edit.changes.filter((change) => change.path === STEPS);
    }
    const ignored = this.apart;
    return this.edit.changes.filter((c) => !ignored.includes(c.path));
  }
  /** Whether the open canvas is what dictation goes by now. */
  private get isNow() {
    const { base, reading } = this.edit;
    return (
      !reading.problems.length &&
      !this.mute &&
      this.changes.every((c) => c.path === STEPS) &&
      meaning(base!, this.edit.see) === meaning(reading.values, this.edit.see)
    );
  }
  private list(): readonly Way[] {
    const { edit, shelf } = this;
    const way = (
      id: string,
      title: string,
      graph: () => Graph,
      available: boolean,
      note?: string,
    ): Way => {
      this.put(graph);
      const issue =
        edit.reading.problems[0]?.text ??
        (this.mute ? "יש לבחור קול שמור בצומת של זיהוי הקול" : undefined);
      const current = this.isNow;
      return {
        id,
        title,
        graph,
        current,
        available,
        ...(issue ? { issue } : {}),
        saved: note === undefined,
        note: note === undefined ? this.cards() : note,
      };
    };
    this.reset();
    const presets = edit.presets.filter((p) => p.quickPick);
    // A matching topology does not say which voice or thresholds a saved filter uses.
    const allowed = new Set(
      presets
        .map((preset) => preset.graph())
        .filter((graph) => !graph.nodes.some((node) => needsVoice(node.type)))
        .map(pipeline),
    );
    const saved = shelf.canvases.flatMap(({ graph, dictationApproved, id, name }) => {
      const key = "saved:" + id;
      const available =
        this.choices.get(key) ??
        (dictationApproved === true ||
          allowed.has(pipeline(dictation.restore?.(graph, edit.see) ?? graph)));
      return available || this.includeHidden ? [way(key, name, () => graph, available)] : [];
    });
    const rows = [
      ...saved,
      ...edit.presets.flatMap((p) => {
        const key = "made:" + p.title;
        const available = this.choices.get(key) ?? !!p.quickPick;
        return available || this.includeHidden
          ? [way(key, p.quickTitle ?? p.title, p.graph, available, p.note)]
          : [];
      }),
    ];
    // Equivalent copies can match the same settings. Honor the explicit star only while it still matches.
    const current =
      rows.find((row) => row.current && row.id === this.preferred) ??
      rows.find((row) => row.current && row.available) ??
      rows.find((row) => row.current);
    return rows.map((row) => (row.current && row !== current ? { ...row, current: false } : row));
  }
  /**
   * What the open canvas has between the microphone and the draft, in the order of the way, and
   * what hears the words again after it.
   */
  private cards() {
    const { edit } = this,
      { graph } = edit.board;
    return [...onTheWay(graph), ...(edit.board.node(REHEARING_CARD) ? [REHEARING_CARD] : [])]
      .filter((id) => id !== "mic" && id !== "draft")
      .map(edit.title)
      .join(", ");
  }

  /** A card on the open canvas that waits for a voice which only another device has. */
  private get mute() {
    const { board, see } = this.edit,
      way = onTheWay(board.graph);
    return board.graph.nodes.find(
      ({ id, type, params }) =>
        way.has(id) &&
        needsVoice(type) &&
        !voicesOf(see, voiceKind(type)!).some(([voice]) => voice === params.who),
    );
  }

  /** Whether the way of now can be chosen again, just as it is, once these changes are saved. */
  private comesBack(changes: readonly StudioChange[]) {
    const { edit } = this,
      now = edit.base!,
      ignored = this.apart,
      way = this.ways.find((w) => w.current);
    if (!way) return false;
    edit.base = { ...now, ...Object.fromEntries(changes.map((c) => [c.path, c.next])) };
    this.put(way.graph);
    const { values } = edit.reading;
    edit.base = now;
    return (
      meaning(values, edit.see) === meaning(now, edit.see) &&
      Object.keys(now).every(
        (path) =>
          path === STEPS || ignored.includes(path) || equalJson(now[path]!, values[path] ?? null),
      )
    );
  }
  /** The settings hold the voices, so keep every saved voice rather than pruning unseen shelves. */
  private withVoices(changes: readonly StudioChange[]) {
    const kept = Object.entries(savedSteps(this.edit.base)?.voices ?? {});
    if (!kept.length) return changes;
    return changes.map((change) => {
      if (change.path !== STEPS) return change;
      const next = change.next as unknown as SpeechSteps | null,
        steps = next ?? COMPUTER_STEPS;
      return {
        ...change,
        next: {
          ...steps,
          voices: { ...Object.fromEntries(kept), ...next?.voices },
        } as unknown as StudioChange["next"],
      };
    });
  }
  async choose(id: string, readVoice?: () => Promise<Ways.DictationReference | null>) {
    if (this.choosing !== undefined) return false;
    this.choosing = id;
    this.refused = undefined;
    this.repair = undefined;
    this.show();
    try {
      this.refused = await this.save(id, readVoice);
    } catch (no) {
      this.refused = no instanceof Error ? no.message : String(no);
    }
    this.choosing = undefined;
    this.show();
    this.soon();
    return this.refused === undefined;
  }
  /** Answers why it was not saved, if it was not. */
  private async save(id: string, readVoice?: () => Promise<Ways.DictationReference | null>) {
    if (id === "shared" && this.deviceWay && onDevice(this.edit.see)) {
      this.deviceWay.save(undefined);
      return undefined;
    }
    const { edit, shelf } = this,
      way = this.ways.find((w) => w.id === id);
    if (!way || !edit.base) return "הקנבס הזה כבר לא כאן";
    if (way.current) return undefined;
    this.put(way.graph);
    if (readVoice && this.mute) {
      const env = edit.server.env,
        nowBase = edit.base;
      const voice = await readVoice();
      if (edit.base !== nowBase || edit.server.env !== env)
        return "החיבור השתנה. בחר שוב את ההכתבה.";
      edit.see.recorded = voice ? [voice] : [];
      this.put(way.graph);
    }
    const now = edit.toGraph(edit.base);
    const { problems } = edit.reading,
      { mute } = this,
      { sources } = edit,
      { env } = edit.server,
      changes = this.withVoices(this.changes);
    if (problems.length || mute) {
      this.repair = { feature: "dictation", at: id, ...(env ? { env } : {}) };
    }
    if (problems.length)
      return `${problems[0]!.text.trim().replace(/\.+$/, "")}. אפשר לסדר את זה בקנבס של ההכתבה בסטודיו`;
    if (mute)
      return `ל־”${edit.nameOf(mute)}” אין כאן קול שמור. אפשר לבחור אותו בקנבס של ההכתבה בסטודיו`;
    if (this.deviceWay && onDevice(edit.see)) {
      this.deviceWay.save(effectiveSteps(edit.reading.values, edit.see));
      return undefined;
    }
    if (!edit.allowed) return new Refusal("forbidden", "").message;
    if (!this.comesBack(changes) && !(await shelf.addLocal(nameOfNow(), now)).durable)
      return "הקנבס שעובד עכשיו לא שמור, ולא הצלחתי לשמור אותו, אז לא החלפתי אותו";
    const kept = await edit.send(changes, env, sources);
    if (edit.base) edit.base = { ...edit.base, ...kept };
    return undefined;
  }
}

export const openDictationWays: typeof Ways.openDictationWays = (
  host,
  on,
  deviceWay,
  includeHidden = false,
) => {
  let hear: ((message: ToStudio) => void) | undefined,
    closed = false,
    menu: Menu | undefined,
    store: Store | undefined,
    last: Promise<unknown> = Promise.resolve();
  const session = openStudioSession(host, (message) =>
      // Never while the message that it answers is still being sent.
      queueMicrotask(() => hear?.(message)),
    ),
    met = (async () => {
      const { server } = await Server.meet({
        send: session.receive,
        hear: (tell) => {
          hear = tell;
        },
      });
      if (!server || closed) return undefined;
      store = await Store.open();
      if (closed) {
        store.close();
        return undefined;
      }
      const [menuSettings, shelf, recorded] = await Promise.all([
        host.localCanvases?.read(menuShelf),
        Shelf.open(dictation.id, store, server),
        store.get<readonly Voice[]>("voices"),
      ]);
      if (closed) return undefined;
      return (menu = new Menu(
        server,
        shelf,
        recorded ?? [],
        (view) => {
          if (!closed) on(view);
        },
        new Map(
          (menuSettings?.canvases ?? []).flatMap((value) =>
            value &&
            typeof value === "object" &&
            "id" in value &&
            typeof value.id === "string" &&
            "available" in value &&
            typeof value.available === "boolean"
              ? [[value.id, value.available] as const]
              : [],
          ),
        ),
        includeHidden,
        menuSettings?.canvases.flatMap((row) =>
          row &&
          typeof row === "object" &&
          "id" in row &&
          row.id === "default" &&
          "preferred" in row &&
          typeof row.preferred === "string"
            ? [row.preferred]
            : [],
        )[0],
        deviceWay,
      ));
    })();
  met.then(
    (found) => found || closed || on({ trouble: "הסטודיו לא ענה" }),
    (error: unknown) => closed || on({ trouble: String(error) }),
  );
  return {
    choose(id, readVoice) {
      const chosen = met.then((found) => found?.choose(id, readVoice) ?? false);
      last = chosen.catch(() => undefined);
      return chosen;
    },
    close() {
      closed = true;
      menu?.close();
      store?.close();
      void last.then(session.close);
    },
  };
};

/** Use the microphone menu's own validation, environment, voice and device rules. */
export const configureDictation: typeof Ways.configureDictation = async (
  host,
  { id, action },
  deviceWay,
) => {
  const local = host.localCanvases;
  if (!local) throw new Error("אחסון מקומי אינו זמין");
  let menu: Ways.DictationWays | undefined;
  let trouble: string | undefined;
  try {
    const rows = await new Promise<readonly Ways.DictationWay[]>((resolve, reject) => {
      menu = openDictationWays(
        host,
        (view) => {
          trouble = view.trouble;
          if (view.ways) resolve(view.ways);
          else if (trouble) reject(new Error(trouble));
        },
        deviceWay,
        true,
      );
    });
    const chosen = rows.find((item) => item.id === id);
    if (action !== "list") {
      if (!chosen || !menu) throw new Error("הפייפליין כבר לא זמין");
      if (action !== "disable" && chosen.issue) throw new Error(chosen.issue);
      if (action === "default" && !(await menu.choose(id)))
        throw new Error(trouble ?? "בחירת ברירת המחדל נכשלה");
      await local.update({
        feature: menuShelf,
        put: [
          { id, available: action !== "disable" },
          ...(action === "default" ? [{ id: "default", preferred: id }] : []),
        ],
      });
    }
    return rows.map((row) => ({
      id: row.id,
      available: row === chosen && action !== "list" ? action !== "disable" : !!row.available,
      current: action === "default" ? row === chosen : row.current,
      ...(row.issue ? { issue: row.issue } : {}),
    }));
  } finally {
    menu?.close();
  }
};
