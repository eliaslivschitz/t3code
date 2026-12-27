import type {
  StudioOps,
  StudioProvider,
  StudioThread,
  StudioTopic,
  StudioTopics,
} from "@t3tools/client-runtime/studio/protocol";
import { choicesOf, type Field, type Options, type Params, type Value } from "./board.ts";
import type { Voice } from "./app.ts";
import type { Values } from "./pipe.ts";
import type { Each, Server } from "./server.ts";

/** A model with the options chosen for it, the way the settings keep it. */
export interface Chosen {
  readonly instanceId: string;
  readonly model: string;
  readonly options?: readonly { readonly id: string; readonly value: string | boolean }[];
}
/** One row of a list of models. */
export interface ModelRow {
  readonly model: Chosen | null;
  readonly note: string;
}

/** About this device or all computers, so it stays as it is when a canvas moves to another one. */
const EVERYWHERE: ReadonlySet<StudioTopic> = new Set([
  "projects.all",
  "voice.device",
  "assistant.active",
  "phone.models",
  "aloud.voices",
  "aloud.catalogs",
  "aloud.state",
]);
/** Some names in a line. */
const listed = (names: readonly string[]) =>
  names.length > 3 ? `${names[0]}, ${names[1]} ועוד ${names.length - 2}` : names.join(", ");

/** What the app told this page about what is around a canvas: projects, models and so on. */
export class See {
  private readonly got = new Map<StudioTopic, unknown>();
  private readonly gotEach = new Map<StudioTopic, Each<unknown>>();
  /** Why something will not arrive from there, in words. */
  lost: string | undefined;
  /** Which canvas is open, in a feature that has many. */
  doc = "";
  /** The saved settings that the canvas started from. */
  base: Values | undefined;
  /** The voices and words that the sound canvas recorded on this device. */
  recorded: readonly Voice[] = [];
  /** Chats that were looked up, by id. `null` is one that is not there any more. */
  readonly threads = new Map<string, StudioThread | null>();
  private readonly server: Server;

  constructor(server: Server) {
    this.server = server;
  }
  /** The computer that the canvas works on. */
  get env() {
    return this.server.env;
  }
  get here() {
    return this.server.here;
  }
  /** The computer for whatever is the same on all of them. */
  get home() {
    return this.server.home;
  }
  computer = (env: string | null | undefined) => this.server.envs.find((e) => e.id === env);
  /** What a computer is called, where there is more than one to tell apart. */
  nameOf = (env: string | null | undefined) => this.server.nameOf(env);
  /** Says where, for a fact about one computer. */
  atOf = (env: string | null | undefined) => {
    const name = this.nameOf(env);
    return name ? `ב־${name}` : "במחשב";
  };
  /** The same for the computer that the canvas works on. */
  get at() {
    return this.atOf(this.env);
  }

  get<K extends StudioTopic>(topic: K) {
    return this.got.get(topic) as StudioTopics[K]["data"] | undefined;
  }
  set(topic: StudioTopic, data: unknown) {
    this.got.set(topic, data);
  }
  /** What every computer told about its own part of something, such as its tasks. */
  each<K extends StudioTopic>(topic: K) {
    return this.gotEach.get(topic) as Each<StudioTopics[K]["data"]> | undefined;
  }
  setEach(topic: StudioTopic, all: Each<unknown>) {
    this.gotEach.set(topic, all);
  }
  /** The canvas works on another computer now. */
  forget() {
    this.lost = undefined;
    for (const topic of this.got.keys()) if (!EVERYWHERE.has(topic)) this.got.delete(topic);
  }

