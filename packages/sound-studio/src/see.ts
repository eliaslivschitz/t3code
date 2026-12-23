import type {
  StudioProvider,
  StudioThread,
  StudioTopic,
  StudioTopics,
} from "@t3tools/client-runtime/studio/protocol";
import { choicesOf, type Field, type Options, type Params, type Value } from "./board.ts";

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

/** What the app told this page about the chosen computer: its projects, its models and so on. */
export class See {
  private readonly got = new Map<StudioTopic, unknown>();
  /** Why something will not arrive from there, in words. */
  lost: string | undefined;
  /** The computer that the canvas is about. */
  env: string | null = null;
  /** Chats that were looked up, by id. `null` is one that is not there any more. */
  readonly threads = new Map<string, StudioThread | null>();

  get<K extends StudioTopic>(topic: K) {
    return this.got.get(topic) as StudioTopics[K]["data"] | undefined;
  }
  set(topic: StudioTopic, data: unknown) {
    this.got.set(topic, data);
  }
  /** The page works on another computer now. */
  forget() {
    this.lost = undefined;
    this.got.clear();
    this.threads.clear();
  }

  get providers(): readonly StudioProvider[] {
    return this.get("models") ?? [];
  }
  readonly projects = (): Options =>
    (this.get("projects") ?? []).map((p) => [p.id, p.title] as const);
  project = (id: string) => this.get("projects")?.find((p) => p.id === id)?.title ?? id;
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
        const chosen = value as readonly string[],
          names = choicesOf(f.options, params).filter(([v]) => chosen.includes(v));
        return names.length > 3
          ? `${names[0]![1]}, ${names[1]![1]} ועוד ${names.length - 2}`
          : names.map(([, label]) => label).join(", ");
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
