import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { rankModelPickerSearch } from "@t3tools/client-runtime/model-search";
import { providerClients } from "@t3tools/client-runtime/provider-clients";
import { magicRotationNote } from "@t3tools/client-runtime/state/magic-composer";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { resolveUnstartedThreadModelSelection } from "@t3tools/client-runtime/state/unstarted-thread-model";
import {
  DEFAULT_SERVER_SETTINGS,
  managedRuntimeModeDenial,
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type ProviderOptionDescriptor,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import { getProviderOptionCurrentValue } from "@t3tools/shared/model";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import {
  modelFavoriteChanges,
  resolveModelFavoriteSlug,
  resolveModelPreferences,
} from "@t3tools/shared/serverSettings";
import { usageLimitDisplayPercent } from "@t3tools/shared/usageLimits";
import { T3UIKit } from "app-t3uikit";
import { Atom } from "effect/reactivity";
import { msg } from "gt-i18n";
import {
  createContext,
  Fragment,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  createListDataSource,
  List,
  type ListRenderers,
  renderRoot,
  ScrollView,
  ScrollViewContent,
  Text,
  useRootContext,
  View,
  ViewController,
  type ViewRef,
} from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { useViewControllerSize } from "../../navigation/createSheetStackNavigator.tsx";
import { composerDraftKey, readComposerDraft } from "../../state/composerDrafts.ts";
import { environmentPresentations } from "../../state/environments.ts";
import {
  readMagicRankingReady,
  requestMagicRanking,
  useMagicRanking,
} from "../../state/magicComposer.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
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
import { readIOSChromePosture } from "../../ui/chromePosture.ts";
import { GlassSurface } from "../../ui/GlassSurface.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { SwitchGlyph } from "../settings/controls.tsx";
import { paceTickFraction, resetLabels } from "../usage/limitLabels.ts";
import { useProviderColors } from "../usage/usageColors.ts";
import { refreshEnvironmentLimits } from "../usage/usageLimitsRefresh.ts";
import { usageProviderKind } from "../usage/usageProviders.ts";
import {
  type MagicAssessRequest,
  magicAssessRequest,
  magicComposerRuns,
  magicPickOptions,
} from "./magicPicks.ts";
import {
  buildModelOptions,
  findModelOption,
  groupByProvider,
  type ModelOption,
  optionDescriptors,
  withOption,
} from "./modelOptions.ts";
import {
  compactLimitLines,
  environmentPickerLimits,
  type PickerLimitLine,
  type PickerLimitPool,
} from "./pickerLimits.ts";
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
/**
 * A model picked in the sheet but not yet applied, with any options changed on it: the checkmark
 * applies it and closing discards it, as in apps/mobile. Runtime and the applied model's own
 * options still apply at once.
 */
const pendingAtom = Atom.make<{
  readonly selection: ModelSelection;
  /** The applied model's key when it was picked; another client changing it voids the pick. */
  readonly over: string | null;
} | null>(null).pipe(Atom.keepAlive);
/**
 * The folded iPhone Duo's sheet has its search field in the bar, under the title. The sheet keeps
 * the bar it opened with, so this is read as it opens, not followed through a fold.
 */
const searchInBarAtom = Atom.make(false).pipe(Atom.keepAlive);
/** When the sheet opened: limit countdowns read as of then, so they stay put while it is open. */
const openedAtAtom = Atom.make(0).pipe(Atom.keepAlive);
/** The Magic Composer ranking asked for the composer's text as the sheet opened. */
const magicRequestAtom = Atom.make<MagicAssessRequest | null>(null).pipe(Atom.keepAlive);
/** Whether that ranking was already in hand as the sheet opened, so it may pick the landing rail. */
const magicLandsAtom = Atom.make(false).pipe(Atom.keepAlive);
/**
 * Whether the Magic rows show, fixed at the user's first touch or scroll (null until then) so a
 * ranking that lands later never shifts the rows under their finger.
 */
const magicHeldAtom = Atom.make<boolean | null>(null).pipe(Atom.keepAlive);
let scrollBaseline: number | null = null;

type Box = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};
/** The model whose info popover is open, with its info button's frame in the sheet. */
const infoAtom = Atom.make<{
  readonly optionKey: string;
  readonly anchor: Box;
  readonly bounds: Box;
} | null>(null).pipe(Atom.keepAlive);

