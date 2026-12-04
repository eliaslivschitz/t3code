import type { ProjectDirectorySort } from "@t3tools/project-dashboard-dom";
import type { ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { ArrowDownUpIcon, SearchIcon, XIcon } from "lucide-react";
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
}: {
  labels: ProjectDashboardLabels;
  query: string | null;
  onQueryChange: (query: string | null) => void;
  sort: ProjectDirectorySort;
  onSortChange: (sort: ProjectDirectorySort) => void;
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