  get providers(): readonly StudioProvider[] {
    return this.get("models") ?? [];
  }
  readonly projects = (): Options =>
    (this.get("projects") ?? []).map((p) => [p.id, p.title] as const);
  /** Where something that several computers have is opened: on the usual one, if that has it. */
  readonly usual = <T extends { readonly env: string }>(on: readonly T[]) =>
    on.find(({ env }) => env === this.home) ??
    on.find(({ env }) => this.computer(env)?.state === "on") ??
    on[0];
  /** The projects of all computers, each once. `now` may be an id of one of them. */
  readonly projectsOfAll = (now?: Value): Options =>
    (this.get("projects.all") ?? []).flatMap(({ title, on }) => {
      const found = on.find(({ id }) => id === now) ?? this.usual(on);
      return found ? [[found.id, title] as const] : [];
    });
  /** The computer that has this project. */
  computerOf = (projectId: string) =>
    this.get("projects.all")
      ?.flatMap((p) => p.on)
      .find((p) => p.id === projectId)?.env;
  project = (id: string) =>
    this.get("projects")?.find((p) => p.id === id)?.title ??
    this.get("projects.all")?.find((p) => p.ids.includes(id))?.title ??
    id;
  /** The projects of all computers, for a rule that they share. `now` may be an id of one of them. */
  readonly projectNames = (now: Value): Options =>
    (this.get("projects.all") ?? []).map(({ name, title, ids }) => [
      ids.find((id) => id === now) ?? name,
      title,
    ]);
  /** The projects of all computers, and whether a list has each of them. */
  projectRows(held: readonly string[]) {
    const all = this.get("projects.all") ?? [],
      lost = held.filter((id) => !all.some((p) => p.ids.includes(id)));
    return {
      known: all.map((p) => ({ ...p, has: p.ids.some((id) => held.includes(id)) })),
      lost,
    };
  }
  /** The chats of all computers that are there, the newest first. */
  async chats(wanted: StudioOps["threads.find"]["input"]) {
    const found = await this.server.askEach("threads.find", wanted);
    return found
      .flatMap(({ data }) => data)
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  /** Looks up one chat wherever it is, and answers whether that is known now. */
  async findChat(id: string) {
    const [found] = await this.chats({ ids: [id] });
    // It may be on a computer that is not there now.
    if (!found && this.server.envs.some((e) => e.state !== "on")) return false;
    this.threads.set(id, found ?? null);
    return true;
  }
  /** Looks up chats by their names, each on its own computer. */
  async findThreads(wanted: readonly { readonly env: string; readonly id: string }[]) {
    const by = new Map<string, string[]>();
    for (const { env, id } of wanted) {
      const ids = by.get(env);
      if (ids) ids.push(id);
      else by.set(env, [id]);
    }
    await Promise.all(
      [...by].map(async ([env, ids]) => {
        const found = await this.server
          .ask("threads.find", { ids, limit: ids.length }, { env })
          .catch(() => undefined);
        if (found)
          for (const id of ids) this.threads.set(id, found.find((t) => t.id === id) ?? null);
      }),
    );
  }
  model(chosen: Chosen) {
    const models = this.providers.find((p) => p.id === chosen.instanceId)?.models;
    return models?.find((m) => m.slug === chosen.model)?.name ?? chosen.model;
  }

  /** What a field holds, in a few words. Empty when there is nothing to say. */
  say(f: Field, params: Params): string {
    const value: Value = params[f.id];
    if (value === null || value === undefined || value === "") {
      if (f.unset !== undefined) return f.unset;
      if (f.type === "model" || f.type === "thread") return f.none ?? "";
      if (f.type !== "select") return "";
    }
    switch (f.type) {
      case "toggle":
        return value === true ? f.label : "";
      case "range":
      case "number":
        return `${String(value)}${f.unit ? ` ${f.unit}` : ""}`;
      case "select":
        return (
          choicesOf(f.options, params).find(([v]) => v === (value ?? ""))?.[1] ??
          String(value ?? "")
        );
      case "many": {
        const chosen = value as readonly string[];
        return listed(
          choicesOf(f.options, params).flatMap(([v, label]) => (chosen.includes(v) ? [label] : [])),
        );
      }
      case "projects": {
        if (!this.get("projects.all")) return "";
        const { known, lost } = this.projectRows(value as readonly string[]);
        return listed([
          ...known.filter((p) => p.has).map((p) => p.title),
          ...lost.map(() => "פרויקט שלא נמצא עכשיו"),
        ]);
      }
      case "model":
        return this.model(value as unknown as Chosen);
      case "models": {
        const rows = (value as unknown as readonly ModelRow[]).flatMap((r) =>
          r.model ? [this.model(r.model)] : [],
        );
        return rows.length > 2 ? `${rows[0]}, ${rows[1]} ועוד ${rows.length - 2}` : rows.join(", ");
      }
      case "thread":
        return this.threads.get(String(value))?.title ?? "שיחה שנבחרה";
      default:
        return String(value);
    }
  }
}
