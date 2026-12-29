import type { McpServerAvailabilityMode } from "@t3tools/contracts/agentTools";

import type { StudioChange, StudioValues } from "./coreProtocol.ts";

/** How agents get one MCP server. The studio never sees more of a definition than this. */
export interface StudioToolUse {
  /** The name of the server. */
  readonly id: string;
  readonly use: McpServerAvailabilityMode;
  /** Set when the project defines it by itself, so there is no general choice to go back to. */
  readonly own?: true;
}
export interface StudioToolServer {
  readonly id: string;
  /** Agents start a program, or connect to an address. */
  readonly kind: "program" | "address";
  /** How many projects chose something else for it. */
  readonly others: number;
}
/** A server that an agent could not start the last time it tried. */
interface StudioToolFailure {
  readonly id: string;
  /** The provider, by the name that a person knows. */
  readonly agent: string;
  readonly from: "agent" | "settings" | "project";
  readonly projectId: string | null;
  /** Whether `agents.off` can keep it out. */
  readonly canTurnOff: boolean;
}

export interface StudioToolOps {
  /**
   * Follows the rules of `settings.save`, for the paths of the topic `tools`. The app builds what
   * it sends from the definitions that it has. A change that would add or delete a definition is
   * refused.
   */
  "tools.save": {
    readonly input: { readonly changes: readonly StudioChange[] };
    readonly output: StudioValues;
  };
}
export interface StudioToolTopics {
  /**
   * `servers`, `skills.on`, `skills.off`, `agents.off` and `gortex`, which is read only. A project
   * has `project.<id>.servers`, `.skills.off` and `.skills.on`, with only the choices of its own.
   * `null` is something that computer does not have, such as a project that is gone.
   */
  readonly tools: {
    readonly input: { readonly paths: readonly string[] };
    readonly data: StudioValues;
  };
  readonly "tools.about": {
    readonly input: null;
    readonly data: {
      readonly servers: readonly StudioToolServer[];
      /** The projects with choices of their own, and the servers that only they define. */
      readonly projects: readonly {
        readonly id: string;
        readonly choices: number;
        readonly servers: readonly StudioToolServer[];
      }[];
      readonly failed: readonly StudioToolFailure[];
      /** The projects that hold something this connection may not write, and so cannot save. */
      readonly locked: readonly string[];
    };
  };
  /** Servers that were signed in to once, and need it again. */
  readonly "tools.signin": { readonly input: null; readonly data: readonly string[] };
  /** The servers in the files of Claude and Codex themselves, which `agents.off` can keep out. */
  readonly "tools.agents": { readonly input: null; readonly data: readonly string[] };
  /** The names of the skills that agents on that computer find. */
  readonly "tools.skills": { readonly input: null; readonly data: readonly string[] };
}
