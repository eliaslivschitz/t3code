import type { StudioChange, StudioValues } from "./coreProtocol.ts";

/** One task as the server reports it, beside what a person edits. */
export interface StudioTask {
  readonly id: string;
  readonly title: string;
  readonly on: boolean;
  /** Runs on each request from outside, and so never by itself. */
  readonly request: boolean;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
  readonly status: "never" | "queued" | "running" | "succeeded" | "failed";
  readonly error: string | null;
  readonly runCount: number;
  readonly threadId: string | null;
  /** The name of that chat, or `null` when it is gone or archived. */
  readonly threadTitle: string | null;
  /** Why this computer does not run it, whatever its settings say. */
  readonly blocked: string | null;
}
/** One request that came in, without where it came to and what was in it. */
export interface StudioTaskDelivery {
  readonly id: string;
  readonly at: string;
  /** Such as `accepted`, `filtered` or `duplicate`. A newer server may know more. */
  readonly outcome: string;
  readonly error: string | null;
  /** It still waits for others like it, to be sent as one. */
  readonly waiting: boolean;
  /** Placeholders of the message that the request had nothing for. */
  readonly missing: readonly string[];
}

export interface StudioTaskOps {
  /**
   * Follows the rules of `settings.save`, for the changes of one task. One that is not there yet is
   * created when its first values are saved, and clearing the title deletes the task.
   */
  "tasks.save": {
    readonly input: { readonly changes: readonly StudioChange[] };
    readonly output: StudioValues;
  };
  /** Really sends its message to an agent, whether the task is on or off. */
  "tasks.run": { readonly input: { readonly id: string }; readonly output: null };
  /** The last requests of a task that waits for them, newest first. */
  "tasks.deliveries": {
    readonly input: { readonly id: string };
    readonly output: readonly StudioTaskDelivery[];
  };
}
export interface StudioTaskTopics {
  /**
   * Paths are `task.<id>.<field>`, with the fields of a scheduled task. A webhook schedule says
   * only `signed` about its signature: its address and its secret never come here. `zone` is the
   * time zone that the computer reads hours in, and cannot be saved.
   */
  readonly tasks: {
    readonly input: { readonly paths: readonly string[] };
    readonly data: StudioValues;
  };
  readonly "tasks.list": { readonly input: null; readonly data: readonly StudioTask[] };
}