function closeInfo(): void {
  if (appAtomRegistry.get(infoAtom) !== null) appAtomRegistry.set(infoAtom, null);
}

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

function descriptor(descriptors: ReadonlyArray<ProviderOptionDescriptor>, id: string) {
  return descriptors.find((candidate) => candidate.id === id);
}

/** What the composer chip shows: the model's short name and its reasoning effort. */
export function useModelSummary(ref: ThreadRef) {
  const m = useMessages();
  const { current, selection } = useThreadPicks(ref);
  const effort = descriptor(optionDescriptors(current, selection), "effort");
  const effortValue = getProviderOptionCurrentValue(effort, selection);
  const effortLabel =
    effort?.type === "select"
      ? effort.options.find((option) => option.id === effortValue)?.label
      : undefined;
  return {
    driver: current?.driver ?? null,
    label: current?.shortName ?? selection?.model ?? m(msg("Model")),
    effortLabel,
  };
}

type RailRowMap = {
  rail: {
    readonly id: Rail;
    readonly driver: string | null;
    readonly selected: boolean;
  };
};

type MainRowMap = {
  header: {
    readonly title: string;
    readonly driver: string | null;
    readonly icon: string | null;
  };
  model: {
    readonly option: ModelOption;
    readonly selected: boolean;
    readonly favorite: boolean;
    readonly showProvider: boolean;
    /** Magic Composer's rank for the draft, 1 best; null outside its section. */
    readonly rank: number | null;
  };
  limits: {
    readonly driver: string;
    readonly title: string;
    readonly labelWidth: number;
    readonly lines: ReadonlyArray<LimitLineView>;
    /** All of the above, so the list redraws the row when any of it changes. */
    readonly signature: string;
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

type LimitLineView = {
  readonly id: string;
  readonly label: string;
  /** The bar's fill, as the used-or-left preference shows it. */
  readonly fill: number;
  readonly color: string;
  readonly tick: number | null;
  /** The share and the time to the next reset, e.g. "74% used · 1d 14h". */
  readonly text: string;
};

type PickerActions = {
  readonly selectRail: (id: Rail) => void;
  readonly selectModel: (option: ModelOption) => void;
  readonly showInfo: (option: ModelOption, anchor: ViewRef | null) => void;
  /** Applies the picked model, if it is still one the sheet offers. */
  readonly confirm: () => void;
  readonly toggleLegacy: (providerKey: string) => void;
  readonly toggleFavorite: (option: ModelOption) => void;
  readonly setOption: (id: string, value: string | boolean) => void;
  readonly setRuntimeMode: (mode: RuntimeMode) => void;
  /** Freezes the rail and the Magic rows as they are, on the user's first touch or scroll. */
  readonly touch: () => void;
};

/** The mounted sheet's actions, for its native checkmark. */
let sheetActions: RefObject<PickerActions> | undefined;

// The first offset of an opening is where the list sits, not a scroll.
function onModelListScroll(event: { readonly contentOffset: { readonly y: number } }): void {
  const y = event.contentOffset.y;
  if (scrollBaseline === null) scrollBaseline = y;
  else if (Math.abs(y - scrollBaseline) > 8) sheetActions?.current.touch();
}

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
/** How far the lists fade out under a search field in the bar. */
const SEARCH_FADE = 12;
/** Below this much room (a phone in landscape) the options scroll at the end of the models. */
const PINNED_OPTIONS_MIN_HEIGHT = 400;
/** Lists that mix providers show this many of a provider's limit windows at most. */
const MIXED_LIMIT_LINES = 3;
// apps/mobile's fixed bg-red-500 / bg-amber-500, the same in light and dark.
const LIMIT_SPENT_COLOR = "#fb2c36";
const LIMIT_LOW_COLOR = "#fe9a00";
const POPOVER_WIDTH = 300;
const POPOVER_MARGIN = 8;
const POPOVER_GAP = 6;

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

function SectionHeaderView(props: MainRowMap["header"]) {
  const theme = useTheme();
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

/** A provider's limits, a compact line per window; its mark and name lead the first one. */
function LimitsRowView(props: MainRowMap["limits"]) {
  const theme = useTheme();
  return (
    <View layout={{ gap: 6, paddingLeft: 14, paddingRight: 14, paddingTop: 6, paddingBottom: 6 }}>
      {props.lines.map((line, index) => (
        <View key={line.id} layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View
            layout={{
              width: props.labelWidth,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
            }}
          >
            {index === 0 ? (
              <ProviderIcon driver={props.driver} size={15} />
            ) : (
              <View layout={{ width: 15 }} />
            )}
            {index === 0 ? (
              <Text
                fontSize={13}
                fontWeight="semibold"
                color={theme.secondary}
                numberOfLines={1}
                iosRenderer="label"
                ellipsizeMode="tail"
                layout={{ flexShrink: 3 }}
              >
                {props.title}
              </Text>
            ) : null}
            {/* The provider's name gives way first: the label says which window the bar is. */}
            {index > 0 || (props.lines.length > 1 && line.label !== "") ? (
              <Text
                fontSize={12}
                color={theme.tertiary}
                numberOfLines={1}
                iosRenderer="label"
                ellipsizeMode="tail"
                layout={{ flexShrink: 1 }}
              >
                {index === 0 ? `· ${line.label}` : line.label}
              </Text>
            ) : null}
          </View>
          <LimitBar fill={line.fill} color={line.color} tick={line.tick} />
          <Text
            fontSize={12}
            color={theme.secondary}
            numberOfLines={1}
            iosRenderer="core-text"
            ellipsizeMode="tail"
            layout={{ flexShrink: 1 }}
          >
            {line.text}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** The Usage screen's bar, thin, with its even-pace tick. */
function LimitBar(props: {
  readonly fill: number;
  readonly color: string;
  readonly tick: number | null;
}) {
  const theme = useTheme();
  return (
    <View layout={{ flex: 1, minWidth: 32, height: 10, justifyContent: "center" }}>
      <View
        layout={{ height: 6, flexDirection: "row", overflow: "hidden" }}
        style={{ background: theme.subtle, cornerRadius: 3 }}
      >
        <View layout={{ flex: props.fill }} style={{ background: props.color, cornerRadius: 3 }} />
        <View layout={{ flex: 100 - props.fill }} />
      </View>
      {props.tick === null ? null : (
        <View
          isUserInteractionEnabled={false}
          layout={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: 0,
            right: 0,
            flexDirection: "row",
          }}
        >
          <View layout={{ flex: props.tick }} />
          <View layout={{ width: 2 }} style={{ background: theme.foreground, cornerRadius: 1 }} />
          <View layout={{ flex: 1 - props.tick }} />
        </View>
      )}
    </View>
  );
}

function ModelRowView(props: MainRowMap["model"]) {
  const theme = useTheme();
  const m = useMessages();
  const actions = useContext(ActionsContext);
  const infoAnchor = useRef<ViewRef | null>(null);
  return (
    <View layout={{ paddingLeft: 8, paddingRight: 8, paddingBottom: 2 }}>
      <Pressable
        onPress={() => actions?.current.selectModel(props.option)}
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingLeft: 12,
          paddingRight: 4,
          minHeight: 48,
        }}
        style={{
          background: props.selected ? theme.groupedCard : theme.screenClear,
          cornerRadius: 12,
          cornerCurve: "continuous",
        }}
      >
        {props.rank === null ? null : (
          <Text
            fontSize={13}
            fontWeight="semibold"
            color={theme.tertiary}
            numberOfLines={1}
            iosRenderer="core-text"
            layout={{ minWidth: 9 }}
          >
            {String(props.rank)}
          </Text>
        )}
        {props.showProvider ? <ProviderIcon driver={props.option.driver} size={20} /> : null}
        <Text
          fontSize={16}
          fontWeight={props.selected ? "semibold" : "medium"}
          color={theme.foreground}
          numberOfLines={1}
          iosRenderer="label"
          ellipsizeMode="tail"
          layout={{ flexShrink: 1 }}
        >
          {props.option.label}
        </Text>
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
        <View layout={{ flexDirection: "row" }}>
          <Pressable
            onPress={() => actions?.current.showInfo(props.option, infoAnchor.current)}
            layout={{ width: 44, height: 44, justifyContent: "center", alignItems: "center" }}
          >
            <View ref={infoAnchor}>
              <Icon name="info.circle" size={17} color={theme.iconSubtle} />
            </View>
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
      </Pressable>
    </View>
  );
}

/**
 * The info button's popover: Magic Composer's note on when to use the model, read from the
 * current settings. It floats in the sheet over the list; any tap closes it.
 */
function ModelInfoPopover(props: {
  readonly anchor: Box;
  readonly bounds: Box;
  readonly topInset: number;
  readonly bottomInset: number;
  readonly title: string;
  readonly note: string | null;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { anchor, bounds } = props;
  const width = Math.min(POPOVER_WIDTH, bounds.width - 2 * POPOVER_MARGIN);
  // The anchor is the icon; the card's right edge lines up with its 44pt button's.
  const buttonRight = anchor.x + anchor.width / 2 + 22;
  const left = Math.max(
    POPOVER_MARGIN,
    Math.min(buttonRight - width, bounds.width - width - POPOVER_MARGIN),
  );
  const below = anchor.y + anchor.height / 2 < bounds.height / 2;
  const room = below
    ? bounds.height - props.bottomInset - (anchor.y + anchor.height + POPOVER_GAP)
    : anchor.y - POPOVER_GAP - props.topInset;
  return (
    <Pressable
      onPress={closeInfo}
      layout={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
    >
      <GlassSurface
        cornerRadius={16}
        layout={{
          position: "absolute",
          left,
          width,
          overflow: "hidden",
          ...(below
            ? { top: anchor.y + anchor.height + POPOVER_GAP }
            : { bottom: bounds.height - anchor.y + POPOVER_GAP }),
        }}
      >
        <ScrollView layout={{ flex: undefined, maxHeight: Math.max(96, room - POPOVER_MARGIN) }}>
          <ScrollViewContent layout={{ flexDirection: "column" }}>
            <View layout={{ gap: 6, padding: 14 }}>
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Icon name="wand.and.stars" size={13} color={theme.secondary} />
                <Text fontSize={12} fontWeight="semibold" color={theme.secondary} numberOfLines={1}>
                  {m(msg("Magic Composer"))}
                </Text>
              </View>
              <Text fontSize={15} fontWeight="semibold" color={theme.foreground} numberOfLines={2}>
                {props.title}
              </Text>
              <Text
                fontSize={14}
                color={props.note === null ? theme.secondary : theme.foreground}
                numberOfLines={0}
              >
                {props.note ??
                  m(
                    msg(
                      "Magic Composer has no recommendation for this model. Set one in Settings > Magic Composer.",
                    ),
                  )}
              </Text>
            </View>
          </ScrollViewContent>
        </ScrollView>
      </GlassSurface>
    </Pressable>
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
  model: ({ item }) => <ModelRowView {...item.data} />,
  limits: ({ item }) => <LimitsRowView {...item.data} />,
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
  const searchInBar = useAtomValue(searchInBarAtom);
  const target = useAtomValue(targetAtom);
  const query = useAtomValue(queryAtom);
  const expandedLegacy = useAtomValue(expandedLegacyAtom);
  const railChoice = useAtomValue(railAtom);
  const openedAt = useAtomValue(openedAtAtom);
  const magicRequest = useAtomValue(magicRequestAtom);
  const magicLands = useAtomValue(magicLandsAtom);
  const magicHeld = useAtomValue(magicHeldAtom);
  const info = useAtomValue(infoAtom);
  const showUsed = useAtomValue(preferencesAtom, (preferences) => preferences.usageLimitsShowUsed);
  const providerColors = useProviderColors();
  const rootRef = useRef<ViewRef | null>(null);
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
  const options = draftTarget ? draftOptions : threadPicks.options;
  const appliedSelection = draftTarget ? draftTarget.selection : threadPicks.selection;
  const applied = draftTarget ? draftCurrent : threadPicks.current;
  const staged = useAtomValue(pendingAtom);
  const picked =
    staged !== null && staged.over === (applied?.key ?? null)
      ? findModelOption(config, options, staged.selection)
      : null;
  const pending = picked && picked.key !== applied?.key ? picked : null;
  // The sheet shows the picked model and its options until they are applied or discarded.
  const selection = pending && staged ? staged.selection : appliedSelection;
  const current = pending ?? applied;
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
  // Magic Composer's picks for the draft, while it is on for this composer.
  const magicRanking = useMagicRanking(magicRequest?.key ?? null);
  const magicPicks =
    magicRequest !== null &&
    magicComposerRuns(config?.settings.magicComposer, magicRequest.input.target.kind)
      ? magicPickOptions(config, options, magicRanking)
      : [];
  const validRailChoice =
    railChoice !== null &&
    (railChoice === "favorites" || groups.some((group) => group.providerKey === railChoice))
      ? railChoice
      : null;
  const rail: Rail =
    validRailChoice ??
    (favoriteKeys.size > 0 || (magicLands && magicPicks.length > 0)
      ? "favorites"
      : (current?.providerKey ?? groups[0]?.providerKey ?? "favorites"));
  const searching = query.trim().length > 0;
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
  // Runtime applies at once, to the applied model, so a pick narrows the choices rather than
  // offering a mode the applied model lacks.
  const supportsRuntimeMode = (option: ModelOption | null, mode: RuntimeMode) =>
    option?.supportedRuntimeModes === undefined || option.supportedRuntimeModes.includes(mode);
  const runtimeModes = RUNTIME_MODE_CHOICES.filter(
    (choice) =>
      supportsRuntimeMode(current, choice.mode) &&
      supportsRuntimeMode(applied, choice.mode) &&
      (managedRuntimeModeDenial(config?.managedPolicy, choice.mode) === undefined ||
        choice.mode === runtimeMode),
  );

  const actionsRef = useRef<PickerActions>({
    selectRail: () => {},
    selectModel: () => {},
    showInfo: () => {},
    confirm: () => {},
    toggleLegacy: () => {},
    toggleFavorite: () => {},
    setOption: () => {},
    setRuntimeMode: () => {},
    touch: () => {},
  });
  useLayoutEffect(() => {
    sheetActions = actionsRef;
    // A ranking or favorite that lands later must not move the list out from under the user.
    const touch = () => {
      if (appAtomRegistry.get(railAtom) === null) appAtomRegistry.set(railAtom, rail);
      if (appAtomRegistry.get(magicHeldAtom) === null) {
        appAtomRegistry.set(magicHeldAtom, magicPicks.length > 0);
      }
    };
    actionsRef.current = {
      touch,
      selectRail: (id) => {
        appAtomRegistry.set(railAtom, id);
        appAtomRegistry.set(magicHeldAtom, magicPicks.length > 0);
      },
      showInfo: (option, anchor) => {
        const bounds = rootRef.current?.getFrameInWindow();
        const frame = anchor?.getFrameInWindow();
        if (bounds === undefined || frame === undefined) return;
        touch();
        appAtomRegistry.set(infoAtom, {
          optionKey: option.key,
          anchor: {
            x: frame.x - bounds.x,
            y: frame.y - bounds.y,
            width: frame.width,
            height: frame.height,
          },
          bounds,
        });
      },
      selectModel: (option) => {
        touch();
        if (target === null || option.key === current?.key) return;
        // Back to the applied model drops the pick; another model starts from its own defaults.
        appAtomRegistry.set(
          pendingAtom,
          option.key === applied?.key
            ? null
            : { selection: option.selection, over: applied?.key ?? null },
        );
      },
      confirm: () => {
        if (target === null || pending === null || selection === null) return;
        if (isDraftTarget(target)) {
          appAtomRegistry.set(targetAtom, { ...target, selection });
          target.onSelectModel(selection);
          return;
        }
        selectThreadModel(target, selection);
      },
      toggleLegacy: (providerKey) => {
        touch();
        const next = new Set(appAtomRegistry.get(expandedLegacyAtom));
        if (!next.delete(providerKey)) next.add(providerKey);
        appAtomRegistry.set(expandedLegacyAtom, next);
      },
      toggleFavorite: (option) => {
        touch();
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
        touch();
        if (target === null || !selection) return;
        const nextSelection = withOption(selection, id, value);
        if (pending) {
          appAtomRegistry.set(pendingAtom, {
            selection: nextSelection,
            over: applied?.key ?? null,
          });
          return;
        }
        if (isDraftTarget(target)) {
          appAtomRegistry.set(targetAtom, { ...target, selection: nextSelection });
          target.onSelectModel(nextSelection);
          return;
        }
        selectThreadModel(target, nextSelection);
      },
      setRuntimeMode: (mode) => {
        touch();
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

  const [railDataSource] = useState(() =>
    createListDataSource<RailRowMap>({
      isContentEqualByType: {
        rail: (left, right) =>
          left.data.id === right.data.id &&
          left.data.driver === right.data.driver &&
          left.data.selected === right.data.selected,
      },
    }),
  );

  const [mainDataSource] = useState(() =>
    createListDataSource<MainRowMap>({
      isContentEqualByType: {
        header: (left, right) =>
          left.data.title === right.data.title &&
          left.data.driver === right.data.driver &&
          left.data.icon === right.data.icon,
        model: (left, right) =>
          left.data.option.key === right.data.option.key &&
          left.data.option.label === right.data.option.label &&
          left.data.option.isDefault === right.data.option.isDefault &&
          left.data.option.isLegacy === right.data.option.isLegacy &&
          left.data.selected === right.data.selected &&
          left.data.favorite === right.data.favorite &&
          left.data.showProvider === right.data.showProvider &&
          left.data.rank === right.data.rank &&
          // A Magic row carries its recommended effort.
          JSON.stringify(left.data.option.selection.options ?? null) ===
            JSON.stringify(right.data.option.selection.options ?? null),
        limits: (left, right) =>
          left.data.driver === right.data.driver && left.data.signature === right.data.signature,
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
  const showsMagic =
    !searching && rail === "favorites" && magicPicks.length > 0 && magicHeld !== false;
  const currentInVisibleRail =
    current !== null &&
    (visible.some((option) => option.key === current.key) ||
      (showsMagic && magicPicks.some((option) => option.key === current.key)));

  // Pooled once per config and opening; the rows below only format what they show.
  const limitPools = environmentPickerLimits(config, target?.environmentId ?? null, openedAt);
  const listWidth = sheetSize.width - insets.left - insets.right - 59;
  const limitLabelWidth = Math.round(Math.min(160, Math.max(84, (listWidth - 28) * 0.38)));
  const limitsRow = (
    pool: PickerLimitPool,
    title: string,
    lines: ReadonlyArray<PickerLimitLine>,
  ): MainRowMap["limits"] => {
    const accent =
      normalizeProviderAccentColor(pool.accentColor) ??
      providerColors[usageProviderKind(pool.driver) ?? "codex"];
    const views = lines.map((line): LimitLineView => {
      const fill = usageLimitDisplayPercent(line.remainingPercent, showUsed);
      const share = showUsed
        ? m(msg`${{ used: fill }}% used`)
        : m(msg`${{ remaining: line.remainingPercent }}% left`);
      const reset =
        line.resetWindow === null ? null : resetLabels(line.resetWindow, openedAt, m)?.compact;
      return {
        id: line.id,
        label: line.label,
        fill,
        color:
          line.remainingPercent <= 10
            ? LIMIT_SPENT_COLOR
            : line.remainingPercent <= 30
              ? LIMIT_LOW_COLOR
              : accent,
        tick: paceTickFraction(
          line.paceRemainingPercent === null
            ? null
            : usageLimitDisplayPercent(line.paceRemainingPercent, showUsed),
        ),
        text: reset ? `${share} · ${reset}` : share,
      };
    });
    return {
      driver: pool.driver,
      title,
      labelWidth: limitLabelWidth,
      lines: views,
      signature: JSON.stringify([title, limitLabelWidth, views]),
    };
  };
  // A list that mixes providers leads with the limits of those it shows.
  const limitStrip = (shown: ReadonlyArray<ModelOption>) =>
    [...new Set(shown.map((option) => option.driver))].flatMap((driver) => {
      const pool = limitPools.get(driver);
      return pool === undefined
        ? []
        : [
            limitsRow(
              pool,
              providerClients.get(pool.driver)?.label ?? pool.driver,
              compactLimitLines(pool.lines, MIXED_LIMIT_LINES),
            ),
          ];
    });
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
    | { readonly type: "model"; readonly key: string; readonly data: MainRowMap["model"] }
    | { readonly type: "limits"; readonly key: string; readonly data: MainRowMap["limits"] }
    | {
        readonly type: "legacyToggle";
        readonly key: string;
        readonly data: MainRowMap["legacyToggle"];
      }
    | { readonly type: "empty"; readonly key: string; readonly data: MainRowMap["empty"] }
    | { readonly type: "options"; readonly key: string; readonly data: MainRowMap["options"] }
  > = [];

  if (showsMagic) {
    mainItems.push({
      type: "header",
      key: "header:magic",
      data: { title: m(msg("Magic Composer")), driver: null, icon: "wand.and.stars" },
    });
    magicPicks.forEach((option, index) => {
      mainItems.push({
        type: "model",
        key: `magic:${option.key}`,
        data: {
          option,
          selected: option.key === current?.key,
          favorite: favoriteKeys.has(option.key),
          showProvider: true,
          rank: index + 1,
        },
      });
    });
  }

  if (searching || rail === "favorites") {
    for (const row of limitStrip(showsMagic ? [...magicPicks, ...visible] : visible)) {
      mainItems.push({ type: "limits", key: `limits:${row.driver}`, data: row });
    }
  }

  if (!searching) {
    if (rail === "favorites") {
      mainItems.push({
        type: "header",
        key: "header:favorites",
        data: {
          title: m(msg({ context: "section heading for favorite models" })`Favorites`),
          driver: null,
          icon: "star.fill",
        },
      });
    } else if (activeGroup !== null) {
      const pool = limitPools.get(activeGroup.driver);
      // A provider that reports limits heads its models with them.
      if (pool === undefined) {
        mainItems.push({
          type: "header",
          key: `header:${activeGroup.providerKey}`,
          data: {
            title: activeGroup.providerLabel,
            driver: activeGroup.driver,
            icon: null,
          },
        });
      } else {
        mainItems.push({
          type: "limits",
          key: `limits:${activeGroup.providerKey}`,
          data: limitsRow(pool, activeGroup.providerLabel, pool.lines),
        });
      }
    }
  }

  if (visible.length === 0 && !hasFoldedModels) {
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
          rank: null,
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
  const infoOption =
    info === null ? null : (options.find((option) => option.key === info.optionKey) ?? null);

  return (
    <ActionsContext.Provider value={actionsRef}>
      <OptionsContext.Provider value={optionsState}>
        <View
          ref={rootRef}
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
                onScroll={onModelListScroll}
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
                  // Rows fade out behind a title, but would show through a search field.
                  locations: [searchInBar ? 1 - SEARCH_FADE / insets.top : 0.4, 1],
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
          {info !== null && infoOption !== null ? (
            <ModelInfoPopover
              anchor={info.anchor}
              bounds={info.bounds}
              topInset={insets.top}
              bottomInset={insets.bottom}
              title={infoOption.label}
              note={magicRotationNote(
                config?.settings,
                infoOption.selection.instanceId,
                infoOption.selection.model,
              )}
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

const confirmModelSheet = () => sheetActions?.current.confirm();

/** Magic Composer's ranking call for the text in the thread's composer, or its new-thread draft's. */
function composerMagicRequest(ref: ThreadRef): MagicAssessRequest | null {
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(ref.environmentId));
  const draft = appAtomRegistry.get(newChatDraftAtom);
  // A sent draft keeps its thread id, and is an existing thread once the server has it.
  const projectId =
    draft !== null &&
    draft.threadId === ref.threadId &&
    appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref)) === null
      ? draft.projectId
      : undefined;
  return magicAssessRequest({
    environmentId: ref.environmentId,
    text: readComposerDraft(composerDraftKey(ref)).text,
    target:
      projectId === undefined
        ? { kind: "existing", threadId: ref.threadId }
        : { kind: "new", projectId },
    settings: config?.settings.magicComposer,
  });
}

/** The Usage screen's throttled limits refresh, so the bars are current as the sheet opens. */
function refreshPickerLimits(environmentId: EnvironmentId): void {
  const presentation = appAtomRegistry.get(
    environmentPresentations.presentationAtom(environmentId),
  );
  if (presentation?.connection.phase !== "connected") return;
  void refreshEnvironmentLimits(appAtomRegistry, environmentId, { automatic: true });
}

function presentModelSheet(target: PickerTarget): void {
  // A scheduled task's draft has no composer text to rank models for.
  const magicRequest = isDraftTarget(target) ? null : composerMagicRequest(target);
  appAtomRegistry.set(targetAtom, target);
  appAtomRegistry.set(queryAtom, "");
  appAtomRegistry.set(railAtom, null);
  appAtomRegistry.set(expandedLegacyAtom, new Set<string>());
  appAtomRegistry.set(pendingAtom, null);
  appAtomRegistry.set(searchInBarAtom, readIOSChromePosture() === "duo-folded");
  appAtomRegistry.set(openedAtAtom, Date.now());
  appAtomRegistry.set(magicRequestAtom, magicRequest);
  appAtomRegistry.set(
    magicLandsAtom,
    magicRequest !== null && readMagicRankingReady(magicRequest.key),
  );
  appAtomRegistry.set(magicHeldAtom, null);
  scrollBaseline = null;
  closeInfo();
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
    mNow(msg("Model")),
    mNow(msg("Find a model")),
    (text) => {
      closeInfo();
      appAtomRegistry.set(queryAtom, text);
    },
    () => {
      closeInfo();
      appAtomRegistry.set(queryAtom, "");
    },
    confirmModelSheet,
  );
  // Neither holds the sheet up: it shows what it has and fills in as the answers land.
  if (magicRequest !== null) requestMagicRanking(magicRequest);
  refreshPickerLimits(target.environmentId);
}

/** Opens the native model sheet for `ref`. Its React root is created once and reused. */
export function openModelPicker(ref: ThreadRef): void {
  presentModelSheet(ref);
}

/** Opens the native model sheet for an external draft (e.g. a scheduled task). */
export function openModelPickerForDraft(target: Omit<DraftModelPickerTarget, "kind">): void {
  presentModelSheet({ ...target, kind: "draft" });
}
