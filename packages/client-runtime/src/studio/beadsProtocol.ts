import type { BeadsState } from "@t3tools/contracts/beads";

/** The task database of one project. */
export interface StudioTaskBook {
  readonly id: string;
  readonly name: string;
  readonly state: BeadsState;
  /** Only while it runs. The first two are missing on an older computer. */
  readonly counts: {
    readonly open?: number;
    readonly closed?: number;
    readonly ready: number;
    readonly inProgress: number;
  } | null;
}
export interface StudioBeadsOps {
  /** Reads `beads.state` again, because the server does not tell when it changes. */
  "beads.refresh": { readonly input: null; readonly output: null };
}
export interface StudioBeadsTopics {
  /** Looking at it starts no database: only one that runs already is asked for its numbers. */
  readonly "beads.state": {
    readonly input: null;
    readonly data: {
      /** Whether the two programs behind it are on that computer. */
      readonly bd: boolean;
      readonly dolt: boolean;
      readonly projects: readonly StudioTaskBook[];
    };
  };
}
