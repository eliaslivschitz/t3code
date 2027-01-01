import type {
  StudioBrowserChoice,
  StudioBrowserCommand,
  StudioBrowserFeature,
  StudioBrowserFilter,
  StudioBrowserState,
} from "@t3tools/client-runtime/studio/protocol";
import { useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
  EllipsisIcon,
  SearchIcon,
  Trash2Icon,
  WorkflowIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";

const FEW = 6;

function belongs(choice: StudioBrowserChoice, filter: StudioBrowserFilter, scope: boolean) {
  switch (filter) {
    case "all":
      return true;
    case "templates":
      return choice.kind === "preset" || choice.kind === "new";
    case "saved":
      return choice.kind === "saved" || (choice.kind === "document" && !scope);
    case "drafts":
      return choice.kind === "draft";
    case "scope":
      return choice.kind === "document" && scope;
  }
}

export function StudioBrowserDialog(props: {
  readonly state: StudioBrowserState;
  readonly send: (command: StudioBrowserCommand) => void;
}) {
  const gt = useGT();
  const { state, send } = props;
  const [query, setQuery] = useState("");
  const [choosingFeature, setChoosingFeature] = useState(false);
  const [actionsKey, setActionsKey] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const [copyName, setCopyName] = useState("");
  const [wasSaving, setWasSaving] = useState(false);
  const isSaving = Boolean(state.saving);
  if (wasSaving !== isSaving) {
    setWasSaving(isSaving);
    if (wasSaving && !isSaving && !state.saveError) {
      setNaming(false);
      setCopyName("");
    }
  }

  const q = query.trim().toLowerCase();
  const match = (title: string, note: string, extra = "") =>
    !q || `${title} ${note} ${extra}`.toLowerCase().includes(q);

  const fit = state.choices.filter(
    (c) => belongs(c, state.filter, state.scope) && match(c.title, c.note),
  );
  const activeChoices = fit.filter((c) => c.active);
  const section = (
    title: string,
    kind: StudioBrowserChoice["kind"],
    more?: StudioBrowserFilter,
  ) => {
    const all = fit.filter((c) => c.kind === kind && !c.active);
    const whole = !more || q !== "" || state.filter !== "all" || all.length <= FEW + 1;
    const rows = whole ? all : all.slice(0, FEW);
    return { title, rows, more, left: all.length - rows.length };
  };
  const sections = [
    section(gt`Templates`, "preset"),
    section(
      state.scope ? gt`Applies to` : (state.documentsTitle ?? gt`Canvases`),
      "document",
      state.scope ? "scope" : "saved",
    ),
    section(gt`Drafts`, "draft", "drafts"),
    section(gt`Saved copies`, "saved", "saved"),
    section(gt`New canvas`, "new"),
  ];
  const shown = [...activeChoices, ...sections.flatMap((s) => s.rows)];
  const others = q ? state.others.filter((o) => match(o.title, o.note, o.group)) : [];

  const featureGroups = new Map<string, StudioBrowserFeature[]>();
  for (const f of state.features) {
    if (!match(f.title, f.note, f.group)) continue;
    const group = featureGroups.get(f.group) ?? [];
    group.push(f);
    featureGroups.set(f.group, group);
  }

  const selectFilter = (filter: StudioBrowserFilter) => {
    setConfirmDeleteKey(null);
    setNaming(false);
    setCopyName("");
    send({ op: "filter", filter });
  };

  const submitSave = () => {
    send({
      op: "save",
      name: copyName,
      ...(state.confirm ? { key: state.confirm.key, here: state.confirm.here } : {}),
    });
  };

  const renderConfirmOrActions = (choice: StudioBrowserChoice) =>
    state.confirm && state.confirm.key === choice.key ? (
      <div className="space-y-2.5 rounded-xl border border-warning/50 bg-warning/10 p-3.5">
        <p className="text-sm">{state.confirm.reason}</p>
        {naming ? (
          <div className="flex items-center gap-2">
            <Input
              value={copyName}
              onChange={(e) => setCopyName(e.target.value)}
              placeholder={gt`Copy name`}
              onKeyDown={(e) => {
                if (e.key === "Enter") submitSave();
              }}
            />
            <Button size="sm" disabled={state.saving} onClick={submitSave}>
              {gt`Save`}
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setNaming(true)}>
              {gt`Save copy`}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                send({
                  op: "commit",
                  key: choice.key,
                  here: state.confirm?.here,
                  confirm: true,
                })
              }
            >
              {gt`Replace`}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setNaming(false);
                setCopyName("");
                send({ op: "cancelConfirm" });
              }}
            >
              {gt`Cancel`}
            </Button>
          </div>
        )}
        {state.saveError ? <p className="text-xs text-destructive">{state.saveError}</p> : null}
      </div>
    ) : (
      <div className="flex flex-wrap gap-2">
        {choice.hasHere ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => send({ op: "commit", key: choice.key, here: true })}
          >
            {gt`Replace open canvas`}
          </Button>
        ) : null}
      </div>
    );

  const renderChoiceRow = (choice: StudioBrowserChoice) => {
    const selected = choice.active;
    const option = choice.pipeline;
    const change = (action: "default" | "enable" | "disable") =>
      send({ op: "pipeline", feature: state.featureId, key: choice.key, action });
    const isConfirming = state.confirm?.key === choice.key;
    return (
      <div
        key={choice.key}
        className={`rounded-lg border ${
          selected ? "border-primary/40 bg-accent/70" : "border-transparent hover:bg-accent/50"
        }`}
      >
        <div className="flex items-center gap-1 px-2 py-1.5">
          <button
            type="button"
            onClick={() => send({ op: "commit", key: choice.key })}
            className="min-w-0 flex-1 text-start"
          >
            <div
              className={`flex items-center gap-1.5 text-sm font-medium ${
                choice.active ? "text-primary" : ""
              }`}
            >
              {choice.active ? <CheckIcon className="size-3.5 shrink-0" /> : null}
              <span className="line-clamp-2">{choice.title}</span>
            </div>
            {choice.disabledReason ? (
              <p className="text-xs text-warning">{choice.disabledReason}</p>
            ) : null}
          </button>
          {option ? (
            <>
              <input
                type="checkbox"
                checked={option.available}
                aria-label={gt`Available in menu: ${{ name: choice.title }}`}
                onChange={() => change(option.available ? "disable" : "enable")}
                className="size-4 accent-primary"
              />
              <button
                type="button"
                aria-pressed={option.current}
                aria-label={gt`Set default: ${{ name: choice.title }}`}
                onClick={() => change("default")}
                className="size-8 cursor-pointer text-lg text-primary"
              >
                {option.current ? "★" : "☆"}
              </button>
            </>
          ) : null}
          {choice.removeLabel || choice.hasHere ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`More actions`}
              aria-expanded={actionsKey === choice.key}
              onClick={() => {
                setConfirmDeleteKey(null);
                setActionsKey(actionsKey === choice.key ? null : choice.key);
              }}
            >
              <EllipsisIcon className="size-4" />
            </Button>
          ) : null}
        </div>
        {actionsKey === choice.key && !isConfirming && choice.removeLabel ? (
          confirmDeleteKey === choice.key ? (
            <div className="flex shrink-0 items-center gap-1">
              <Button
                size="xs"
                variant="destructive"
                onClick={() => {
                  setConfirmDeleteKey(null);
                  send({ op: "remove", key: choice.key });
                }}
              >
                {gt`Delete`}
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setConfirmDeleteKey(null)}>
                {gt`Cancel`}
              </Button>
            </div>
          ) : (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={`${choice.removeLabel} · ${choice.title}`}
              onClick={() => setConfirmDeleteKey(choice.key)}
            >
              <Trash2Icon className="size-3.5 text-destructive" />
            </Button>
          )
        ) : null}
        {option?.issue ? (
          <p role="alert" className="text-xs text-destructive">
            {option.issue}
          </p>
        ) : null}
        {isConfirming || (actionsKey === choice.key && choice.hasHere) ? (
          <div className="px-2 pb-1">{renderConfirmOrActions(choice)}</div>
        ) : null}
      </div>
    );
  };

  return (
    <aside
      dir="rtl"
      aria-label={gt`Pipelines`}
      className="flex min-h-0 w-[44%] max-w-[340px] shrink-0 flex-col border-r border-border bg-background"
    >
      <div className="flex items-center justify-between px-3 py-1">
        <strong className="text-sm">{gt`Pipelines`}</strong>
        <Button size="xs" variant="ghost" onClick={() => send({ op: "close" })}>{gt`Close`}</Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="grid gap-2.5 border-b border-border p-3.5">
          {state.features.length > 1 ? (
            <button
              type="button"
              aria-expanded={choosingFeature}
              onClick={() => setChoosingFeature((open) => !open)}
              className="flex min-h-11 items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-start transition hover:bg-muted"
            >
              <WorkflowIcon className="size-4 shrink-0 text-primary" />
              <span className="min-w-0 flex-1">
                <span className="block text-2xs text-muted-foreground">{gt`Studio type`}</span>
                <span className="block truncate text-sm font-medium">{state.featureTitle}</span>
              </span>
              {choosingFeature ? (
                <ChevronUpIcon className="size-4 shrink-0 text-muted-foreground" />
              ) : (
                <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
              )}
            </button>
          ) : null}

          <div className="flex items-center gap-2">
            <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setConfirmDeleteKey(null);
                if (state.confirm) {
                  setNaming(false);
                  setCopyName("");
                  send({ op: "cancelConfirm" });
                }
                if (choosingFeature && e.target.value.trim()) setChoosingFeature(false);
                setActionsKey(null);
              }}
              placeholder={gt`Search canvases or templates`}
              aria-label={gt`Search canvases or templates`}
            />
          </div>

          {!choosingFeature && state.filters.length > 2 ? (
            <div className="flex flex-wrap gap-1.5">
              {state.filters.map((filter) => {
                const selected = state.filter === filter.id;
                return (
                  <Button
                    key={filter.id}
                    size="xs"
                    variant={selected ? "default" : "outline"}
                    onClick={() => selectFilter(filter.id)}
                  >
                    {filter.label}
                  </Button>
                );
              })}
            </div>
          ) : null}
        </div>

        {!choosingFeature && state.choices.some((c) => c.pipeline) ? (
          <div className="px-3 pt-2 text-xs text-muted-foreground">
            {state.featureId === "assistant"
              ? gt`☑ Calls · ★ Default`
              : state.featureId === "camera"
                ? gt`☑ Camera · ★ First`
                : gt`☑ Dictation · ★ Default`}
          </div>
        ) : null}
        <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
          {choosingFeature ? (
            <div className="space-y-3">
              {Array.from(featureGroups, ([groupTitle, items]) => (
                <div key={groupTitle} className="space-y-1">
                  <div className="px-2 text-2xs font-semibold text-muted-foreground">
                    {groupTitle}
                  </div>
                  {items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setChoosingFeature(false);
                        setConfirmDeleteKey(null);
                        setNaming(false);
                        setCopyName("");
                        setQuery("");
                        send({ op: "feature", featureId: item.id });
                      }}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-start transition hover:bg-accent ${
                        item.active ? "bg-accent/70" : ""
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium">{item.title}</div>
                      </div>
                      {item.active ? <CheckIcon className="size-4 text-primary" /> : null}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          ) : state.loading ? (
            <p className="p-4 text-center text-sm text-muted-foreground">{gt`Loading…`}</p>
          ) : (
            <div className="space-y-3">
              {activeChoices.map(renderChoiceRow)}

              {sections.map((sectionEntry) =>
                sectionEntry.rows.length > 0 ? (
                  <div key={sectionEntry.title} className="space-y-1">
                    <div className="px-2 text-2xs font-semibold text-muted-foreground">
                      {sectionEntry.title}
                    </div>
                    {sectionEntry.rows.map(renderChoiceRow)}
                    {sectionEntry.left > 0 && sectionEntry.more ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => selectFilter(sectionEntry.more!)}
                      >
                        {gt`Show ${{ count: sectionEntry.left }} more`}
                      </Button>
                    ) : null}
                  </div>
                ) : null,
              )}

              {others.length > 0 ? (
                <div className="space-y-1">
                  <div className="px-2 text-2xs font-semibold text-muted-foreground">
                    {gt`In other areas`}
                  </div>
                  {others.map((other) => (
                    <button
                      key={other.key}
                      type="button"
                      onClick={() => send({ op: "openPlace", key: other.key })}
                      className="w-full rounded-lg px-2 py-1.5 text-start hover:bg-accent/50"
                    >
                      <div className="truncate text-sm font-medium">{other.title}</div>
                    </button>
                  ))}
                </div>
              ) : null}

              {state.waits && !q ? (
                <p className="px-2 text-xs text-muted-foreground">{state.waits}</p>
              ) : null}

              {shown.length === 0 && others.length === 0 && !(state.waits && !q) ? (
                <div className="flex flex-col items-center gap-2 py-8 text-sm text-muted-foreground">
                  <span>{q ? gt`No matching canvas or template` : gt`Nothing here yet`}</span>
                  {q ? (
                    <Button size="xs" variant="outline" onClick={() => setQuery("")}>
                      {gt`Clear search`}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2.5">
        <div className="text-xs" aria-live="polite">
          {state.notice ? (
            <span
              className={
                state.notice.tone === "bad"
                  ? "text-destructive"
                  : state.notice.tone === "warn"
                    ? "text-warning"
                    : "text-foreground"
              }
            >
              {state.notice.text}
            </span>
          ) : state.held ? (
            <span className="text-warning">{state.held}</span>
          ) : state.unsaved ? (
            <span className="text-warning">{gt`Unsaved changes`}</span>
          ) : null}
        </div>
        {state.canSave && !state.confirm ? (
          naming ? (
            <div className="flex flex-col items-end gap-1">
              <div className="flex items-center gap-2">
                <Input
                  value={copyName}
                  onChange={(e) => setCopyName(e.target.value)}
                  placeholder={gt`Copy name`}
                  className="h-8 w-48"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") submitSave();
                  }}
                />
                <Button size="sm" disabled={state.saving} onClick={submitSave}>
                  {gt`Save`}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setNaming(false);
                    setCopyName("");
                  }}
                >
                  {gt`Cancel`}
                </Button>
              </div>
              {state.saveError ? (
                <span className="text-xs text-destructive">{state.saveError}</span>
              ) : null}
            </div>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setNaming(true);
                setCopyName("");
              }}
            >
              <CopyIcon className="size-3.5" />
              {gt`Save copy`}
            </Button>
          )
        ) : null}
      </div>
    </aside>
  );
}
