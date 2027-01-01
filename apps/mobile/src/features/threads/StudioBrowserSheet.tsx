import type {
  StudioBrowserChoice,
  StudioBrowserCommand,
  StudioBrowserFeature,
  StudioBrowserFilter,
  StudioBrowserState,
} from "@t3tools/client-runtime/studio/protocol";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, TextInput, View } from "react-native";
import { useIsFocused } from "@react-navigation/native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { ThreadStudioControls } from "@t3tools/client-runtime/studio/session";
import { AppBar } from "../../components/ui/AppBar";
import { FixedChrome } from "../layout/ScrollChrome";
import { PaneContext } from "../../components/ui/Pane";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/adaptive-workspace-context";
import { useAndroidFloatingTabs } from "../settings/appearance/AppearancePreferencesProvider";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";
import {
  AndroidWorkspaceNavigation,
  FloatingWorkspaceTabs,
} from "../layout/workspace/AndroidWorkspaceNavigation";
import { usePublishStudioSidebar, useStudioSidebar } from "../layout/workspace/studio-sidebar";

import type { AppSymbolName } from "../../components/ui/AppSymbol";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";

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

/** The workspace owns the width, hinge, gestures and bottom tabs. Never resize the WebView here. */
export function StudioSidebarSession({
  controls,
  showChat,
}: {
  readonly controls: ThreadStudioControls;
  readonly showChat: () => void;
}) {
  const focused = useIsFocused();
  const { layout, revealPrimarySidebar, setPrimarySidebarVisible } = useAdaptiveWorkspaceLayout();
  const { panes, sidebarToggleable } = useWorkspacePaneState();
  const split = layout.usesSplitView && sidebarToggleable;
  const visible = panes.primarySidebarVisible;
  const open = Boolean(controls.browser?.open);
  const previous = useRef<{ open: boolean; visible: boolean } | null>(null);
  usePublishStudioSidebar(focused ? controls : null, showChat);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the WebView picker and native workspace, including gestures, Back and changes of posture.
  useEffect(() => {
    const before = previous.current;
    if (!split || !focused) {
      previous.current = null;
      return;
    }
    previous.current = { visible, open };
    if (open === visible) return;
    // A command from Studio (including Back) changes the native pane. A native
    // gesture or the existing list on entry changes Studio. Never echo an update.
    if (before ? before.open !== open : open) {
      if (open) revealPrimarySidebar();
      else setPrimarySidebarVisible(false);
    } else if (!before || before.visible !== visible) {
      if (visible) controls.choose();
      else controls.sendBrowser?.({ op: "close" });
    }
  }, [split, focused, visible, open, controls, revealPrimarySidebar, setPrimarySidebarVisible]);

  if (!focused || split || !open || !controls.sendBrowser || !controls.browser) return null;
  return <CompactStudioList state={controls.browser} send={controls.sendBrowser} />;
}

function CompactStudioList({ state, send }: Pick<ListProps, "state" | "send">) {
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  const floating = useAndroidFloatingTabs();
  const tabs = useWorkspaceTabControls();
  const close = () => send({ op: "close" });
  const showTabs = Platform.OS === "android" && !!tabs;
  return (
    <Modal visible animationType="slide" onRequestClose={close}>
      <FixedChrome>
        <PaneContext value="sidebar">
          <SafeAreaView edges={["top", "bottom"]} className="flex-1 bg-screen">
            <StudioPipelineList
              state={state}
              send={send}
              compact
              bottomClearance={showTabs && floating ? 100 : 16}
            />
            {showTabs ? (
              floating ? (
                <FloatingWorkspaceTabs fillWidth onNewThread={startNewTask} />
              ) : (
                <AndroidWorkspaceNavigation onNewThread={startNewTask} />
              )
            ) : null}
          </SafeAreaView>
        </PaneContext>
      </FixedChrome>
    </Modal>
  );
}

export function WorkspaceStudioList({ bottomClearance }: { readonly bottomClearance?: number }) {
  const gt = useGT();
  const controls = useStudioSidebar()?.controls;
  const { floatingSidebarOpen } = useWorkspacePaneState();
  if (!controls) return null;
  if (!controls.browser?.open || !controls.sendBrowser)
    return (
      <View className="flex-1 items-center justify-center bg-screen">
        <Button label={gt`Show pipelines`} onPress={controls.choose} />
      </View>
    );
  return (
    <StudioPipelineList
      state={controls.browser}
      send={controls.sendBrowser}
      compact={floatingSidebarOpen}
      bottomClearance={bottomClearance ?? 24}
    />
  );
}

interface ListProps {
  readonly state: StudioBrowserState;
  readonly send: (command: StudioBrowserCommand) => void;
  readonly compact?: boolean;
  readonly bottomClearance: number;
}

