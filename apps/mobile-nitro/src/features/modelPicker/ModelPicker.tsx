import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { rankModelPickerSearch } from "@t3tools/client-runtime/model-search";
import { isReasoningSelect } from "@t3tools/client-runtime/model-traits";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import { magicRotationNote } from "@t3tools/client-runtime/state/magic-composer";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { resolveUnstartedThreadModelSelection } from "@t3tools/client-runtime/state/unstarted-thread-model";
import {
  DEFAULT_SERVER_SETTINGS,
  managedRuntimeModeDenial,
  type EnvironmentId,
  type MagicComposerModelRecommendation,
  type ModelSelection,
  type ProjectId,
  type ProviderOptionDescriptor,
  type RuntimeMode,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import {
  getProviderOptionCurrentLabel,
  getProviderOptionCurrentValue,
} from "@t3tools/shared/model";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import {
  modelFavoriteChanges,
  resolveModelFavoriteSlug,
  resolveModelPreferences,
} from "@t3tools/shared/serverSettings";
import {
  collectLimitAccounts,
  collectLimitPools,
  pickerModelSpecificLimitWindow,
  pickerProviderLimitWindows,
  usageLimitDisplayPercent,
  type LimitPool,
  type LimitPoolWindow,
  type PickerProviderLimitWindows,
} from "@t3tools/shared/usageLimits";
import { cursorUsageWindowDetails } from "@t3tools/shared/usageLimitsCopy";
import { T3UIKit } from "app-t3uikit";
import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import {
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ListDataSource,
  List,
  type ListRenderers,
  renderRoot,
  Text,
  useRootContext,
  View,
  ViewController,
} from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { useViewControllerSize } from "../../navigation/createSheetStackNavigator.tsx";
import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  readMagicComposerPickerStatus,
  subscribeMagicComposerPickerStatus,
  type MagicComposerPickerStatus,
} from "../../state/magicComposer.ts";
import {
  defaultNewThreadModel,
  defaultNewThreadRuntimeMode,
  newChatDraftAtom,
} from "../../state/newChat.ts";
import { serverEnvironment } from "../../state/server.ts";
import {
  type ComposerSettings,
  composerSettingsAtom,
  environmentProjects,
  environmentThreadShells,
  selectThreadModel,
  setComposerRuntimeMode,
} from "../../state/threads.ts";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { SwitchGlyph } from "../settings/controls.tsx";
import { paceTickFraction, resetLabels } from "../usage/limitLabels.ts";
import { useProviderColors } from "../usage/usageColors.ts";
import { usageProviderKind } from "../usage/usageProviders.ts";
import {
  buildModelOptions,
  findModelOption,
  groupByProvider,
  type ModelOption,
  optionDescriptors,
  withOption,
} from "./modelOptions.ts";
import { ProviderIcon } from "./ProviderIcon.tsx";

type ThreadRef = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
export type DraftModelPickerTarget = {
  readonly kind: "draft";
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly selection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly onSelectModel: (selection: ModelSelection) => void;
  readonly onUpdateRuntimeMode: (runtimeMode: RuntimeMode) => void;
};
type PickerTarget = ThreadRef | DraftModelPickerTarget;
type Rail = "favorites" | string;

function isDraftTarget(target: PickerTarget | null): target is DraftModelPickerTarget {
  return target !== null && "kind" in target && target.kind === "draft";
}

type MagicComposerPickerStatusView = MagicComposerPickerStatus & {
  readonly alternatives?: ReadonlyArray<MagicComposerModelRecommendation>;
  readonly modelRanking?: ReadonlyArray<MagicComposerModelRecommendation>;
};

function pickerRecommendations(
  status: MagicComposerPickerStatusView | undefined,
): ReadonlyArray<MagicComposerModelRecommendation> {
  if (status === undefined) return [];
  if (status.alternatives !== undefined && status.alternatives.length > 0) return status.alternatives;
  return status.modelRanking ?? [];
}

function recommendationKey(recommendation: MagicComposerModelRecommendation): string {
  return `${recommendation.modelSelection.instanceId}:${recommendation.modelSelection.model}`;
}

// apps/mobile's RUNTIME_MODE_CHOICES labels.
export const RUNTIME_MODE_CHOICES: ReadonlyArray<{
  readonly mode: RuntimeMode;
  readonly label: string;
}> = [
  { mode: "approval-required", label: msg("Supervised") },
  { mode: "auto-accept-edits", label: msg("Auto-accept edits") },
  { mode: "auto", label: msg("Auto") },
  { mode: "full-access", label: msg("Full access") },
];

// The picker is one native sheet, reused: these say which thread or draft it edits and what it shows.
const targetAtom = Atom.make<PickerTarget | null>(null).pipe(Atom.keepAlive);
const queryAtom = Atom.make("").pipe(Atom.keepAlive);
/** The providers whose older models "Show more" has revealed, until the sheet opens again. */
const expandedLegacyAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(Atom.keepAlive);
const railAtom = Atom.make<Rail | null>(null).pipe(Atom.keepAlive);
const openedAtAtom = Atom.make(0).pipe(Atom.keepAlive);

/** The thread's model and permissions as the next message uses them: the composer's picks first. */
export function useThreadPicks(ref: ThreadRef | null) {
  const shell = useAtomValue(ref ? environmentThreadShells.threadShellAtom(ref) : NO_SHELL);
  const settings = useAtomValue(ref ? composerSettingsAtom(ref) : NO_SETTINGS);
  const config = useAtomValue(serverEnvironment.configValueAtom(ref?.environmentId ?? null));
  // A new-thread draft has no shell yet: its project and defaults stand in.
  const draft = useAtomValue(newChatDraftAtom);
  const draftProjectId =
    shell === null && draft !== null && draft.threadId === ref?.threadId ? draft.projectId : null;
  const projectId = shell?.projectId ?? draftProjectId;
  const project = useAtomValue(
    ref && projectId
      ? environmentProjects.projectAtom({ environmentId: ref.environmentId, projectId })
      : NO_PROJECT,
  );
  const selection: ModelSelection | null =
    settings.modelSelection ??
    (shell
      ? resolveUnstartedThreadModelSelection(shell, config?.providers ?? [], () =>
          defaultNewThreadModel(config, project),
        )
      : null) ??
    (draftProjectId ? defaultNewThreadModel(config, project) : null);
  const options = buildModelOptions(config, selection, projectId);
  const current = findModelOption(config, options, selection);
  return {
    config,
    projectId,
    options,
    selection,
    current,
    runtimeMode:
      settings.runtimeMode ??
      shell?.runtimeMode ??
      (draftProjectId ? defaultNewThreadRuntimeMode(config, project) : "full-access"),
  };
}
const NO_SHELL = Atom.make(null);
const NO_PROJECT = Atom.make(null);
const NO_SETTINGS = Atom.make<ComposerSettings>({});

