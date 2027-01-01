import { isHiddenFromAllProjects } from "@t3tools/client-runtime/state/all-projects-visibility";
import { useGT } from "gt-react";

import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { useAllProjectsVisibility } from "../../state/allProjectsVisibility";
import { textDirection } from "~/textDirection";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";

/** Which projects' threads "All projects" lists in the sidebar. */
export function AllProjectsVisibilityList() {
  const gt = useGT();
  const groups = useSidebarProjectGroups().filter((group) => !group.archived);
  const { hiddenKeys, canEdit, setHidden } = useAllProjectsVisibility();
  const rows = groups.map((group) => {
    const listed = group.memberProjects.filter(
      (member) => !isHiddenFromAllProjects(hiddenKeys, member),
    ).length;
    return { group, checked: listed > 0, partly: listed < group.memberProjects.length };
  });
  const hiddenCount = rows.filter((row) => !row.checked).length;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="flex min-h-7 items-center justify-between gap-2 px-2 text-xs text-muted-foreground">
        <span>{gt`${{ shown: rows.length - hiddenCount }} of ${{ total: rows.length }} projects shown`}</span>
        {hiddenKeys.size > 0 ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={!canEdit}
            onClick={() =>
              setHidden(
                groups.flatMap((group) => group.memberProjects),
                false,
              )
            }
          >
            {gt`Show all`}
          </Button>
        ) : null}
      </div>
      {rows.map(({ group, checked, partly }) => (
        <label
          key={group.projectKey}
          className="flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-2 hover:bg-accent"
        >
          <Checkbox
            checked={checked}
            indeterminate={checked && partly}
            disabled={!canEdit}
            onCheckedChange={() => setHidden(group.memberProjects, checked && !partly)}
          />
          <ProjectFavicon project={group} className="size-4" />
          <span dir={textDirection(group.displayName)} className="min-w-0 flex-1 truncate text-sm">
            {group.displayName}
          </span>
        </label>
      ))}
      {canEdit ? null : (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          {gt`Update your server to choose these projects.`}
        </p>
      )}
    </div>
  );
}
