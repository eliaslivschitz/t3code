import type { ProjectDirectoryDensity, ProjectDirectorySort } from "@t3tools/project-dashboard-dom";
import type { ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { ArrowDownUpIcon, LayoutGridIcon, SearchIcon, XIcon } from "lucide-react";
import { useId, useRef } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";

function focusSearch(element: HTMLInputElement | null) {
  element?.focus();
}

export function ProjectDirectoryActions({
  labels,
  query,
  onQueryChange,
  sort,
  onSortChange,
  density,
  onDensityChange,
}: {
  labels: ProjectDashboardLabels;
  query: string | null;
  onQueryChange: (query: string | null) => void;
  sort: ProjectDirectorySort;
  onSortChange: (sort: ProjectDirectorySort) => void;
  density?: ProjectDirectoryDensity;
  onDensityChange?: (density: ProjectDirectoryDensity) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const inputId = useId();
  const open = query !== null;
  function closeSearch() {
    onQueryChange(null);
    trigger.current?.focus();
  }
  return (
    <div className="ml-auto flex min-w-0 items-center gap-1">
      {open && (
        <div className="min-w-0 max-w-48">
          <Input
            id={inputId}
            size="compact"
            type="search"
            ref={focusSearch}
            aria-label={labels.projectSearch}
            placeholder={labels.projectSearch}
            value={query}
            onChange={(event) => onQueryChange(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeSearch();
              }
            }}
          />
        </div>
      )}
      <Button
        ref={trigger}
        size="icon-sm"
        variant="ghost"
        aria-label={labels.projectSearch}
        title={labels.projectSearch}
        aria-expanded={open}
        aria-controls={open ? inputId : undefined}
        onClick={() => (open ? closeSearch() : onQueryChange(""))}
      >
        {open ? <XIcon /> : <SearchIcon />}
      </Button>
      {density && onDensityChange && (
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={labels.viewSize}
                title={labels.viewSize}
              />
            }
          >
            <LayoutGridIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuRadioGroup value={density} onValueChange={onDensityChange}>
              <MenuRadioItem value="icon" closeOnClick>
                {labels.densityIcons}
              </MenuRadioItem>
              <MenuRadioItem value="compact" closeOnClick>
                {labels.densityCompact}
              </MenuRadioItem>
              <MenuRadioItem value="full" closeOnClick>
                {labels.densityStandard}
              </MenuRadioItem>
              <MenuRadioItem value="expanded" closeOnClick>
                {labels.densityDetailed}
              </MenuRadioItem>
            </MenuRadioGroup>
          </MenuPopup>
        </Menu>
      )}
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={labels.sortBy}
              title={labels.sortBy}
            />
          }
        >
          <ArrowDownUpIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuRadioGroup value={sort} onValueChange={onSortChange}>
            <MenuRadioItem value="recent" closeOnClick>
              {labels.recentFirst}
            </MenuRadioItem>
            <MenuRadioItem value="name" closeOnClick>
              {labels.projectName}
            </MenuRadioItem>
            <MenuRadioItem value="newest" closeOnClick>
              {labels.newestFirst}
            </MenuRadioItem>
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
    </div>
  );
}