/** What the composer chip shows: the model's short name and its reasoning effort. */
export function useModelSummary(ref: ThreadRef) {
  const m = useMessages();
  const { current, selection } = useThreadPicks(ref);
  const effort = optionDescriptors(current, selection).find(isReasoningSelect);
  return {
    driver: current?.driver ?? null,
    label: current?.shortName ?? selection?.model ?? m(msg("Model")),
    effortLabel: getProviderOptionCurrentLabel(effort, selection),
  };
}

type RailRowMap = {
  rail: {
    readonly id: Rail;
    readonly driver: string | null;
    readonly selected: boolean;
  };
};

type PickerLimitBarData = {
  readonly label: string | null;
  readonly fill: number;
  readonly color: string;
  readonly tick: number | null;
  readonly quotaText: string;
  readonly resetCompact: string | null;
};

const LIMIT_SPENT_COLOR = "#ef4444";
const LIMIT_LOW_COLOR = "#f59e0b";
const FILL = { position: "absolute", top: 0, bottom: 0, left: 0, right: 0 } as const;

function limitBarEqual(
  left: PickerLimitBarData | null,
  right: PickerLimitBarData | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.label === right.label &&
    left.fill === right.fill &&
    left.color === right.color &&
    left.tick === right.tick &&
    left.quotaText === right.quotaText &&
    left.resetCompact === right.resetCompact
  );
}

type MainRowMap = {
  header: {
    readonly title: string;
    readonly driver: string | null;
    readonly icon: string | null;
    readonly limitBar: PickerLimitBarData | null;
  };
  limitStrip: {
    readonly driver: string;
    readonly bar: PickerLimitBarData;
  };
  model: {
    readonly option: ModelOption;
    readonly selected: boolean;
    readonly favorite: boolean;
    readonly showProvider: boolean;
    readonly recommended: boolean;
    readonly note: string | null;
    readonly limitBar: PickerLimitBarData | null;
  };
  legacyToggle: {
    readonly providerKey: string;
    readonly expanded: boolean;
  };
  empty: {
    readonly message: string;
  };
  options: {
    readonly signature: string;
  };
};

type PickerActions = {
  readonly selectRail: (id: Rail) => void;
  readonly selectModel: (key: string) => void;
  readonly toggleLegacy: (providerKey: string) => void;
  readonly toggleFavorite: (option: ModelOption) => void;
  readonly setOption: (id: string, value: string | boolean) => void;
  readonly setRuntimeMode: (mode: RuntimeMode) => void;
};

type OptionsState = {
  readonly descriptors: ReadonlyArray<ProviderOptionDescriptor>;
  readonly selection: ModelSelection | null;
  readonly runtimeMode: RuntimeMode;
  readonly runtimeModes: ReadonlyArray<{ readonly mode: RuntimeMode; readonly label: string }>;
  readonly currentModelLabel: string | null;
  readonly showModelSubtitle: boolean;
};

const ActionsContext = createContext<React.RefObject<PickerActions> | null>(null);
const OptionsContext = createContext<OptionsState | null>(null);
/** How far the model list fades out above the pinned options. */
const OPTIONS_FADE = 20;
/** How far the lists fade under the grabber or search field. */
const SEARCH_FADE = 12;
/** Below this much room (a phone in landscape) the options scroll at the end of the models. */
const PINNED_OPTIONS_MIN_HEIGHT = 400;

function RailItemView(props: RailRowMap["rail"]) {
  const theme = useTheme();
  const actions = useContext(ActionsContext);
  return (
    <View layout={{ alignItems: "center", paddingBottom: 6 }}>
      <Pressable
        onPress={() => actions?.current.selectRail(props.id)}
        layout={{ width: 44, height: 44, justifyContent: "center", alignItems: "center" }}
        style={{
          background: props.selected ? theme.groupedCard : theme.screenClear,
          cornerRadius: 12,
          cornerCurve: "continuous",
        }}
      >
        {props.driver === null ? (
          <Icon
            name="star.fill"
            size={20}
            color={props.selected ? theme.foreground : theme.secondary}
          />
        ) : (
          <ProviderIcon driver={props.driver} size={24} opacity={props.selected ? 1 : 0.72} />
        )}
      </Pressable>
    </View>
  );
}

const railRenderers: ListRenderers<RailRowMap> = {
  rail: ({ item }) => <RailItemView {...item.data} />,
};

