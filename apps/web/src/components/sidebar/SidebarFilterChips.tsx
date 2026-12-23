import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { XIcon } from "lucide-react";

import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { Button } from "../ui/button";

/** Names what the list below is filtered to, which the filter menu's icon alone does not say. */
export function SidebarFilterChips({
  projects,
  environments,
  excludedEnvironmentIds,
  onClearProjects,
  onClearEnvironments,
}: {
  readonly projects: readonly SidebarProjectSnapshot[];
  readonly environments: readonly {
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }[];
  readonly excludedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly onClearProjects: () => void;
  readonly onClearEnvironments: () => void;
}) {
  const gt = useGT();
  const listed = environments.filter(
    ({ environmentId }) => !excludedEnvironmentIds.has(environmentId),
  );
  const filtersEnvironments = listed.length < environments.length;
  if (projects.length === 0 && !filtersEnvironments) return null;
  return (
    <div className="flex min-w-0 flex-wrap gap-1 px-2 pt-1.5">
      {projects.length > 0 ? (
        <FilterChip
          label={projects.map((project) => project.displayName).join(", ")}
          onClear={onClearProjects}
        />
      ) : null}
      {filtersEnvironments ? (
        <FilterChip
          label={
            listed.length > 0 ? listed.map(({ label }) => label).join(", ") : gt`No environments`
          }
          onClear={onClearEnvironments}
        />
      ) : null}
    </div>
  );
}

function FilterChip({ label, onClear }: { readonly label: string; readonly onClear: () => void }) {
  const gt = useGT();
  return (
    <Button size="xs" variant="outline" className="max-w-full shrink" onClick={onClear}>
      <span dir="auto" className="min-w-0 truncate">
        {label}
      </span>
      <XIcon aria-hidden />
      <span className="sr-only">{gt`Clear filter`}</span>
    </Button>
  );
}
