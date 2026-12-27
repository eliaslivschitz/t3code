/**
 * The canvases for an agent, which has no screen: what they say, and edits of them. All that they
 * mean comes from the same features that the page draws.
 */
import { changesBetween } from "@t3tools/client-runtime/studio/changes";
import type { FromStudio, ToStudio } from "@t3tools/client-runtime/studio/protocol";
import type * as Agent from "../agent.d.ts";
import { described, few, Impossible } from "./agent-fields.ts";
import { addable, shownOf, Steps, written } from "./agent-steps.ts";
import { defaults, portName, type BoardNode, type Graph } from "./board.ts";
import { differences } from "./differences.ts";
import { OWN } from "./extras.ts";
import { OF_DEVICE, PIPES as pipelines } from "./features/pipes.ts";
import { savedSound } from "./features/sound-saved.ts";
import { askOf, PipeEdit } from "./pipe-edit.ts";
import type { Doc, Note, Pipe, Values } from "./pipe.ts";
import { Refusal, Server, type Line } from "./server.ts";

const PIPES = [...pipelines, savedSound];
const SECONDS = 12,
  LONG = 240,
  LISTED = 12;

/** A line to the app that knows when nothing is on its way any more. */
class Mail implements Line {
  /** What never came, by its name. */
  readonly late = new Set<string>();
  private readonly line: Line;
  private readonly open = new Map<number, string>();
  private done: (() => void) | undefined;

  constructor(line: Line) {
    this.line = line;
  }
  send(message: FromStudio) {
    if (message.t === "ask" || message.t === "watch") this.open.set(message.id, message.name);
    else if (message.t === "stop") this.open.delete(message.id);
    this.line.send(message);
  }
  hear(on: (message: ToStudio) => void) {
    // Never while the message that it answers is still being sent.
    this.line.hear((message) =>
      queueMicrotask(() => {
        const name = "id" in message ? this.open.get(message.id) : undefined;
        if (message.t === "lost" && name) this.late.add(name);
        on(message);
        if ("id" in message && this.open.delete(message.id) && !this.open.size) this.done?.();
      }),
    );
  }
  get quiet() {
    return !this.open.size;
  }
  /** Waits until everything that was asked for is here, and what it set off is done. */
  async settle() {
    if (!this.quiet)
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, SECONDS * 1000);
        this.done = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    for (const name of this.open.values()) this.late.add(name);
    this.open.clear();
    await new Promise((resolve) => setTimeout(resolve));
  }
}

const said = (edit: PipeEdit, notes: readonly Note[]) =>
  notes.map((n) =>
    n.node !== undefined && edit.board.node(n.node) ? `${edit.title(n.node)}: ${n.text}` : n.text,
  );
const clip = (text: string) =>
  text.length > LONG ? `${text.slice(0, LONG)}… (${text.length} characters)` : text;
const brief = (value: unknown) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text && text.length > LONG ? clip(text) : value;
};
/** One card in a line or two: what it says, and what its settings hold. */
function cardOf(edit: PipeEdit, node: BoardNode) {
  const def = edit.board.def(node.id),
    still = edit.still(node.id),
    says = edit.says(node.id);
  return {
    id: node.id,
    ...(node.type === node.id ? {} : { type: node.type }),
    title: edit.title(node.id),
    ...(says ? { says: clip(says) } : {}),
    ...(still === undefined ? {} : { off: still }),
    ...(def.fields.length
      ? {
          values: Object.fromEntries(
            shownOf(def, node).map((f) => [f.id, brief(node.params[f.id] ?? null)]),
          ),
        }
      : {}),
    ...(def.fixed ? { fixed: true } : {}),
  };
}