function LimitBarView(props: {
  readonly bar: PickerLimitBarData;
  readonly compact?: boolean;
}) {
  const theme = useTheme();
  const compact = props.compact === true;
  const { bar } = props;
  return (
    <View
      layout={{
        flex: 1,
        height: compact ? 24 : 28,
        justifyContent: "center",
        overflow: "hidden",
      }}
      style={{
        background: theme.subtle,
        cornerRadius: compact ? 6 : 8,
        cornerCurve: "continuous",
      }}
    >
      {bar.fill > 0 ? (
        <View layout={{ ...FILL, flexDirection: "row" }} isUserInteractionEnabled={false}>
          <View layout={{ flex: bar.fill }} style={{ background: bar.color, opacity: 0.32 }} />
          {bar.fill < 100 ? <View layout={{ flex: 100 - bar.fill }} /> : null}
        </View>
      ) : null}
      {bar.tick !== null ? (
        <View layout={{ ...FILL, flexDirection: "row" }} isUserInteractionEnabled={false}>
          {bar.tick > 0 ? <View layout={{ flex: bar.tick }} /> : null}
          <View
            layout={{ width: 1 }}
            style={{ background: themeColorWithAlpha(theme.foreground, 0.25) }}
          />
          {bar.tick < 1 ? <View layout={{ flex: 1 - bar.tick }} /> : null}
        </View>
      ) : null}
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingLeft: compact ? 8 : 10,
          paddingRight: compact ? 8 : 10,
        }}
      >
        {bar.label ? (
          <Text
            fontSize={compact ? 11 : 12}
            fontWeight={compact ? "medium" : "semibold"}
            color={compact ? theme.secondary : theme.foreground}
            numberOfLines={1}
            iosRenderer="label"
            ellipsizeMode="tail"
            layout={{ flex: 1 }}
          >
            {bar.label}
          </Text>
        ) : (
          <View layout={{ flex: 1 }} />
        )}
        <Text
          fontSize={compact ? 11 : 12}
          fontWeight="semibold"
          color={theme.foreground}
          numberOfLines={1}
          iosRenderer="label"
        >
          {bar.quotaText}
        </Text>
        {bar.resetCompact ? (
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
            <Icon name="arrow.clockwise" size={compact ? 9 : 10} color={theme.secondary} />
            <Text
              fontSize={10}
              color={theme.secondary}
              numberOfLines={1}
              iosRenderer="label"
            >
              {bar.resetCompact}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

function SectionHeaderView(props: MainRowMap["header"]) {
  const theme = useTheme();
  if (props.driver !== null && props.limitBar !== null) {
    return (
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingLeft: 12,
          paddingRight: 12,
          paddingTop: 4,
          paddingBottom: 6,
        }}
      >
        <ProviderIcon driver={props.driver} size={16} />
        <LimitBarView bar={props.limitBar} />
      </View>
    );
  }
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingLeft: 14,
        paddingRight: 14,
        paddingTop: 6,
        paddingBottom: 6,
      }}
    >
      {props.icon !== null ? <Icon name={props.icon} size={13} color={theme.secondary} /> : null}
      {props.driver !== null ? <ProviderIcon driver={props.driver} size={15} /> : null}
      <Text
        fontSize={13}
        fontWeight="semibold"
        color={theme.secondary}
        numberOfLines={1}
        iosRenderer="label"
      >
        {props.title}
      </Text>
    </View>
  );
}

function LimitStripRowView(props: MainRowMap["limitStrip"]) {
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingLeft: 12,
        paddingRight: 12,
        paddingBottom: 6,
      }}
    >
      <ProviderIcon driver={props.driver} size={16} />
      <LimitBarView bar={props.bar} />
    </View>
  );
}

