import {
  buildWorkItemSections,
  type WorkItemTreeNode,
} from "@t3tools/client-runtime/state/work-item-tree";
import type {
  EnvironmentId,
  ProjectId,
  ThreadId,
  WorkItemHome,
  WorkItemStatus,
  WorkItemSummary,
} from "@t3tools/contracts";

export const WORK_ITEM_TITLE_MAX_LENGTH = 240;

const WORK_ITEM_TITLE_DISALLOWED_CONTROLS = /[\u2028\u2029\u202A-\u202E\u2066-\u2069]/;
const WORK_ITEM_TITLE_INVISIBLE_OR_COMBINING =
  /[\u00AD\u115F\u1160\u180E\u200B-\u200F\u2060-\u2065\u2800\u3164\uFEFF\p{M}]/gu;

function hasAsciiControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function isValidWorkItemTitle(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > WORK_ITEM_TITLE_MAX_LENGTH) return false;
  if (hasAsciiControlChar(trimmed) || WORK_ITEM_TITLE_DISALLOWED_CONTROLS.test(trimmed)) {
    return false;
  }
  return trimmed.replace(WORK_ITEM_TITLE_INVISIBLE_OR_COMBINING, "").trim().length > 0;
}

export type WorkItemFilter = "open" | "all" | "done";

export interface WorkItemsProjectRef {
  readonly id: ProjectId;
  readonly title: string;
}

export interface WorkItemsThreadRef {
  readonly id: ThreadId;
  readonly title: string;
  readonly projectId: ProjectId | null;
}

export interface WorkItemsEnvironmentInput {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly canWrite: boolean;
  readonly items: ReadonlyArray<WorkItemSummary>;
  readonly projects: ReadonlyArray<WorkItemsProjectRef>;
  readonly threads: ReadonlyArray<WorkItemsThreadRef>;
}

export interface WorkItemsHomeOption {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly home: WorkItemHome;
  readonly label: string;
}

export interface WorkItemsTreeRow {
  readonly environmentId: EnvironmentId;
  readonly item: WorkItemSummary;
  readonly canWrite: boolean;
  readonly isClosed: boolean;
  readonly dimmedContext: boolean;
  readonly children: ReadonlyArray<WorkItemsTreeRow>;
}

export interface WorkItemsSectionView {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | null;
  readonly home: WorkItemHome;
  readonly label: string;
  readonly projectBadge: string | null;
  readonly openCount: number;
  readonly totalCount: number;
  readonly roots: ReadonlyArray<WorkItemsTreeRow>;
}

export interface WorkItemsBoardModel {
  readonly sections: ReadonlyArray<WorkItemsSectionView>;
  readonly homeOptions: ReadonlyArray<WorkItemsHomeOption>;
  readonly counts: {
    readonly open: number;
    readonly done: number;
    readonly all: number;
  };
}

export function isClosedStatus(status: WorkItemStatus): boolean {
  return status === "done" || status === "canceled";
}

export function nextToggleStatus(status: WorkItemStatus): WorkItemStatus {
  return isClosedStatus(status) ? "todo" : "done";
}

function matchesFilter(status: WorkItemStatus, filter: WorkItemFilter): boolean {
  if (filter === "all") return true;
  const closed = isClosedStatus(status);
  return filter === "done" ? closed : !closed;
}

function filterTreeNodes(
  nodes: ReadonlyArray<WorkItemTreeNode>,
  environmentId: EnvironmentId,
  canWrite: boolean,
  filter: WorkItemFilter,
): ReadonlyArray<WorkItemsTreeRow> {
  const result: Array<WorkItemsTreeRow> = [];
  for (const node of nodes) {
    const filteredChildren = filterTreeNodes(node.children, environmentId, canWrite, filter);
    const selfMatches = matchesFilter(node.item.status, filter);
    if (!selfMatches && filteredChildren.length === 0) continue;
    result.push({
      environmentId,
      item: node.item,
      canWrite,
      isClosed: isClosedStatus(node.item.status),
      dimmedContext: !selfMatches,
      children: filteredChildren,
    });
  }
  return result;
}

