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
  SearchIcon,
  Trash2Icon,
  WorkflowIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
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

function withStableKeys<T>(items: readonly T[], labelOf: (item: T) => string) {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = labelOf(item);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return { key: count === 1 ? base : `${base}#${count}`, item };
  });
}

function NodePreview({ choice }: { readonly choice: StudioBrowserChoice }) {
  const gt = useGT();
  if (!choice.names?.length) {
    return (
      <div className="flex h-44 items-center justify-center rounded-xl border border-border bg-muted/40 p-4 text-sm text-muted-foreground">
        {gt`No preview available`}
      </div>
    );
  }
  const rows = withStableKeys(choice.names, (row) => row.join(" | "));
  return (
    <div className="flex min-h-44 flex-col justify-center gap-3 rounded-xl border border-border bg-muted/35 p-4">
      {rows.map(({ key: rowKey, item: row }, rowIndex) => {
        const nodes = withStableKeys(row, (name) => name);
        return (
          <div key={rowKey} className="flex flex-col items-center gap-2">
            {rowIndex > 0 ? <div className="h-3 w-px bg-border" /> : null}
            <div className="flex flex-wrap items-center justify-center gap-2" dir="ltr">
              {nodes.map(({ key: nodeKey, item: name }) => (
                <span
                  key={nodeKey}
                  dir="auto"
                  className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-card-foreground shadow-xs"
                >
                  {name}
                </span>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Shell dialog for switching Studio type, templates, saved copies, and drafts outside the iframe. */
export function StudioBrowserDialog(props: {
  readonly state: StudioBrowserState;
  readonly send: (command: StudioBrowserCommand) => void;
}) {
  const gt = useGT();
  const { state, send } = props;
  const [query, setQuery] = useState("");
  const [choosingFeature, setChoosingFeature] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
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

  const verbFor = (choice: StudioBrowserChoice) => {
    if (choice.active) return gt`Open now`;
    if (choice.kind === "saved") return gt`Open copy`;
    switch (choice.operation) {
      case "open":
        return gt`Open`;
      case "append":
        return gt`Add to canvas`;
      case "restore":
        return gt`Restore`;
      case "replace":
      case "create":
        return gt`Use template`;
    }
  };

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
  const currentPreview =
    shown.find((c) => c.key === (state.confirm?.key ?? selectedKey)) ?? shown[0] ?? null;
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
        <Button
          size="sm"
          disabled={Boolean(choice.disabledReason)}
          onClick={() => send({ op: "commit", key: choice.key })}
        >
          {verbFor(choice)}
        </Button>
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
    const selected = currentPreview?.key === choice.key;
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
            onClick={() => setSelectedKey(choice.key)}
            onDoubleClick={() => send({ op: "commit", key: choice.key })}
            className="min-w-0 flex-1 text-start"
          >
            <div
              className={`flex items-center gap-1.5 text-sm font-medium ${
                choice.active ? "text-primary" : ""
              }`}
            >
              <span className="truncate">{choice.title}</span>
              {choice.active ? <CheckIcon className="size-3.5 shrink-0" /> : null}
            </div>
            <div className="line-clamp-2 text-xs text-muted-foreground">
              {choice.disabledReason ?? choice.note}
            </div>
          </button>
          {choice.removeLabel ? (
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
        </div>
        {selected || isConfirming ? (
          <div className="space-y-2.5 border-t border-border/60 px-2.5 pb-2.5 pt-2 md:hidden">
            {choice.names?.length ? <NodePreview choice={choice} /> : null}
            {choice.size ? <p className="text-xs text-muted-foreground">{choice.size}</p> : null}
            {choice.effect ? (
              <p className="text-xs text-muted-foreground">{choice.effect}</p>
            ) : null}
            {choice.disabledReason ? (
              <p className="text-xs text-warning">{choice.disabledReason}</p>
            ) : null}
            {renderConfirmOrActions(choice)}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <Dialog
      open={state.open}
      onOpenChange={(open) => {
        if (!open) send({ op: "close" });
      }}
    >
      <DialogPopup
        dir="rtl"
        className="flex h-[min(740px,86dvh)] max-w-4xl flex-col overflow-hidden"
      >
        <DialogHeader>
          <DialogTitle>{gt`Choose canvas`}</DialogTitle>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 border-t border-border md:grid-cols-[340px_minmax(0,1fr)]">
          <div className="flex min-h-0 flex-col border-border md:border-e">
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
                            setSelectedKey(null);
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
                            <div className="truncate text-xs text-muted-foreground">
                              {item.status ?? item.note}
                            </div>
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
                          <div className="truncate text-xs text-muted-foreground">
                            {other.group} · {other.note}
                          </div>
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

          <div className="hidden min-h-0 flex-col gap-3 overflow-y-auto p-5 md:flex">
            {currentPreview && !choosingFeature ? (
              <>
                <NodePreview choice={currentPreview} />
                <div>
                  <h3 className="text-base font-semibold">{currentPreview.title}</h3>
                  <p className="mt-1 text-sm text-muted-foreground">{currentPreview.note}</p>
                  {currentPreview.size ? (
                    <p className="mt-1 text-xs text-muted-foreground">{currentPreview.size}</p>
                  ) : null}
                  {currentPreview.effect ? (
                    <p className="mt-1 text-xs text-muted-foreground">{currentPreview.effect}</p>
                  ) : null}
                  {currentPreview.disabledReason ? (
                    <p className="mt-1 text-xs text-warning">{currentPreview.disabledReason}</p>
                  ) : null}
                </div>

                {renderConfirmOrActions(currentPreview)}
              </>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                {gt`Choose a row to preview the canvas`}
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
      </DialogPopup>
    </Dialog>
  );
}