function ModelRowView(props: MainRowMap["model"]) {
  const theme = useTheme();
  const m = useMessages();
  const actions = useContext(ActionsContext);
  return (
    <View layout={{ paddingLeft: 8, paddingRight: 8, paddingBottom: 2 }}>
      <View
        style={{
          background: props.selected ? theme.groupedCard : theme.screenClear,
          cornerRadius: 12,
          cornerCurve: "continuous",
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", paddingRight: 4 }}>
          <Pressable
            onPress={() => actions?.current.selectModel(props.option.key)}
            layout={{
              flex: 1,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingLeft: 12,
              paddingRight: 8,
              minHeight: 48,
            }}
          >
            {props.showProvider ? <ProviderIcon driver={props.option.driver} size={20} /> : null}
            <View layout={{ flexShrink: 1, gap: 2 }}>
              <Text
                fontSize={16}
                fontWeight={props.selected ? "semibold" : "medium"}
                color={theme.foreground}
                numberOfLines={1}
                iosRenderer="label"
                ellipsizeMode="tail"
              >
                {props.option.label}
              </Text>
              {props.note ? (
                <Text
                  fontSize={12}
                  color={theme.secondary}
                  numberOfLines={1}
                  iosRenderer="label"
                  ellipsizeMode="tail"
                >
                  {props.note}
                </Text>
              ) : null}
            </View>
            {props.recommended ? (
              <View
                layout={{ paddingLeft: 6, paddingRight: 6, paddingTop: 2, paddingBottom: 2 }}
                style={{
                  background: themeColorWithAlpha(
                    theme.foreground,
                    theme.appearance === "dark" ? 0.09 : 0.07,
                  ),
                  cornerRadius: 6,
                }}
              >
                <Text fontSize={11} fontWeight="semibold" color={theme.muted}>
                  {m(msg({ context: "badge on a Magic Composer recommended model" })`Magic`)}
                </Text>
              </View>
            ) : null}
            {props.option.isDefault ? (
              <View
                layout={{ paddingLeft: 6, paddingRight: 6, paddingTop: 2, paddingBottom: 2 }}
                style={{
                  background: themeColorWithAlpha(
                    theme.foreground,
                    theme.appearance === "dark" ? 0.09 : 0.07,
                  ),
                  cornerRadius: 6,
                }}
              >
                <Text fontSize={11} fontWeight="semibold" color={theme.muted}>
                  {m(msg({ context: "badge on the default model" })`Default`)}
                </Text>
              </View>
            ) : null}
            {props.option.isLegacy ? (
              <View
                layout={{ paddingLeft: 6, paddingRight: 6, paddingTop: 2, paddingBottom: 2 }}
                style={{
                  background: themeColorWithAlpha(
                    theme.foreground,
                    theme.appearance === "dark" ? 0.08 : 0.05,
                  ),
                  cornerRadius: 6,
                }}
              >
                <Text fontSize={11} fontWeight="medium" color={theme.muted}>
                  {m(msg({ context: "badge on an older model" })`Legacy`)}
                </Text>
              </View>
            ) : null}
            <View layout={{ flexGrow: 1 }} />
            {props.selected ? <Icon name="checkmark" size={17} color={theme.icon} /> : null}
          </Pressable>
          <Pressable
            onPress={() => actions?.current.toggleFavorite(props.option)}
            layout={{ width: 44, height: 44, justifyContent: "center", alignItems: "center" }}
          >
            <Icon
              name={props.favorite ? "star.fill" : "star"}
              size={18}
              color={props.favorite ? theme.icon : theme.iconSubtle}
            />
          </Pressable>
        </View>
        {props.limitBar ? (
          <Pressable
            onPress={() => actions?.current.selectModel(props.option.key)}
            layout={{ paddingLeft: 12, paddingRight: 12, paddingBottom: 8 }}
          >
            <LimitBarView compact bar={props.limitBar} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

/** The web picker's "Show more" row: plain muted text in line with the model names. */
function LegacyToggleView(props: MainRowMap["legacyToggle"]) {
  const theme = useTheme();
  const m = useMessages();
  const actions = useContext(ActionsContext);
  return (
    <View layout={{ paddingLeft: 8, paddingRight: 8, paddingBottom: 2 }}>
      <Pressable
        onPress={() => actions?.current.toggleLegacy(props.providerKey)}
        layout={{ justifyContent: "center", paddingLeft: 12, paddingRight: 12, minHeight: 44 }}
        style={{ cornerRadius: 12, cornerCurve: "continuous" }}
      >
        <Text fontSize={15} color={theme.secondary} numberOfLines={1} iosRenderer="label">
          {props.expanded
            ? m(msg({ context: "collapses the list of older models" })`Show less`)
            : m(msg({ context: "expands the list of older models" })`Show more`)}
        </Text>
      </Pressable>
    </View>
  );
}

function OptionMenuRow(props: {
  readonly label: string;
  readonly value: string;
  readonly items: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly on: boolean;
  }>;
  readonly onSelect: (id: string) => void;
}) {
  const theme = useTheme();
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: 48,
        paddingLeft: 16,
        paddingRight: 14,
        paddingTop: 10,
        paddingBottom: 10,
      }}
    >
      <Text fontSize={16} color={theme.foreground} numberOfLines={1} iosRenderer="label">
        {props.label}
      </Text>
      <View layout={{ flexGrow: 1 }} />
      <Text
        fontSize={15}
        color={theme.secondary}
        numberOfLines={1}
        iosRenderer="label"
        ellipsizeMode="tail"
        layout={{ flexShrink: 1 }}
      >
        {props.value}
      </Text>
      <Icon name="chevron.up.chevron.down" size={12} color={theme.tertiary} />
      <MenuOverlay
        accessibilityTitle={props.label}
        items={props.items.map((item) => ({ ...item, group: "" }))}
        onSelect={props.onSelect}
      />
    </View>
  );
}

function OptionToggleRow(props: {
  readonly label: string;
  readonly value: boolean;
  readonly onChange: (value: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={() => props.onChange(!props.value)}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        minHeight: 48,
        paddingLeft: 16,
        paddingRight: 14,
        paddingTop: 8,
        paddingBottom: 8,
      }}
    >
      <Text
        fontSize={16}
        color={theme.foreground}
        numberOfLines={1}
        iosRenderer="label"
        layout={{ flexShrink: 1 }}
      >
        {props.label}
      </Text>
      <View layout={{ flexGrow: 1 }} />
      <SwitchGlyph classic on={props.value} disabled={false} />
    </Pressable>
  );
}

function OptionsCardView(props: { readonly state: OptionsState; readonly bottomInset: number }) {
  const theme = useTheme();
  const m = useMessages();
  const actions = useContext(ActionsContext);
  const { state } = props;

  const hairline = themeColorWithAlpha(theme.foreground, theme.appearance === "dark" ? 0.1 : 0.08);
  const runtimeLabel = RUNTIME_MODE_CHOICES.find(
    (choice) => choice.mode === state.runtimeMode,
  )?.label;
  const runtimeTitle = m(msg({ context: "agent permission mode setting" })`Runtime`);

  const rows: Array<{ readonly key: string; readonly node: ReactNode }> = [];
  for (const item of state.descriptors) {
    if (item.type === "select" && item.options.length > 0) {
      const selectedValue = getProviderOptionCurrentValue(item, state.selection) as
        | string
        | undefined;
      const valueLabel =
        item.options.find((option) => option.id === selectedValue)?.label ?? selectedValue ?? "";
      rows.push({
        key: `select:${item.id}`,
        node: (
          <OptionMenuRow
            label={item.label}
            value={valueLabel}
            items={item.options.map((option) => ({
              id: option.id,
              title: option.label,
              on: option.id === selectedValue,
            }))}
            onSelect={(id) => actions?.current.setOption(item.id, id)}
          />
        ),
      });
    } else if (item.type === "boolean") {
      const value = getProviderOptionCurrentValue(item, state.selection) === true;
      rows.push({
        key: `bool:${item.id}`,
        node: (
          <OptionToggleRow
            label={item.label}
            value={value}
            onChange={(next) => actions?.current.setOption(item.id, next)}
          />
        ),
      });
    }
  }
  rows.push({
    key: "runtime",
    node: (
      <OptionMenuRow
        label={runtimeTitle}
        value={runtimeLabel === undefined ? state.runtimeMode : m(runtimeLabel)}
        items={state.runtimeModes.map((choice) => ({
          id: choice.mode,
          title: m(choice.label),
          on: choice.mode === state.runtimeMode,
        }))}
        onSelect={(id) => {
          const choice = state.runtimeModes.find((candidate) => candidate.mode === id);
          if (choice) actions?.current.setRuntimeMode(choice.mode);
        }}
      />
    ),
  });

  return (
    <View
      layout={{
        paddingLeft: 10,
        paddingRight: 10,
        paddingTop: 10,
        paddingBottom: 12 + props.bottomInset,
        gap: 6,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 6 }}>
        <Text fontSize={13} fontWeight="semibold" color={theme.secondary}>
          {m(msg("Options"))}
        </Text>
        {state.showModelSubtitle && state.currentModelLabel !== null ? (
          <Text
            fontSize={13}
            color={theme.tertiary}
            numberOfLines={1}
            iosRenderer="label"
            ellipsizeMode="tail"
            layout={{ flexShrink: 1 }}
          >
            {`· ${state.currentModelLabel}`}
          </Text>
        ) : null}
      </View>
      <View
        style={{
          background: theme.groupedCard,
          cornerRadius: 16,
          cornerCurve: "continuous",
        }}
      >
        {rows.map((row, index) => (
          <Fragment key={row.key}>
            {index === 0 ? null : (
              <View layout={{ height: 1, marginLeft: 16 }} style={{ background: hairline }} />
            )}
            {row.node}
          </Fragment>
        ))}
      </View>
    </View>
  );
}

const mainRenderers: ListRenderers<MainRowMap> = {
  header: ({ item }) => <SectionHeaderView {...item.data} />,
  limitStrip: ({ item }) => <LimitStripRowView {...item.data} />,
  model: ({ item }) => <ModelRowView {...item.data} />,
  legacyToggle: ({ item }) => <LegacyToggleView {...item.data} />,
  empty: ({ item }) => <EmptyView message={item.data.message} />,
  options: () => <ListOptionsView />,
};

function ListOptionsView() {
  const state = useContext(OptionsContext);
  return state === null ? null : <OptionsCardView state={state} bottomInset={0} />;
}

function EmptyView(props: { readonly message: string }) {
  const theme = useTheme();
  return (
    <Text fontSize={15} color={theme.secondary} layout={{ padding: 16 }}>
      {props.message}
    </Text>
  );
}

function ModelPickerContent() {
  const theme = useTheme();
  const m = useMessages();
  const insets = useSafeArea("top", "bottom", "left", "right");
  const sheetSize = useViewControllerSize(useRootContext());
  const target = useAtomValue(targetAtom);
  const newChatDraft = useAtomValue(newChatDraftAtom);
  const magicStatusKey =
    target !== null && !isDraftTarget(target)
      ? newChatDraft?.threadId === target.threadId
        ? `${target.environmentId}:${newChatDraft.threadId}`
        : `${target.environmentId}:${target.threadId}`
      : "";
  const magicStatus = useSyncExternalStore(
    (listener) =>
      magicStatusKey ? subscribeMagicComposerPickerStatus(magicStatusKey, listener) : () => {},
    () =>
      magicStatusKey
        ? (readMagicComposerPickerStatus(magicStatusKey) as MagicComposerPickerStatusView | undefined)
        : undefined,
    () => undefined,
  );
  const query = useAtomValue(queryAtom);
  const expandedLegacy = useAtomValue(expandedLegacyAtom);
  const railChoice = useAtomValue(railAtom);
  const openedAt = useAtomValue(openedAtAtom) || Date.now();
  const showUsed = useAtomValue(preferencesAtom, (preferences) => preferences.usageLimitsShowUsed);
  const providerColors = useProviderColors();
  const threadTarget = isDraftTarget(target) ? null : target;
  const draftTarget = isDraftTarget(target) ? target : null;
  const threadPicks = useThreadPicks(threadTarget);
  const draftConfig = useAtomValue(
    serverEnvironment.configValueAtom(draftTarget?.environmentId ?? null),
  );
  const draftOptions = draftTarget
    ? buildModelOptions(draftConfig, draftTarget.selection, draftTarget.projectId)
    : [];
  const draftCurrent = draftTarget
    ? findModelOption(draftConfig, draftOptions, draftTarget.selection)
    : null;
  const config = draftTarget ? draftConfig : threadPicks.config;
  const isNewChatTarget =
    threadTarget !== null &&
    newChatDraft?.threadId === threadTarget.threadId &&
    (newChatDraft.environmentId === null ||
      newChatDraft.environmentId === threadTarget.environmentId);
  const defaultMagicComposer =
    config?.settings.magicComposer ?? DEFAULT_SERVER_SETTINGS.magicComposer;
  const effectiveMagicStatus = magicStatusKey
    ? (magicStatus ?? {
        status: "idle" as const,
        enabled: isNewChatTarget
          ? defaultMagicComposer.newThreadEnabled
          : defaultMagicComposer.enabled,
      })
    : undefined;
  const magicStatusLabel = (() => {
    if (effectiveMagicStatus === undefined) return "";
    const activity = (() => {
      switch (effectiveMagicStatus.status) {
        case "assessing":
          return m(msg("Checking this prompt"));
        case "holding":
          return m(msg("Waiting before send"));
        case "review":
          return m(msg("Review the routing plan"));
        case "sending":
          return m(msg("Sending tasks"));
        case "accepted":
          return m(msg("Tasks sent"));
        case "handed-off":
          return m(msg("Prompt handed off"));
        case "unknown":
          return m(msg("Delivery status is unknown"));
        case "not-sent":
          return m(msg("Some tasks were not sent"));
        case "retry":
          return m(msg("Ready to retry"));
        case "bypassed":
          return m(msg("Sending here"));
        default:
          return m(msg("Ready"));
      }
    })();
    return `${m(effectiveMagicStatus.enabled ? msg("On") : msg("Off"))} · ${activity}`;
  })();
  const options = draftTarget ? draftOptions : threadPicks.options;
  const selection = draftTarget ? draftTarget.selection : threadPicks.selection;
  const current = draftTarget ? draftCurrent : threadPicks.current;
  const runtimeMode = draftTarget ? draftTarget.runtimeMode : threadPicks.runtimeMode;

  const favorites = resolveModelPreferences(config?.settings ?? DEFAULT_SERVER_SETTINGS).favorites;
  const providers = config?.providers ?? [];
  // A favorite saved under an alias sits on its catalog row.
  const favoriteKeys = new Set(
    favorites.map(
      (favorite) => `${favorite.provider}:${resolveModelFavoriteSlug(providers, favorite)}`,
    ),
  );
  const groups = groupByProvider(options);
  const magicRecommendations = pickerRecommendations(effectiveMagicStatus);
  const recommendedKeys = new Set(magicRecommendations.map(recommendationKey));
  const recommendedOptions = magicRecommendations.flatMap((recommendation) => {
    const option = options.find(
      (candidate) =>
        candidate.selection.instanceId === recommendation.modelSelection.instanceId &&
        (candidate.selection.model === recommendation.modelSelection.model ||
          candidate.key === recommendationKey(recommendation)),
    );
    return option ? [option] : [];
  });
  const validRailChoice =
    railChoice !== null &&
    (railChoice === "favorites" || groups.some((group) => group.providerKey === railChoice))
      ? railChoice
      : null;
  const rail: Rail =
    validRailChoice ??
    (favoriteKeys.size > 0 || recommendedOptions.length > 0
      ? "favorites"
      : (current?.providerKey ?? groups[0]?.providerKey ?? "favorites"));
  const searching = query.trim().length > 0;
  const rotationNoteFor = (option: ModelOption) =>
    magicRotationNote(config?.settings, option.selection.instanceId, option.selection.model);

  const usagePools = new Map<
    string,
    {
      readonly driver: ServerProvider["driver"];
      readonly accentColor: string | undefined;
      readonly pool: LimitPool;
      readonly limits: PickerProviderLimitWindows;
    }
  >();
  if (config && target !== null) {
    const accounts = collectLimitAccounts(
      new Map([[target.environmentId, { entry: { target: { label: "" } }, serverConfig: config }]]),
    );
    for (const pool of collectLimitPools(accounts, openedAt)) {
      const limits = pickerProviderLimitWindows(pool);
      if (!limits) continue;
      usagePools.set(pool.driver, {
        driver: pool.driver,
        accentColor: pool.accounts.find((account) => account.accentColor)?.accentColor,
        pool,
        limits,
      });
    }
  }
  const makeLimitBar = (
    poolEntry: {
      readonly driver: ServerProvider["driver"];
      readonly accentColor: string | undefined;
      readonly pool: LimitPool;
    },
    window: LimitPoolWindow,
    label: string | null,
  ): PickerLimitBarData => {
    const remaining = window.remainingPercent;
    const fill = usageLimitDisplayPercent(remaining, showUsed);
    const kind = usageProviderKind(poolEntry.driver);
    const baseColor =
      normalizeProviderAccentColor(poolEntry.accentColor) ??
      (kind ? providerColors[kind] : theme.foreground);
    const color =
      remaining <= 10 ? LIMIT_SPENT_COLOR : remaining <= 20 ? LIMIT_LOW_COLOR : baseColor;
    const tick = paceTickFraction(
      window.paceRemainingPercent === null
        ? null
        : usageLimitDisplayPercent(window.paceRemainingPercent, showUsed),
    );
    const pooled = window.members.length > 1;
    const resetWindow =
      window.resets.find((reset) => reset.at > openedAt && (!pooled || reset.restoresPercent > 0))
        ?.member.window ??
      window.resets.find((reset) => reset.at > openedAt)?.member.window ??
      window.members[0]?.window;
    const resetCompact = resetWindow ? (resetLabels(resetWindow, openedAt, m)?.compact ?? null) : null;
    const quotaText = showUsed
      ? m(msg`${{ used: fill }}% used`)
      : m(msg`${{ remaining }}% left`);
    return { label, fill, color, tick, quotaText, resetCompact };
  };
  const modelLimitBarFor = (option: ModelOption): PickerLimitBarData | null => {
    const poolEntry = usagePools.get(option.driver);
    if (!poolEntry) return null;
    const specific = pickerModelSpecificLimitWindow({
      driver: poolEntry.driver,
      limits: poolEntry.limits,
      modelSlug: option.selection.model,
      modelName: option.label,
      now: openedAt,
    });
    if (!specific) return null;
    const details =
      poolEntry.driver === "cursor"
        ? cursorUsageWindowDetails(specific.id, poolEntry.pool, m)
        : undefined;
    return makeLimitBar(poolEntry, specific, details ? details.label : specific.label);
  };
  const inRail = options.filter(
    (option) =>
      searching ||
      (rail === "favorites" ? favoriteKeys.has(option.key) : option.providerKey === rail),
  );
  // As on web, a provider lists its older models last, behind "Show more"; a favorite is never
  // older, the selected model always shows, and search and Favorites stay flat.
  const isOlder = (option: ModelOption) =>
    !searching && option.isLegacy && !favoriteKeys.has(option.key);
  const older = inRail.filter(isOlder);
  const legacyExpanded = expandedLegacy.has(rail);
  const hasFoldedModels = older.some((option) => option.key !== current?.key);
  const filtered = [
    ...inRail.filter((option) => !isOlder(option)),
    ...older.filter((option) => legacyExpanded || option.key === current?.key),
  ];
  const visible = searching
    ? rankModelPickerSearch(filtered, query, (option) => ({
        driverKind: option.driver,
        providerDisplayName: option.providerLabel,
        name: option.label,
        slug: option.selection.model,
        shortName: option.shortName,
        isFavorite: favoriteKeys.has(option.key),
      }))
    : filtered;

  const descriptors = optionDescriptors(current, selection);
  const runtimeModes = RUNTIME_MODE_CHOICES.filter(
    (choice) =>
      (current?.supportedRuntimeModes === undefined ||
        current.supportedRuntimeModes.includes(choice.mode)) &&
      (managedRuntimeModeDenial(config?.managedPolicy, choice.mode) === undefined ||
        choice.mode === runtimeMode),
  );

  const actionsRef = useRef<PickerActions>({
    selectRail: () => {},
    selectModel: () => {},
    toggleLegacy: () => {},
    toggleFavorite: () => {},
    setOption: () => {},
    setRuntimeMode: () => {},
  });
  useLayoutEffect(() => {
    const applySelection = (next: ModelSelection) => {
      if (target === null) return;
      if (isDraftTarget(target)) {
        appAtomRegistry.set(targetAtom, { ...target, selection: next });
        target.onSelectModel(next);
      } else {
        selectThreadModel(target, next);
      }
    };
    actionsRef.current = {
      selectRail: (id) => appAtomRegistry.set(railAtom, id),
      selectModel: (key) => {
        const option = options.find((candidate) => candidate.key === key);
        if (!option || target === null) return;
        if (key !== current?.key) applySelection(option.selection);
        uikit().dismissSheet();
      },
      toggleLegacy: (providerKey) => {
        const next = new Set(appAtomRegistry.get(expandedLegacyAtom));
        if (!next.delete(providerKey)) next.add(providerKey);
        appAtomRegistry.set(expandedLegacyAtom, next);
      },
      toggleFavorite: (option) => {
        const settings = config?.settings;
        if (target === null || !settings) return;
        void runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
          environmentId: target.environmentId,
          input: {
            patch: {
              setModelFavorites: modelFavoriteChanges(
                providers,
                favorites,
                { provider: option.selection.instanceId, model: option.selection.model },
                !favoriteKeys.has(option.key),
              ),
              // A first write claims the list, as apps/mobile's migration does.
              ...(settings.favorites === null ? { migrateModelPreferences: { favorites } } : {}),
            },
          },
        });
      },
      setOption: (id, value) => {
        if (selection) applySelection(withOption(selection, id, value));
      },
      setRuntimeMode: (mode) => {
        if (target === null) return;
        if (isDraftTarget(target)) {
          appAtomRegistry.set(targetAtom, { ...target, runtimeMode: mode });
          target.onUpdateRuntimeMode(mode);
          return;
        }
        setComposerRuntimeMode(target, mode);
      },
    };
  });

  const [railDataSource] = useState(
    () =>
      new ListDataSource<RailRowMap>({
        isContentEqualByType: {
          rail: (left, right) =>
            left.data.id === right.data.id &&
            left.data.driver === right.data.driver &&
            left.data.selected === right.data.selected,
        },
      }),
  );

  const [mainDataSource] = useState(
    () =>
      new ListDataSource<MainRowMap>({
        isContentEqualByType: {
          header: (left, right) =>
            left.data.title === right.data.title &&
            left.data.driver === right.data.driver &&
            left.data.icon === right.data.icon &&
            limitBarEqual(left.data.limitBar, right.data.limitBar),
          limitStrip: (left, right) =>
            left.data.driver === right.data.driver && limitBarEqual(left.data.bar, right.data.bar),
          model: (left, right) =>
            left.data.option.key === right.data.option.key &&
            left.data.option.label === right.data.option.label &&
            left.data.option.isDefault === right.data.option.isDefault &&
            left.data.option.isLegacy === right.data.option.isLegacy &&
            left.data.selected === right.data.selected &&
            left.data.favorite === right.data.favorite &&
            left.data.showProvider === right.data.showProvider &&
            left.data.recommended === right.data.recommended &&
            left.data.note === right.data.note &&
            limitBarEqual(left.data.limitBar, right.data.limitBar),
          legacyToggle: (left, right) =>
            left.data.providerKey === right.data.providerKey &&
            left.data.expanded === right.data.expanded,
          empty: (left, right) => left.data.message === right.data.message,
          options: (left, right) => left.data.signature === right.data.signature,
        },
      }),
  );

  const activeGroup =
    rail === "favorites" ? null : (groups.find((group) => group.providerKey === rail) ?? null);
  const showProviderOnRow = searching || rail === "favorites";
  const currentInVisibleRail =
    current !== null && visible.some((option) => option.key === current.key);
  const optionsSignature = [
    current?.key ?? "",
    currentInVisibleRail ? "1" : "0",
    runtimeMode,
    runtimeModes.map((choice) => choice.mode).join(","),
    descriptors
      .map((item) => `${item.id}=${String(getProviderOptionCurrentValue(item, selection) ?? "")}`)
      .join("|"),
  ].join("\0");
  const pinsOptions =
    !searching && sheetSize.height - insets.top - insets.bottom >= PINNED_OPTIONS_MIN_HEIGHT;

  const optionsState: OptionsState = {
    descriptors,
    selection,
    runtimeMode,
    runtimeModes,
    currentModelLabel: current?.shortName ?? selection?.model ?? null,
    showModelSubtitle: !currentInVisibleRail,
  };

  const railItems = [
    {
      type: "rail" as const,
      key: "favorites",
      data: { id: "favorites" as Rail, driver: null, selected: rail === "favorites" },
    },
    ...groups.map((group) => ({
      type: "rail" as const,
      key: `provider:${group.providerKey}`,
      data: {
        id: group.providerKey as Rail,
        driver: group.driver as string | null,
        selected: rail === group.providerKey,
      },
    })),
  ];

  useEffect(() => {
    railDataSource.replaceData(railItems);
  }, [railDataSource, railItems]);

  const mainItems: Array<
    | { readonly type: "header"; readonly key: string; readonly data: MainRowMap["header"] }
    | {
        readonly type: "limitStrip";
        readonly key: string;
        readonly data: MainRowMap["limitStrip"];
      }
    | { readonly type: "model"; readonly key: string; readonly data: MainRowMap["model"] }
    | {
        readonly type: "legacyToggle";
        readonly key: string;
        readonly data: MainRowMap["legacyToggle"];
      }
    | { readonly type: "empty"; readonly key: string; readonly data: MainRowMap["empty"] }
    | { readonly type: "options"; readonly key: string; readonly data: MainRowMap["options"] }
  > = [];

  const pushStripRows = (shown: ReadonlyArray<ModelOption>) => {
    const seen = new Set<string>();
    for (const option of shown) {
      if (seen.has(option.driver)) continue;
      const poolEntry = usagePools.get(option.driver);
      if (!poolEntry) continue;
      seen.add(option.driver);
      const label = providerClients.get(poolEntry.driver)?.label ?? option.providerLabel;
      mainItems.push({
        type: "limitStrip",
        key: `limitStrip:${option.driver}`,
        data: {
          driver: option.driver,
          bar: makeLimitBar(poolEntry, poolEntry.limits.summary, label),
        },
      });
    }
  };

  if (!searching) {
    if (rail === "favorites") {
      if (recommendedOptions.length > 0) {
        mainItems.push({
          type: "header",
          key: "header:magic",
          data: {
            title: m(msg({ context: "section heading for Magic Composer model picks" })`Magic Composer`),
            driver: null,
            icon: "wand.and.stars",
            limitBar: null,
          },
        });
        if (visible.length === 0) {
          pushStripRows(recommendedOptions);
        }
        for (const option of recommendedOptions) {
          mainItems.push({
            type: "model",
            key: `magic:${option.key}`,
            data: {
              option,
              selected: option.key === current?.key,
              favorite: favoriteKeys.has(option.key),
              showProvider: true,
              recommended: true,
              note: rotationNoteFor(option),
              limitBar: modelLimitBarFor(option),
            },
          });
        }
      }
      if (visible.length > 0 || recommendedOptions.length === 0) {
        mainItems.push({
          type: "header",
          key: "header:favorites",
          data: {
            title: m(msg({ context: "section heading for favorite models" })`Favorites`),
            driver: null,
            icon: "star.fill",
            limitBar: null,
          },
        });
        pushStripRows([...recommendedOptions, ...visible]);
      }
    } else if (activeGroup !== null) {
      const poolEntry = usagePools.get(activeGroup.driver);
      mainItems.push({
        type: "header",
        key: `header:${activeGroup.providerKey}`,
        data: {
          title: activeGroup.providerLabel,
          driver: activeGroup.driver,
          icon: null,
          limitBar: poolEntry
            ? makeLimitBar(poolEntry, poolEntry.limits.summary, activeGroup.providerLabel)
            : null,
        },
      });
    }
  }

  if (visible.length === 0 && !hasFoldedModels && (searching || rail !== "favorites" || recommendedOptions.length === 0)) {
    mainItems.push({
      type: "empty",
      key: "empty",
      data: {
        message: searching
          ? m(msg("No matching models"))
          : rail === "favorites"
            ? m(msg("No favorite models"))
            : m(msg("No available models")),
      },
    });
  } else {
    for (const option of visible) {
      mainItems.push({
        type: "model",
        key: `model:${option.key}`,
        data: {
          option,
          selected: option.key === current?.key,
          favorite: favoriteKeys.has(option.key),
          showProvider: showProviderOnRow,
          recommended: recommendedKeys.has(option.key),
          note: rotationNoteFor(option),
          limitBar: modelLimitBarFor(option),
        },
      });
    }
    if (hasFoldedModels) {
      mainItems.push({
        type: "legacyToggle",
        key: `legacyToggle:${rail}`,
        data: { providerKey: rail, expanded: legacyExpanded },
      });
    }
  }

  if (!searching && !pinsOptions) {
    mainItems.push({ type: "options", key: "options", data: { signature: optionsSignature } });
  }

  useEffect(() => {
    mainDataSource.replaceData(mainItems);
  }, [mainDataSource, mainItems]);

  if (target === null) return null;

  const dividerColor = themeColorWithAlpha(
    theme.foreground,
    theme.appearance === "dark" ? 0.1 : 0.08,
  );

  // One fade per edge across the whole sheet, in place of UIKit's per-list scroll edge effects:
  // those end at each list's bounds, which shows as a seam at the divider when one list is scrolled.
  const fadeIn = { start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } };

  return (
    <ActionsContext.Provider value={actionsRef}>
      <OptionsContext.Provider value={optionsState}>
        <View
          layout={{
            flex: 1,
            flexDirection: "row",
            paddingLeft: insets.left,
            paddingRight: insets.right,
          }}
          style={{ background: theme.screen }}
        >
          <View layout={{ width: 58 }}>
            <List
              dataSource={railDataSource}
              renderers={railRenderers}
              estimatedItemSize={50}
              showsVerticalScrollIndicator={false}
              contentPadding={{ top: 8, bottom: 12, left: 0, right: 0 }}
              layout={{ flex: 1 }}
            />
          </View>
          <View
            layout={{ width: 1, marginTop: insets.top + 8, marginBottom: insets.bottom + 8 }}
            style={{ background: dividerColor }}
          />
          {/* The models scroll in their own list; the options sit under it, outside any scroll view. */}
          <View layout={{ flex: 1 }}>
            <View layout={{ flex: 1 }}>
              {effectiveMagicStatus ? (
                <View
                  layout={{
                    minHeight: 28,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingLeft: 8,
                  }}
                >
                  <Icon name="wand.and.stars" size={12} color={theme.secondary} />
                  <Text fontSize={11} color={theme.secondary}>
                    {`${magicStatusLabel}${effectiveMagicStatus.elapsedMs === undefined ? "" : ` · ${Math.round(effectiveMagicStatus.elapsedMs)} ms`}${
                      magicRecommendations.length === 0
                        ? ""
                        : ` · ${magicRecommendations
                            .map((recommendation) => recommendation.modelSelection.model)
                            .join(", ")}`
                    }`}
                  </Text>
                </View>
              ) : null}
              <List
                dataSource={mainDataSource}
                renderers={mainRenderers}
                estimatedItemSize={50}
                contentPadding={{
                  top: 6,
                  bottom: pinsOptions ? OPTIONS_FADE : 16,
                  left: 0,
                  right: 0,
                }}
                layout={{ flex: 1 }}
              />
              {pinsOptions ? (
                <View
                  isUserInteractionEnabled={false}
                  layout={{
                    position: "absolute",
                    left: 0,
                    right: 0,
                    bottom: 0,
                    height: OPTIONS_FADE,
                  }}
                  style={{
                    background: {
                      type: "linear-gradient",
                      colors: [theme.screenClear, theme.screen],
                      ...fadeIn,
                    },
                  }}
                />
              ) : null}
            </View>
            {pinsOptions ? (
              <OptionsCardView state={optionsState} bottomInset={insets.bottom} />
            ) : null}
          </View>
          {insets.top > 0 ? (
            <View
              isUserInteractionEnabled={false}
              layout={{ position: "absolute", left: 0, right: 0, top: 0, height: insets.top }}
              style={{
                background: {
                  type: "linear-gradient",
                  colors: [theme.screen, theme.screenClear],
                  locations: [Math.max(0, 1 - SEARCH_FADE / insets.top), 1],
                  ...fadeIn,
                },
              }}
            />
          ) : null}
          {insets.bottom > 0 ? (
            <View
              isUserInteractionEnabled={false}
              layout={{ position: "absolute", left: 0, right: 0, bottom: 0, height: insets.bottom }}
              style={{
                background: {
                  type: "linear-gradient",
                  colors: [theme.screenClear, theme.screen],
                  locations: [0, 0.8],
                  ...fadeIn,
                },
              }}
            />
          ) : null}
        </View>
      </OptionsContext.Provider>
    </ActionsContext.Provider>
  );
}