function countTreeNodes(nodes: ReadonlyArray<WorkItemTreeNode>): {
  readonly open: number;
  readonly total: number;
} {
  let open = 0;
  let total = 0;
  for (const node of nodes) {
    total += 1;
    if (!isClosedStatus(node.item.status)) open += 1;
    const sub = countTreeNodes(node.children);
    open += sub.open;
    total += sub.total;
  }
  return { open, total };
}

function sectionHomeKey(home: WorkItemHome): string {
  switch (home._tag) {
    case "environment":
      return "environment";
    case "project":
      return `project:${home.projectId}`;
    case "thread":
      return `thread:${home.threadId}`;
  }
}

export function buildWorkItemsBoard(
  environments: ReadonlyArray<WorkItemsEnvironmentInput>,
  filter: WorkItemFilter,
): WorkItemsBoardModel {
  const showEnvironmentLabel = environments.length > 1;
  const writableEnvironments = environments.filter((env) => env.canWrite);
  const showEnvOnHomeOptions = writableEnvironments.length > 1;

  const sections: Array<WorkItemsSectionView> = [];
  const homeOptions: Array<WorkItemsHomeOption> = [];
  let openCount = 0;
  let doneCount = 0;

  for (const env of environments) {
    const projectTitleById = new Map<ProjectId, string>();
    for (const project of env.projects) {
      projectTitleById.set(project.id, project.title.trim() || project.id);
    }
    const threadById = new Map<ThreadId, WorkItemsThreadRef>();
    for (const thread of env.threads) {
      threadById.set(thread.id, thread);
    }

    if (env.canWrite) {
      const envPrefix = showEnvOnHomeOptions ? `${env.environmentLabel} · ` : "";
      homeOptions.push({
        key: `${env.environmentId}::environment`,
        environmentId: env.environmentId,
        home: { _tag: "environment" },
        label: `${envPrefix}General`,
      });
      for (const project of env.projects) {
        homeOptions.push({
          key: `${env.environmentId}::project::${project.id}`,
          environmentId: env.environmentId,
          home: { _tag: "project", projectId: project.id },
          label: `${envPrefix}${projectTitleById.get(project.id) ?? project.id}`,
        });
      }
    }

    for (const item of env.items) {
      if (isClosedStatus(item.status)) {
        doneCount += 1;
      } else {
        openCount += 1;
      }
    }

    const rawSections = buildWorkItemSections(env.items, {
      projectOrder: env.projects.map((project) => project.id),
      threadOrder: env.threads.map((thread) => thread.id),
    });

    for (const section of rawSections) {
      const filteredRoots = filterTreeNodes(section.roots, env.environmentId, env.canWrite, filter);
      if (filteredRoots.length === 0) continue;
      const counts = countTreeNodes(section.roots);
      let label = "General";
      let projectBadge: string | null = null;
      if (section.home._tag === "project") {
        label = projectTitleById.get(section.home.projectId) ?? section.home.projectId;
      } else if (section.home._tag === "thread") {
        const thread = threadById.get(section.home.threadId);
        label = thread?.title.trim() || "Thread";
        const ownerProjectId = section.resolvedProjectId ?? thread?.projectId ?? null;
        if (ownerProjectId !== null) {
          projectBadge = projectTitleById.get(ownerProjectId) ?? null;
        }
      }
      sections.push({
        key: `${env.environmentId}::${sectionHomeKey(section.home)}`,
        environmentId: env.environmentId,
        environmentLabel: showEnvironmentLabel ? env.environmentLabel : null,
        home: section.home,
        label,
        projectBadge,
        openCount: counts.open,
        totalCount: counts.total,
        roots: filteredRoots,
      });
    }
  }

  return {
    sections,
    homeOptions,
    counts: {
      open: openCount,
      done: doneCount,
      all: openCount + doneCount,
    },
  };
}
