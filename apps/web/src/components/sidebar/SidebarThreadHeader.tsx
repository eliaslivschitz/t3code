import { useGT } from "gt-react";
import { AudioLinesIcon, SearchIcon, SquarePenIcon, XIcon } from "lucide-react";
import {
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useStore } from "zustand";

import { useHoldToDictate } from "~/hooks/useHoldToDictate";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { SidebarInput, SidebarMenuButton } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { textDirection } from "~/textDirection";
import {
  activeSearchResultIndex,
  searchResultElementId,
  type SearchHighlight,
} from "./SidebarSearchResults";

export interface SidebarThreadHeaderProps {
  hasProjects: boolean;
  projectScope: ReactNode;
  onAssistant: () => void;
  onNewThread: (event: ReactMouseEvent) => void;
  onHoldAssistant: () => void;
  onHoldNewThread: () => void;
  onHoldSearch?: () => void;
  newThreadDisabled: boolean;
  newThreadShortcutLabel: string | null | undefined;
  newThreadInProjectShortcutLabel: string | null | undefined;
  showNewThreadInProjectHint: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onSearchFocus: () => void;
  onSearchKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  searchResultKeys: ReadonlyArray<string>;
  searchHighlight: SearchHighlight;
  onClearSearch: () => void;
}

export function SidebarThreadHeader({
  hasProjects,
  projectScope,
  onAssistant,
  onNewThread,
  onHoldAssistant,
  onHoldNewThread,
  onHoldSearch,
  newThreadDisabled,
  newThreadShortcutLabel,
  newThreadInProjectShortcutLabel,
  showNewThreadInProjectHint,
  searchInputRef,
  searchQuery,
  onSearchQueryChange,
  onSearchFocus,
  onSearchKeyDown,
  isSearching,
  searchResultKeys,
  searchHighlight,
  onClearSearch,
}: SidebarThreadHeaderProps) {
  const gt = useGT();
  const assistantHold = useHoldToDictate(onHoldAssistant);
  const newThreadHold = useHoldToDictate(onHoldNewThread);
  const searchHold = useHoldToDictate(() => onHoldSearch?.());
  const holdHint = gt`Hold to dictate`;
  const searchHoldHint = gt`Hold to find a thread with Assistant`;

  const newThreadLabel = newThreadShortcutLabel
    ? gt`New thread (${{ shortcut: newThreadShortcutLabel }})`
    : gt`New thread`;

  return (
    <div className="isolate flex items-center gap-1">
      <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
        {onHoldSearch ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-micro"
                variant="ghost-muted"
                className="shrink-0"
                aria-label={gt`Find thread with Assistant`}
                aria-description={searchHoldHint}
                onClick={() => searchInputRef.current?.focus()}
                {...searchHold}
              />
            }
            label={
              <span className="flex flex-col gap-0.5">
                <span>{gt`Search threads`}</span>
                <span className="text-muted-foreground">{searchHoldHint}</span>
              </span>
            }
          >
            <SearchIcon className="size-4 text-(--sidebar-icon-color)" />
          </SharedTooltipTrigger>
        ) : (
          <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
        )}
        <SidebarSearchInput
          inputRef={searchInputRef}
          query={searchQuery}
          onQueryChange={onSearchQueryChange}
          onFocus={onSearchFocus}
          onKeyDown={onSearchKeyDown}
          isSearching={isSearching}
          resultKeys={searchResultKeys}
          highlight={searchHighlight}
        />
        {isSearching ? (
          <Button
            type="button"
            size="icon-micro"
            variant="ghost-muted"
            className="shrink-0"
            aria-label={gt`Clear thread search`}
            onClick={() => {
              onClearSearch();
              searchInputRef.current?.focus();
            }}
          >
            <XIcon className="size-3" />
          </Button>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center">
        {hasProjects ? projectScope : null}
        <div className="flex flex-col items-center gap-1">
          <SidebarHeaderIconButton
            label={gt`T3 Assistant`}
            tooltip={
              <span className="flex flex-col gap-0.5">
                <span>{gt`T3 Assistant`}</span>
                <span className="text-muted-foreground">{holdHint}</span>
              </span>
            }
            aria-description={holdHint}
            onClick={onAssistant}
            {...assistantHold}
          >
            <AudioLinesIcon />
          </SidebarHeaderIconButton>
          <SidebarHeaderIconButton
            label={gt`New thread`}
            tooltip={
              <span className="flex flex-col gap-0.5">
                <span>{newThreadLabel}</span>
                <span className="text-muted-foreground">{holdHint}</span>
                {showNewThreadInProjectHint ? (
                  <span className="text-muted-foreground">
                    {newThreadInProjectShortcutLabel
                      ? gt`New thread in current project: Shift+click (${{ shortcut: newThreadInProjectShortcutLabel }})`
                      : gt`New thread in current project: Shift+click`}
                  </span>
                ) : null}
              </span>
            }
            aria-description={holdHint}
            disabled={newThreadDisabled}
            onClick={onNewThread}
            {...newThreadHold}
          >
            <SquarePenIcon />
          </SidebarHeaderIconButton>
        </div>
      </div>
    </div>
  );
}

/** The part of the header that follows the highlighted result. */
function SidebarSearchInput({
  inputRef,
  ...props
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (value: string) => void;
  onFocus: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  resultKeys: ReadonlyArray<string>;
  highlight: SearchHighlight;
}) {
  const gt = useGT();
  const activeIndex = useStore(props.highlight, ({ key }) =>
    activeSearchResultIndex(props.resultKeys, key, !props.isSearching),
  );
  const resultsVisible = props.resultKeys.length > 0;
  return (
    <SidebarInput
      ref={inputRef}
      nativeInput
      type="search"
      dir={textDirection(props.query) ?? "auto"}
      value={props.query}
      onChange={(event) => props.onQueryChange(event.currentTarget.value)}
      onFocus={props.onFocus}
      onKeyDown={props.onKeyDown}
      placeholder={gt({ context: "search field placeholder" })`Search`}
      aria-label={gt`Search threads`}
      role="combobox"
      aria-autocomplete="list"
      aria-expanded={resultsVisible}
      aria-controls={resultsVisible ? "sidebar-thread-search-results" : undefined}
      aria-activedescendant={
        resultsVisible && activeIndex >= 0 ? searchResultElementId(activeIndex) : undefined
      }
      className="min-w-0 flex-1"
    />
  );
}

export function SidebarHeaderIconButton({
  label,
  tooltip = label,
  className,
  children,
  ...rest
}: {
  label: string;
  tooltip?: ReactNode;
  className?: string | undefined;
  children?: ReactNode;
} & Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "children" | "className" | "tooltip" | "isActive" | "aria-label"
>) {
  return (
    <SharedTooltipTrigger
      render={
        <SidebarMenuButton
          size="icon"
          type="button"
          aria-label={label}
          {...rest}
          className={cn("relative size-7 shrink-0 not-pointer-fine:overflow-visible", className)}
        />
      }
      label={tooltip}
    >
      {children}
      <span
        aria-hidden
        className="absolute left-1/2 top-1/2 -z-10 size-[max(100%,3rem)] -translate-1/2 pointer-fine:hidden"
      />
    </SharedTooltipTrigger>
  );
}
