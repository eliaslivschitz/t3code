import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { M } from "gt-i18n";

import { scopedProjectKey, scopeProjectRef } from "../environment/scoped.ts";
import type { matchLiveThread } from "../voice-input/liveControl.ts";
import type { HomeProjectScope } from "./homeProjectScopes.ts";
import type { EnvironmentProject } from "./models.ts";
import {
  buildProjectGroups,
  isPickableProjectMember,
  pickableProjectGroups,
  type ProjectGroupingSettings,
} from "./projectGrouping.ts";
import {
  searchAndSortProjects,
  splitProjectsByRecency,
  type ProjectDirectorySort,
} from "./projectRecency.ts";

export interface ProjectDirectoryActivity {
  readonly threadCount: number;
  readonly activeCount: number;
  readonly waitingCount: number;
  readonly standingCount: number;
  /** Null while the project has only standing threads and none waits on the reader. */
  readonly lastActiveAt: string | null;
}

/** One logical project: every checkout of it, on any machine, as the sidebar groups them. */
export interface ProjectDirectoryRow<TProject extends EnvironmentProject = EnvironmentProject> {
  /** The sidebar's project scope key, so a selection here is the sidebar's filter. */
  readonly key: string;
  readonly title: string;
  readonly representative: TProject;
  readonly members: ReadonlyArray<TProject>;
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly threadCount: number;
  readonly activeCount: number;
  readonly waitingCount: number;
  readonly standingCount: number;
  /** The latest activity of any member, falling back to the newest creation time. */
  readonly lastActiveAt: string;
  readonly createdAt: string;
}

const latest = (a: string, b: string) => (a >= b ? a : b);

export function buildProjectDirectoryRows<TProject extends EnvironmentProject>(
  input: {
    readonly projects: ReadonlyArray<TProject>;
    readonly settings: ProjectGroupingSettings;
    readonly preferredEnvironmentId?: EnvironmentId | null;
    readonly activity: ReadonlyMap<string, ProjectDirectoryActivity>;
  },
  resolve?: M,
): ProjectDirectoryRow<TProject>[] {
  return buildProjectGroups(
    {
      projects: input.projects,
      settings: input.settings,
      groupScratchProjects: true,
      preferredEnvironmentId: input.preferredEnvironmentId ?? null,
    },
    resolve,
  ).flatMap((group) => {
    if (group.archived) return [];
    const members = group.members.map((member) => member.project).filter(isPickableProjectMember);
    if (members.length === 0) return [];
    let threadCount = 0;
    let activeCount = 0;
    let waitingCount = 0;
    let standingCount = 0;
    let lastActiveAt = "";
    let createdAt = "";
    for (const member of members) {
      const signals = input.activity.get(
        scopedProjectKey(scopeProjectRef(member.environmentId, member.id)),
      );
      threadCount += signals?.threadCount ?? 0;
      activeCount += signals?.activeCount ?? 0;
      waitingCount += signals?.waitingCount ?? 0;
      standingCount += signals?.standingCount ?? 0;
      if (signals?.lastActiveAt) lastActiveAt = latest(lastActiveAt, signals.lastActiveAt);
      createdAt = latest(createdAt, member.createdAt);
    }
    return {
      key: group.key,
      title: group.label,
      representative: members.includes(group.representative) ? group.representative : members[0]!,
      members,
      environmentIds: [...new Set(members.map((member) => member.environmentId))],
      threadCount,
      activeCount,
      waitingCount,
      standingCount,
      lastActiveAt: lastActiveAt || createdAt,
      createdAt,
    };
  });
}

/** Recent rows are the ones worked on in the last 14 days; every other row is earlier. */
export function splitProjectDirectoryRows<TRow extends { readonly lastActiveAt: string }>(
  rows: readonly TRow[],
  nowMs: number,
) {
  return splitProjectsByRecency(rows, (row) => row.lastActiveAt, nowMs);
}

export type { ProjectDirectorySort } from "./projectRecency.ts";