function StudioPipelineList(props: ListProps) {
  const gt = useGT();
  const { state, send } = props;
  const [query, setQuery] = useState("");
  const opening = useRef<string | null>(null);
  const selected = state.choices.find((choice) => choice.active)?.key;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Close the overlay only after the WebView confirms the selection.
  useEffect(() => {
    if (!opening.current) return;
    if (selected === opening.current && !state.confirm) {
      opening.current = null;
      send({ op: "close" });
    } else if (state.notice || state.saveError) opening.current = null;
  }, [selected, send, state.confirm, state.notice, state.saveError]);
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
    const isConfirming = state.confirm?.key === choice.key;
    const isDeleting = confirmDeleteKey === choice.key;
    const expanded = actionsKey === choice.key;
    const toggleActions =
      choice.removeLabel || choice.hasHere
        ? () => {
            setConfirmDeleteKey(null);
            setActionsKey(expanded ? null : choice.key);
          }
        : undefined;
    const option = choice.pipeline;
    const change = (action: "default" | "enable" | "disable") =>
      send({ op: "pipeline", feature: state.featureId, key: choice.key, action });
    return (
      <View key={choice.key} className={choice.active ? "rounded-lg bg-primary/10" : ""}>
        <View className="min-h-11 flex-row items-center">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={choice.title}
            accessibilityState={{
              selected: Boolean(choice.active),
              disabled: Boolean(choice.disabledReason),
            }}
            onLongPress={toggleActions}
            accessibilityActions={
              toggleActions ? [{ name: "longpress", label: gt`More actions` }] : []
            }
            onAccessibilityAction={({ nativeEvent }) => {
              if (nativeEvent.actionName === "longpress") toggleActions?.();
            }}
            onPress={() => {
              setActionsKey(null);
              if (props.compact && !choice.disabledReason) {
                if (choice.active) return send({ op: "close" });
                opening.current = choice.key;
              }
              send({ op: "commit", key: choice.key });
            }}
            className="min-h-12 min-w-0 flex-1 justify-center gap-0.5 active:opacity-75"
          >
            <View className="flex-row items-center gap-1">
              <AppText
                numberOfLines={2}
                textRole="footnote"
                className={
                  choice.active
                    ? "flex-1 text-right font-t3-semibold text-primary-text"
                    : "flex-1 text-right text-foreground"
                }
              >
                {choice.title}
              </AppText>
            </View>
            {choice.disabledReason ? (
              <AppText textRole="caption" className="text-right text-destructive">
                {choice.disabledReason}
              </AppText>
            ) : null}
          </Pressable>
          {option ? (
            <>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: option.available }}
                accessibilityLabel={gt`Available in menu: ${{ name: choice.title }}`}
                onPress={() => change(option.available ? "disable" : "enable")}
                className="size-10 items-center justify-center"
              >
                <View
                  className={
                    option.available
                      ? "size-5 items-center justify-center rounded border border-primary bg-primary/10"
                      : "size-5 rounded border border-foreground-muted"
                  }
                >
                  {option.available ? (
                    <SymbolView
                      name="checkmark"
                      size={15}
                      tintColorClassName="accent-primary-text"
                    />
                  ) : null}
                </View>
              </Pressable>
              <Pressable
                accessibilityRole="radio"
                accessibilityState={{ checked: option.current }}
                accessibilityLabel={gt`Set default: ${{ name: choice.title }}`}
                onPress={() => change("default")}
                className="size-10 items-center justify-center"
              >
                <SymbolView
                  name={option.current ? "star.fill" : "star"}
                  size={17}
                  tintColorClassName={
                    option.current ? "accent-primary-text" : "accent-foreground-muted"
                  }
                />
              </Pressable>
            </>
          ) : null}
        </View>
        {expanded && !isConfirming && choice.removeLabel ? (
          isDeleting ? (
            <View className="flex-row flex-wrap items-center gap-1">
              <Button
                tone="danger"
                label={gt`Delete`}
                onPress={() => {
                  setConfirmDeleteKey(null);
                  send({ op: "remove", key: choice.key });
                }}
              />
              <Button tone="text" label={gt`Cancel`} onPress={() => setConfirmDeleteKey(null)} />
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

        {option?.issue ? (
          <AppText
            accessibilityRole="alert"
            textRole="caption"
            className="text-right text-destructive"
          >
            {option.issue}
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
                    opening.current = null;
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
        ) : null}
        {expanded && !isConfirming && choice.hasHere ? (
          <Button
            tone="secondary"
            label={gt`Replace open canvas`}
            onPress={() => send({ op: "commit", key: choice.key, here: true })}
          />
        ) : null}
      </View>
    );
  };

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={gt`Pipelines`}
        {...(props.compact ? { sheet: true, onClose: () => send({ op: "close" }) } : {})}
        search={{
          value: query,
          placeholder: gt`Search`,
          accessibilityLabel: gt`Search canvases or templates`,
          onChangeText: (value) => {
            setQuery(value);
            setConfirmDeleteKey(null);
            setActionsKey(null);
            if (state.confirm) {
              setNaming(false);
              opening.current = null;
              send({ op: "cancelConfirm" });
            }
          },
        }}
      />
      <ScrollView
        style={{ direction: "rtl" }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 12,
          paddingBottom: props.bottomClearance,
          gap: 6,
        }}
      >
        {state.features.length > 1 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: choosingFeature }}
            onPress={() => {
              setChoosingFeature((open) => !open);
              setQuery("");
              opening.current = null;
            }}
            className="min-h-11 flex-row items-center gap-1 rounded-lg bg-grouped-card px-2 active:opacity-80"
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

        {!choosingFeature && state.choices.some((choice) => choice.pipeline) ? (
          <AppText textRole="caption" className="text-right text-foreground-muted">
            {state.featureId === "assistant"
              ? gt`☑ Calls · ★ Default`
              : state.featureId === "camera"
                ? gt`☑ Camera · ★ First`
                : gt`☑ Dictation · ★ Default`}
          </AppText>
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
                  detail={item.active ? gt`Open` : undefined}
                  onPress={() => {
                    setChoosingFeature(false);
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
          <View className="gap-2">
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
      </ScrollView>
    </View>
  );
}