export const openStudioAgent: typeof Agent.openStudioAgent = async (line) => {
  const mail = new Mail(line),
    { server } = await Server.meet(mail);
  if (!server) throw new Error("The studio did not answer");
  await mail.settle();

  /** Opens one canvas on what is saved now, or a new one that begins with `start`. */
  async function load(
    edit: PipeEdit,
    { id: doc, env }: Pick<Doc, "id" | "env"> = { id: "" },
    start?: (values: Values) => Graph,
  ) {
    const { docs } = edit.pipe,
      got: Values[] = [];
    edit.doc = doc;
    edit.place = env ?? docs?.on?.(doc);
    let trouble: Refusal | undefined;
    const { sources } = edit,
      here = new Set<(typeof sources)[number]>(),
      stops = sources.map((source) =>
        server!.watch(
          source.from,
          askOf(source),
          (data) => {
            here.add(source);
            got.push(data);
          },
          (no) => {
            if (!source.late) trouble = no;
          },
        ),
      );
    await mail.settle();
    for (const stop of stops) stop();
    if (trouble) throw trouble;
    if (sources.some((s) => !s.late && !here.has(s))) throw new Refusal("not_connected", "");
    const base: Values = Object.assign({}, ...got);
    if (docs?.on?.(doc) !== undefined && !docs.has(base, doc))
      throw new Impossible(`"${doc}" is not there any more.`);
    const first = start || docs?.has(base, doc) !== false ? undefined : docs.first?.(base);
    if (first !== undefined && first !== doc) return void (await load(edit, { id: first }));
    edit.base = base;
    edit.board.open(start ? edit.whole(start(base), base) : edit.toGraph(base));
    edit.check();
    await look(edit);
  }
  /** A card looks up what it names, such as a chat, the first time that it says it. */
  async function look(edit: PipeEdit) {
    for (let round = 0; round < 4; round++) {
      for (const n of edit.board.graph.nodes) edit.says(n.id);
      if (mail.quiet) return;
      await mail.settle();
    }
  }
  /** The canvases of a feature that has many of them here. */
  const docsOf = ({ pipe, see, base }: PipeEdit) => pipe.docs?.list(see, base) ?? undefined;
  /** One feature with what it knows. */
  async function enter(pipe: Pipe) {
    const edit = new PipeEdit(pipe, server!);
    for (const topic of pipe.topics ?? [])
      if (server!.has(topic)) server!.watch(topic, null, (data) => edit.see.set(topic, data));
    for (const topic of pipe.each ?? [])
      if (server!.has(topic)) server!.watchEach(topic, null, (all) => edit.see.setEach(topic, all));
    await mail.settle();
    if (!pipe.docs || pipe.docs.first) await load(edit);
    return edit;
  }
  const pipeOf = (feature: string) => {
    const found = PIPES.find((p) => p.id === feature || p.title === feature);
    if (found) return found;
    throw new Impossible(
      `The studio has no "${feature}".`,
      PIPES.map((p) => `${p.id} (${p.title})`),
    );
  };
  const listed = (docs: readonly Doc[]) => docs.map((d) => `${d.id} (${d.title})`);
  async function open(feature: string, canvas: string | undefined) {
    const pipe = pipeOf(feature),
      edit = await enter(pipe),
      docs = docsOf(edit),
      alike = docs?.filter((d) => d.title === canvas) ?? [],
      doc = docs?.find((d) => d.id === canvas) ?? (alike.length === 1 ? alike[0] : undefined);
    if (doc && doc.id !== edit.doc) await load(edit, doc);
    else if (!doc && canvas && canvas !== pipe.id)
      throw new Impossible(
        docs
          ? `"${pipe.title}" has no canvas "${canvas}".`
          : `"${pipe.title}" is one canvas, so leave "canvas" out.`,
        listed(docs ?? []),
      );
    else if (!edit.base || (pipe === savedSound && !edit.doc))
      throw new Impossible('It needs "canvas".', listed(docs ?? []));
    return edit;
  }
  /**
   * What changes, in words that are enough to say yes or no to. The canvas shows what will be
   * saved from here on, because a new card has another id there.
   */
  async function told(edit: PipeEdit, next: Values) {
    const found = differences(edit, edit.base!, next);
    edit.board.open(edit.toGraph(next));
    await look(edit);
    return found.map(({ title, text, added, long = [] }) => {
      const says = added === undefined ? "" : edit.says(added),
        more = [says, ...long.filter((t) => !says.includes(t))].filter(Boolean).join(" · ");
      return `${title}: ${text}${more ? ` (${clip(more.replace(/\s+/g, " "))})` : ""}`;
    });
  }
  const docOf = (edit: PipeEdit) => docsOf(edit)?.find((d) => d.id === edit.doc),
    titleOf = (edit: PipeEdit) => docOf(edit)?.title ?? edit.pipe.title,
    /** What was not there in time, so what depends on it can be missing. */
    missing = () => (mail.late.size ? { missing: [...mail.late] } : {});

  return {
    async list(feature) {
      const features = [],
        elsewhere = OF_DEVICE.map(({ title }) => `"${title}" (every device has its own)`);
      for (const pipe of feature ? [pipeOf(feature)] : PIPES) {
        const edit = await enter(pipe),
          docs = docsOf(edit),
          shown = feature ? docs : docs?.slice(0, LISTED);
        if (pipe.docs?.list(edit.see, edit.base) === null)
          elsewhere.push(`the canvases of "${pipe.title}"`);
        features.push({
          id: pipe.id,
          title: pipe.title,
          does: feature ? pipe.about : pipe.note,
          ...(docs
            ? {
                canvases: shown,
                ...(shown!.length < docs.length
                  ? { more: `${docs.length - shown!.length}. List "${pipe.id}" to see all.` }
                  : {}),
              }
            : { now: edit.base ? (pipe.headline?.(edit.base, edit.see) ?? "") : "" }),
          ...(pipe.docs?.starts.length && (!edit.base || docs)
            ? { create: pipe.docs.starts.map((s) => s.title) }
            : {}),
          ...(edit.see.lost ? { trouble: edit.see.lost } : {}),
        });
      }
      return {
        features,
        ...(feature
          ? {}
          : {
              notHere: `Cannot be edited from here yet: ${elsewhere.join(", ")}.`,
            }),
        ...missing(),
      };
    },

    async read(feature, canvas, cards) {
      const edit = await open(feature, canvas),
        { pipe, board, see, reading, doc } = edit,
        { nodes, wires } = board.graph;
      const known = new Set(cards?.length ? cards : []),
        about = board.kit.nodes.filter(
          (d) => known.has(d.type) || nodes.some((n) => n.type === d.type && known.has(n.id)),
        );
      if (known.size) {
        for (const ref of known)
          if (!about.some((d) => d.type === ref) && !nodes.some((n) => n.id === ref))
            throw new Impossible(
              `No card is "${ref}".`,
              nodes.map((n) => `${n.id} (${edit.title(n.id)})`),
            );
        const ports = (list: (typeof about)[number]["inputs"]) =>
            list.map((p) => `${p.id} (${p.label}: ${board.kit.kinds[p.kind]!.name})`),
          asked = nodes.filter((n) => known.has(n.id) || known.has(n.type)),
          models = about.some((d) =>
            d.fields.some((f) => f.type === "model" || f.type === "models"),
          );
        return {
          feature: pipe.id,
          ...(doc ? { canvas: doc } : {}),
          types: about.map((d) => ({
            type: d.type,
            title: d.title,
            hint: d.hint,
            inputs: ports(d.inputs),
            outputs: ports(d.outputs),
            ...(asked.some((n) => n.type === d.type)
              ? {}
              : { fields: d.fields.map((f) => described(f, defaults(d), see)) }),
          })),
          cards: asked.map((n) => ({
            ...cardOf(edit, n),
            values: undefined,
            fields: board.def(n.id).fields.map((f) => described(f, n.params, see)),
            // The settings of a card can bring outputs along, and name them.
            ...(board.def(n.id).outputs.some((p) => p.when)
              ? {
                  outputs: board
                    .ports(n.id, "outputs")
                    .map((p) => `${p.id} (${portName(p, n.params)})`),
                }
              : {}),
          })),
          ...(models
            ? {
                models: Object.fromEntries(
                  see.providers.map((p) => [
                    p.ready ? p.id : `${p.id} (not available now)`,
                    p.models.map((m) =>
                      m.options.length
                        ? `${m.slug} [${m.options.map((o) => o.id).join(", ")}]`
                        : m.slug,
                    ),
                  ]),
                ),
              }
            : {}),
          ...missing(),
        };
      }
      const add = addable(edit),
        { presets } = edit;
      return {
        feature: pipe.id,
        ...(doc ? { canvas: doc } : {}),
        title: titleOf(edit),
        about: pipe.about,
        cards: nodes.map((n) => cardOf(edit, n)),
        wires: wires.map(written),
        problems: said(edit, reading.problems),
        warnings: said(edit, reading.warnings),
        ...(add.length ? { add: Object.fromEntries(add.map((d) => [d.type, d.title])) } : {}),
        ...(presets.length
          ? { presets: Object.fromEntries(presets.map((p) => [p.title, p.note])) }
          : {}),
        ...missing(),
      };
    },

    async edit(feature, canvas, steps) {
      const [first] = steps,
        pipe = pipeOf(feature);
      if (!first) throw new Impossible("There are no steps.");
      const edit = first.do === "create" ? await enter(pipe) : await open(feature, canvas);
      let at = 0;
      try {
        if (first.do === "create") {
          // A feature that has its canvases on another device has none to start here.
          const starts = docsOf(edit) || !edit.base ? (pipe.docs?.starts ?? []) : [],
            start = starts.find((s) => s.title === first.title);
          if (!start)
            throw new Impossible(
              starts.length
                ? "A new canvas begins with one of these, as title."
                : `"${pipe.title}" takes no new canvas.`,
              starts.map((s) => s.title),
            );
          const extras = edit.offers(OWN);
          await load(edit, { id: pipe.docs!.newId() }, (values) =>
            start.graph(edit.see, values, extras),
          );
          at = 1;
          return await finish(`"${start.title}" הוא קנבס חדש`);
        }
        if (first.do === "delete") {
          const { docs } = pipe,
            title = titleOf(edit),
            next = edit.without(edit.base!, edit.doc);
          if (!next) throw new Impossible(`"${title}" cannot be deleted.`);
          if (steps.length > 1) throw new Impossible("Nothing can follow it.");
          return done(edit, changesBetween(edit.base!, next), {
            changed: [docs!.clears?.done(title) ?? `"${title}" נמחק`],
            problems: [],
            warnings: docs!.final ? [docs!.final] : [],
            notes: [],
          });
        }
        return await finish();
      } catch (error) {
        throw error instanceof Impossible
          ? new Impossible(
              `Step ${at + 1} (${steps[at]!.do}) is not possible, so nothing was changed. ${error.message}`,
            )
          : error;
      }

      async function finish(made?: string) {
        const work = new Steps(edit);
        for (; at < steps.length; at++) await work.take(steps[at]!);
        await look(edit);
        const { changes, reading } = edit,
          problems = said(edit, reading.problems),
          warnings = said(edit, reading.warnings),
          changed = await told(edit, reading.values);
        return done(edit, changes, {
          changed: [
            ...(made ? [made] : []),
            ...changed,
            ...(changed.length ? [] : changes.map((c) => `${c.path} changes`)),
          ],
          problems,
          warnings,
          notes: work.notes,
        });
      }
    },
  };

  function done(
    edit: PipeEdit,
    changes: PipeEdit["changes"],
    words: Pick<Agent.StudioEdit, "changed" | "problems" | "warnings" | "notes">,
  ): Agent.StudioEdit {
    const { sources, pipe } = edit,
      title = docOf(edit)?.title;
    edit.changes = changes;
    return {
      feature: pipe.id,
      canvas: edit.doc,
      title: title === undefined ? pipe.title : `${pipe.title}: ${title}`,
      ...words,
      allowed: edit.allowed,
      changes: changes.map((c) => ({
        ...c,
        place: sources.find((s) => s.paths.includes(c.path))!.from,
      })),
      async save() {
        const parts: Values[] = [];
        try {
          const kept = await edit.send(changes, server!.env, sources, parts),
            wanted: Values = {
              ...edit.base,
              ...Object.fromEntries(changes.map((c) => [c.path, c.next])),
            },
            now: Values = { ...edit.base, ...kept },
            left = changesBetween(wanted, now);
          return {
            saved: true,
            notes: [
              ...(left.length
                ? few([
                    "What is saved is not exactly what was asked for:",
                    ...differences(edit, wanted, now).map((d) => `${d.title}: ${d.text}`),
                  ])
                : []),
            ],
          };
        } catch (error) {
          if (!(error instanceof Refusal)) throw error;
          return {
            saved: false,
            notes: [
              ...(parts.length
                ? [
                    `Only a part was saved: ${parts.flatMap((part) => Object.keys(part)).join(", ")}.`,
                  ]
                : []),
              error.code === "conflict"
                ? "Someone changed the same thing meanwhile. Read the canvas again before another try."
                : error.code === "unknown"
                  ? "It is not clear whether this was saved. Read the canvas before another try."
                  : error.message,
            ],
          };
        }
      },
    };
  }
};