/** The rows the query keeps, in the chosen order. A query also matches the machines of a row. */
export function visibleDirectoryRows<TRow extends ProjectDirectoryRow>(
  rows: ReadonlyArray<TRow>,
  options: {
    readonly query: string;
    readonly sort: ProjectDirectorySort;
    readonly locale: string;
    readonly machineLabel: (environmentId: EnvironmentId) => string;
  },
): TRow[] {
  return searchAndSortProjects(rows, {
    ...options,
    searchTerms: (row) => [
      ...row.members.map((member) => member.workspaceRoot),
      ...row.environmentIds.map(options.machineLabel),
    ],
  });
}

export type ProjectDirectoryFilterRow = Pick<ProjectDirectoryRow, "members" | "environmentIds">;

const sharesCheckout = (scope: HomeProjectScope, row: ProjectDirectoryFilterRow) =>
  scope.projectRefs.some((ref) =>
    row.members.some(
      (member) => member.environmentId === ref.environmentId && member.id === ref.projectId,
    ),
  );

/** The thread list's filter scope for a directory row, matched by checkout. */
export function filterScopeForRow(
  scopes: ReadonlyArray<HomeProjectScope>,
  row: ProjectDirectoryFilterRow,
) {
  return pickableProjectGroups(scopes).find((scope) => sharesCheckout(scope, row)) ?? null;
}

/** Whether the thread list's project filter is this row, on a machine the list still shows. */
export function isRowFiltered(
  active: HomeProjectScope | null,
  selectedEnvironmentId: EnvironmentId | null,
  row: ProjectDirectoryFilterRow,
) {
  return (
    active !== null &&
    sharesCheckout(active, row) &&
    (selectedEnvironmentId === null || row.environmentIds.includes(selectedEnvironmentId))
  );
}

// The descriptions and results below are protocol text for the live model.
/* oxlint-disable t3code/no-untranslated-copy -- live model actions and receipts */
export function liveProjectActions(input: {
  readonly readProjects: () => ReadonlyArray<ProjectDirectoryRow>;
  readonly readMachines: () => ReadonlyArray<{ environmentId: EnvironmentId; title: string }>;
  readonly match: typeof matchLiveThread;
  readonly setFilter: (row: ProjectDirectoryRow | null) => void;
  readonly openProject: (project: EnvironmentProject) => unknown;
  readonly openMachine: (id: EnvironmentId) => unknown;
}) {
  const choose = <T extends { title: string }>(
    entries: ReadonlyArray<T>,
    value: string | undefined,
  ) => {
    const entry = input.match(entries, value ?? "");
    if (entry === null) throw new Error("No match. Ask the caller for the name.");
    if (entry === "many") throw new Error("Several matches. Ask the caller which one.");
    return entry;
  };
  return [
    {
      id: "search_projects",
      description: "List project names matching the optional words. A project can span machines.",
      value: "optional project name or part of it",
      run: async (value?: string) => {
        const needle = value?.trim().toLowerCase();
        return JSON.stringify(
          input
            .readProjects()
            .filter((row) => !needle || row.title.toLowerCase().includes(needle))
            .slice(0, 30)
            .map((row) => row.title),
        );
      },
    },
    {
      id: "filter_threads_by_project",
      description: "Set the sidebar thread list filter to one project",
      value: "project name",
      run: async (value?: string) => {
        const row = choose(input.readProjects(), value);
        input.setFilter(row);
        return `Filtered threads by ${row.title}.`;
      },
    },
    {
      id: "clear_project_filter",
      description: "Clear the thread list's project filter",
      run: async () => {
        input.setFilter(null);
        return "Cleared the project filter.";
      },
    },
    {
      id: "open_project",
      description: "Open a project dashboard without changing the thread filter",
      value: "project name",
      run: async (value?: string) => {
        const row = choose(input.readProjects(), value);
        await input.openProject(row.representative);
        return `Opened ${row.title}.`;
      },
    },
    {
      id: "open_machine",
      description: "Open a machine's details and running threads. Omit the name to list machines.",
      value: "optional machine name",
      run: async (value?: string) => {
        const machines = input.readMachines();
        if (!value?.trim()) return JSON.stringify(machines.map((machine) => machine.title));
        const machine = choose(machines, value);
        await input.openMachine(machine.environmentId);
        return `Opened ${machine.title}.`;
      },
    },
  ];
}
/* oxlint-enable t3code/no-untranslated-copy */