let native: T3UIKit | undefined;
const uikit = () => (native ??= new T3UIKit());
let sheet: ViewController | undefined;

function presentModelSheet(target: PickerTarget): void {
  appAtomRegistry.set(targetAtom, target);
  appAtomRegistry.set(queryAtom, "");
  appAtomRegistry.set(railAtom, null);
  appAtomRegistry.set(expandedLegacyAtom, new Set<string>());
  appAtomRegistry.set(openedAtAtom, Date.now());
  if (sheet === undefined) {
    sheet = new ViewController();
    renderRoot(
      <RegistryContext.Provider value={appAtomRegistry}>
        <ModelPickerContent />
      </RegistryContext.Provider>,
      sheet,
    );
  }
  uikit().presentSheet(
    sheet,
    "",
    mNow(msg("Find a model")),
    (text) => appAtomRegistry.set(queryAtom, text),
    () => appAtomRegistry.set(queryAtom, ""),
  );
}

/** Opens the native model sheet for `ref`. Its React root is created once and reused. */
export function openModelPicker(ref: ThreadRef): void {
  presentModelSheet(ref);
}

/** Opens the native model sheet for an external draft (e.g. a scheduled task). */
export function openModelPickerForDraft(target: Omit<DraftModelPickerTarget, "kind">): void {
  presentModelSheet({ ...target, kind: "draft" });
}
