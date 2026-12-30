import type {
  StudioBrowserChoice,
  StudioBrowserCommand,
  StudioBrowserFeature,
  StudioBrowserFilter,
  StudioBrowserState,
} from "@t3tools/client-runtime/studio/protocol";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import type { AppSymbolName } from "../../components/ui/AppSymbol";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";

const FEW = 6;

function symbolForStudioIcon(icon: string): AppSymbolName {
  switch (icon) {
    case "mic":
      return "mic";
    case "camera":
      return "camera";
    case "hook":
      return "link";
    case "bolt":
      return "bolt.circle";
    case "boards":
      return "square.grid.2x2";
    case "plus":
      return "plus";
    case "tidy":
      return "flowchart";
    case "sound":
      return "waveform";
    default:
      return "arrow.triangle.branch";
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

/** Native shell sheet for switching Studio type, templates, saved copies, and drafts outside the canvas. */
export function StudioBrowserSheet(props: {
  readonly state: StudioBrowserState;
  readonly send: (command: StudioBrowserCommand) => void;
}) {
  const gt = useGT();
  const { state, send } = props;
  const [query, setQuery] = useState("");
  const [choosingFeature, setChoosingFeature] = useState(false);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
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

  const renderChoice = (choice: StudioBrowserChoice) => {
    const expanded = previewKey === choice.key || state.confirm?.key === choice.key;
    const isConfirming = state.confirm?.key === choice.key;
    const isDeleting = confirmDeleteKey === choice.key;
    return (
      <View
        key={choice.key}
        className={`rounded-2xl border ${
          choice.active ? "border-primary/40 bg-primary/8" : "border-border/70 bg-grouped-card"
        }`}
      >
        <View className="flex-row items-center gap-2 px-3 py-2.5">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={choice.title}
            accessibilityState={{
              selected: Boolean(choice.active),
              disabled: Boolean(choice.disabledReason),
            }}
            onPress={() => send({ op: "commit", key: choice.key })}
            className="min-h-12 min-w-0 flex-1 justify-center gap-0.5 active:opacity-75"
          >
            <View className="flex-row items-center gap-1.5">
              <AppText
                numberOfLines={2}
                className={`shrink font-t3-semibold ${
                  choice.active
                    ? "text-primary-text"
                    : choice.disabledReason
                      ? "text-foreground-muted"
                      : "text-foreground"
                }`}
              >
                {choice.title}
              </AppText>
              {choice.active ? (
                <SymbolView name="checkmark" size={14} tintColorClassName="accent-primary-text" />
              ) : null}
            </View>
            <AppText textRole="caption" numberOfLines={2} className="text-foreground-muted">
              {choice.disabledReason ?? choice.note}
            </AppText>
            {choice.size ? (
              <AppText textRole="caption" className="text-foreground-muted/80">
                {choice.size}
              </AppText>
            ) : null}
          </Pressable>
          <View className="flex-row items-center gap-1">
            {choice.names?.length ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Preview`}
                accessibilityState={{ expanded }}
                onPress={() => setPreviewKey(expanded && !isConfirming ? null : choice.key)}
                className="size-10 items-center justify-center rounded-xl active:bg-foreground/10"
              >
                <SymbolView
                  name={expanded ? "chevron.up" : "chevron.down"}
                  size={15}
                  tintColorClassName="accent-foreground-muted"
                />
              </Pressable>
            ) : null}
            {choice.removeLabel ? (
              isDeleting ? (
                <View className="flex-row items-center gap-1">
                  <Button
                    tone="danger"
                    label={gt`Delete`}
                    onPress={() => {
                      setConfirmDeleteKey(null);
                      send({ op: "remove", key: choice.key });
                    }}
                  />
                  <Button
                    tone="text"
                    label={gt`Cancel`}
                    onPress={() => setConfirmDeleteKey(null)}
                  />
                </View>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${choice.removeLabel} · ${choice.title}`}
                  onPress={() => setConfirmDeleteKey(choice.key)}
                  className="size-10 items-center justify-center rounded-xl active:bg-destructive/10"
                >
                  <SymbolView name="trash" size={15} tintColorClassName="accent-destructive" />
                </Pressable>
              )
            ) : null}
          </View>
        </View>

        {expanded ? (
          <View className="gap-2.5 border-t border-border/60 px-3 pb-3 pt-2.5">
            {choice.names?.length ? (
              <View className="gap-1.5 rounded-xl bg-background/60 p-2.5">
                {withStableKeys(choice.names, (row) => row.join(" | ")).map(
                  ({ key: rowKey, item: row }) => (
                    <View
                      key={rowKey}
                      className="flex-row flex-wrap items-center justify-center gap-1.5"
                    >
                      {withStableKeys(row, (name) => name).map(({ key: nodeKey, item: name }) => (
                        <View
                          key={nodeKey}
                          className="rounded-lg border border-border bg-card px-2.5 py-1"
                        >
                          <AppText textRole="caption" className="text-foreground">
                            {name}
                          </AppText>
                        </View>
                      ))}
                    </View>
                  ),
                )}
              </View>
            ) : null}
            {choice.effect ? (
              <AppText textRole="caption" className="text-foreground-muted">
                {choice.effect}
              </AppText>
            ) : null}
            {isConfirming && state.confirm ? (
              <View className="gap-2 rounded-xl border border-amber-500/50 bg-amber-500/10 p-3">
                <AppText textRole="footnote" className="text-foreground">
                  {state.confirm.reason}
                </AppText>
                {naming ? (
                  <View className="flex-row items-center gap-2">
                    <TextInput
                      value={copyName}
                      onChangeText={setCopyName}
                      placeholder={gt`Copy name`}
                      className="min-h-10 min-w-0 flex-1 rounded-xl border border-border bg-card px-3 text-sm text-foreground"
                      onSubmitEditing={submitSave}
                    />
                    <Button label={gt`Save`} disabled={state.saving} onPress={submitSave} />
                  </View>
                ) : (
                  <View className="flex-row flex-wrap gap-2">
                    <Button
                      label={gt`Save copy`}
                      onPress={() => {
                        setNaming(true);
                      }}
                    />
                    <Button
                      tone="secondary"
                      label={gt`Replace`}
                      onPress={() =>
                        send({
                          op: "commit",
                          key: choice.key,
                          here: state.confirm?.here,
                          confirm: true,
                        })
                      }
                    />
                    <Button
                      tone="text"
                      label={gt`Cancel`}
                      onPress={() => {
                        setNaming(false);
                        send({ op: "cancelConfirm" });
                      }}
                    />
                  </View>
                )}
                {state.saveError ? (
                  <AppText textRole="caption" className="text-destructive">
                    {state.saveError}
                  </AppText>
                ) : null}
              </View>
            ) : (
              <View className="flex-row flex-wrap gap-2">
                <Button
                  label={verbFor(choice)}
                  disabled={Boolean(choice.disabledReason)}
                  onPress={() => send({ op: "commit", key: choice.key })}
                />
                {choice.hasHere ? (
                  <Button
                    tone="secondary"
                    label={gt`Replace open canvas`}
                    onPress={() => send({ op: "commit", key: choice.key, here: true })}
                  />
                ) : null}
              </View>
            )}
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <Sheet fullHeight title={gt`Choose canvas`} onClose={() => send({ op: "close" })}>
      <SheetScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 10,
          paddingBottom: 28,
          gap: 14,
        }}
      >
        {state.features.length > 1 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: choosingFeature }}
            onPress={() => setChoosingFeature((open) => !open)}
            className="min-h-12 flex-row items-center gap-2.5 rounded-2xl border border-border bg-grouped-card px-3.5 py-2.5 active:opacity-80"
          >
            <SymbolView
              name={symbolForStudioIcon(state.featureIcon)}
              size={18}
              tintColorClassName="accent-primary-text"
            />
            <View className="min-w-0 flex-1">
              <AppText textRole="caption" className="text-foreground-muted">
                {gt`Studio type`}
              </AppText>
              <AppText numberOfLines={1} className="font-t3-semibold text-foreground">
                {state.featureTitle}
              </AppText>
            </View>
            <SymbolView
              name={choosingFeature ? "chevron.up" : "chevron.down"}
              size={15}
              tintColorClassName="accent-foreground-muted"
            />
          </Pressable>
        ) : null}

        <TextInput
          accessibilityLabel={gt`Search canvases or templates`}
          placeholder={gt`Search canvases or templates`}
          value={query}
          onChangeText={(value) => {
            setQuery(value);
            setConfirmDeleteKey(null);
            if (state.confirm) {
              setNaming(false);
              setCopyName("");
              send({ op: "cancelConfirm" });
            }
            if (choosingFeature && value.trim()) setChoosingFeature(false);
          }}
          clearButtonMode="while-editing"
          className="min-h-12 rounded-2xl border border-border bg-grouped-card px-4 text-base text-foreground"
        />

        {!choosingFeature && state.filters.length > 2 ? (
          <View className="flex-row flex-wrap gap-2">
            {state.filters.map((filter) => {
              const selected = state.filter === filter.id;
              return (
                <Pressable
                  key={filter.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => selectFilter(filter.id)}
                  className={`min-h-9 items-center justify-center rounded-full border px-3.5 ${
                    selected ? "border-primary bg-primary/15" : "border-border bg-grouped-card"
                  }`}
                >
                  <AppText
                    textRole="footnote"
                    className={selected ? "font-t3-semibold text-primary-text" : "text-foreground"}
                  >
                    {filter.label}
                  </AppText>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {state.held ? (
          <View className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5">
            <AppText textRole="footnote" className="text-foreground">
              {state.held}
            </AppText>
          </View>
        ) : null}

        {state.notice ? (
          <View
            accessibilityLiveRegion="polite"
            className={`rounded-xl border px-3.5 py-2.5 ${
              state.notice.tone === "bad"
                ? "border-destructive/40 bg-destructive/10"
                : state.notice.tone === "warn"
                  ? "border-amber-500/40 bg-amber-500/10"
                  : "border-primary/30 bg-primary/10"
            }`}
          >
            <AppText
              textRole="footnote"
              className={state.notice.tone === "bad" ? "text-destructive" : "text-foreground"}
            >
              {state.notice.text}
            </AppText>
          </View>
        ) : null}

        {choosingFeature ? (
          Array.from(featureGroups, ([groupTitle, items]) => (
            <ListSection key={groupTitle} title={groupTitle}>
              {items.map((item) => (
                <ListActionRow
                  key={item.id}
                  icon={symbolForStudioIcon(item.icon)}
                  label={item.title}
                  description={item.status ?? item.note}
                  detail={item.active ? gt`Open` : undefined}
                  onPress={() => {
                    setChoosingFeature(false);
                    setPreviewKey(null);
                    setConfirmDeleteKey(null);
                    setNaming(false);
                    setCopyName("");
                    setQuery("");
                    send({ op: "feature", featureId: item.id });
                  }}
                />
              ))}
            </ListSection>
          ))
        ) : state.loading ? (
          <AppText className="py-6 text-center text-foreground-muted">{gt`Loading…`}</AppText>
        ) : (
          <View className="gap-4">
            {activeChoices.length > 0 ? (
              <View className="gap-2">{activeChoices.map(renderChoice)}</View>
            ) : null}

            {sections.map((sectionEntry) =>
              sectionEntry.rows.length > 0 ? (
                <View key={sectionEntry.title} className="gap-2">
                  <AppText
                    textRole="caption"
                    className="px-1 font-t3-semibold uppercase tracking-wide text-foreground-muted"
                  >
                    {sectionEntry.title}
                  </AppText>
                  <View className="gap-2">{sectionEntry.rows.map(renderChoice)}</View>
                  {sectionEntry.left > 0 && sectionEntry.more ? (
                    <Button
                      tone="text"
                      label={gt`Show ${{ count: sectionEntry.left }} more`}
                      onPress={() => selectFilter(sectionEntry.more!)}
                    />
                  ) : null}
                </View>
              ) : null,
            )}

            {others.length > 0 ? (
              <ListSection title={gt`In other areas`}>
                {others.map((other) => (
                  <ListActionRow
                    key={other.key}
                    icon={symbolForStudioIcon(other.icon)}
                    label={other.title}
                    description={`${other.group} · ${other.note}`}
                    onPress={() => send({ op: "openPlace", key: other.key })}
                  />
                ))}
              </ListSection>
            ) : null}

            {state.waits && !q ? (
              <AppText textRole="footnote" className="text-foreground-muted">
                {state.waits}
              </AppText>
            ) : null}

            {fit.length === 0 && others.length === 0 && !(state.waits && !q) ? (
              <View className="items-center gap-2 py-6">
                <AppText className="text-foreground-muted">
                  {q ? gt`No matching canvas or template` : gt`Nothing here yet`}
                </AppText>
                {q ? (
                  <Button tone="secondary" label={gt`Clear search`} onPress={() => setQuery("")} />
                ) : null}
              </View>
            ) : null}
          </View>
        )}

        {!choosingFeature && state.canSave && !state.confirm ? (
          <View className="gap-2 border-t border-border/70 pt-3">
            {state.unsaved ? (
              <AppText textRole="caption" className="text-amber-500">
                {gt`Unsaved changes`}
              </AppText>
            ) : null}
            {naming ? (
              <View className="gap-2">
                <View className="flex-row items-center gap-2">
                  <TextInput
                    value={copyName}
                    onChangeText={setCopyName}
                    placeholder={gt`Copy name`}
                    className="min-h-11 min-w-0 flex-1 rounded-xl border border-border bg-grouped-card px-3.5 text-base text-foreground"
                    onSubmitEditing={submitSave}
                  />
                  <Button label={gt`Save`} disabled={state.saving} onPress={submitSave} />
                  <Button
                    tone="text"
                    label={gt`Cancel`}
                    onPress={() => {
                      setNaming(false);
                      setCopyName("");
                    }}
                  />
                </View>
                {state.saveError ? (
                  <AppText textRole="caption" className="text-destructive">
                    {state.saveError}
                  </AppText>
                ) : null}
              </View>
            ) : (
              <Button
                tone="secondary"
                label={gt`Save copy`}
                onPress={() => {
                  setNaming(true);
                  setCopyName("");
                }}
              />
            )}
          </View>
        ) : null}
      </SheetScrollView>
    </Sheet>
  );
}
