import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { connectionCatalogDisplayUrl } from "@t3tools/client-runtime/connection";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  configuredSecretSources,
  secretRequestReference,
} from "@t3tools/client-runtime/secret-request";
import {
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { speechLanguageLabel } from "@t3tools/client-runtime/speech-model-search";
import { hasFeatureFlag } from "@t3tools/client-runtime/state/server";
import {
  AuthFilesystemReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  CLOUD_SPEECH_LABELS,
  CloudSpeechApiKey,
  CloudSpeechProvider,
  isSecretReference,
  type EnvironmentId,
  type EnvironmentSpeechModel,
  type SecretProviderId,
  type SettingsSecretValue,
  type SpeechBenchmarkTier,
} from "@t3tools/contracts";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { chooseSetupSpeechModel, speechModelDownloadPercent } from "@t3tools/shared/speech";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { msg, part, plural, type Msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { Platform } from "nitro-ui-core";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useLocale, useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import { environmentPresentations } from "../../state/environments.ts";
import {
  preferencesAtom,
  preferencesLoadedAtom,
  readPreferences,
  savePreferences,
} from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/server.ts";
import {
  cancelVoiceModelDownload,
  chooseVoiceDestination,
  cloudVoiceConnectionAtom,
  cloudVoiceKeysAtom,
  getNativeVoice,
  installVoiceModel,
  removeVoiceModel,
  selectVoiceModel,
  setCloudVoiceKey,
  unloadVoiceModel,
  voiceBenchmarksAtom,
  voiceConnectionAtom,
  voiceGrantAtom,
  voiceModelsAtom,
  voiceStatusAtom,
} from "../../state/voice.ts";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SwipeActions } from "../../ui/SwipeActions.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, chooseOption, confirmAlert, promptSecret } from "../../ui/uikit.ts";
import { StudioSettingsRow } from "../studio/StudioSettingsRow.tsx";
import {
  isMicrophoneDevice,
  type MicrophoneEntry,
  type MicrophoneKind,
  microphoneEntryKey,
  rememberMicrophones,
} from "../voice/microphonePriority.ts";
import { deviceMicrophoneOrder } from "../voice/voiceSession.ts";
import {
  ActionRow,
  ChoiceRow,
  ConfirmRow,
  Note,
  SETTINGS_SECTION_GAP,
  SettingsPage,
  TextBlock,
  ToggleRow,
} from "./controls.tsx";

const isDownloading = (model: EnvironmentSpeechModel) =>
  model.state === "downloading" || model.state === "verifying";

const isApiKey = Schema.is(CloudSpeechApiKey);

const MICROPHONE_KINDS: Record<
  MicrophoneKind,
  {
    readonly label: string | Msg;
    readonly row: string;
    readonly rowDescription: string;
    readonly icon: string;
  }
> = {
  wired: {
    label: msg({ context: "microphone connection type" })`Wired`,
    row: msg("Other wired"),
    rowDescription: msg("Headsets and USB microphones not listed here"),
    icon: "cable.connector",
  },
  bluetooth: {
    label: msg("Bluetooth"),
    row: msg("Other Bluetooth"),
    rowDescription:
      Platform.OS === "android"
        ? msg("Earbuds, headsets, and cars, including Android Auto, not listed here")
        : msg("AirPods, headsets, and cars not listed here"),
    icon: "headphones",
  },
  builtIn: {
    label: msg({ context: "microphone connection type" })`Built-in`,
    row: msg("Built-in microphone"),
    rowDescription: msg("The microphone on this device"),
    icon: "iphone",
  },
  carPlay: {
    label: "CarPlay",
    row: "CarPlay",
    rowDescription: msg("The car’s microphone"),
    icon: "car",
  },
};

function readMicPermission(): string {
  try {
    return getNativeVoice().microphonePermission();
  } catch {
    return "undetermined";
  }
}

async function saveVoiceDestination(
  environmentId: EnvironmentId | null,
  m: ReturnType<typeof useMessages>,
) {
  try {
    await chooseVoiceDestination(environmentId);
  } catch {
    alert(
      m(msg("Could not save transcription choice")),
      m(
        msg(
          "Dictation on an environment is off for this session. Save again before closing the app, or your previous choice may return when it restarts.",
        ),
      ),
    );
  }
}

function EnvironmentDestinationRow(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly displayUrl: string | null;
  readonly connected: boolean;
  readonly selected: boolean;
}) {
  const m = useMessages();
  const usable = useAtomValue(voiceConnectionAtom(props.environmentId)) !== null;

  return (
    <ChoiceRow
      title={props.label}
      selected={props.selected}
      disabled={!usable}
      description={
        !props.connected
          ? m(msg("Not connected"))
          : !usable
            ? m(msg("Transcription unavailable"))
            : (props.displayUrl ?? m(msg("Send finished recordings to this environment.")))
      }
      onPress={() => {
        if (props.selected) return;
        void confirmAlert({
          title: m(msg`Send microphone audio to ${{ environment: props.label }}?`),
          message: [m(msg("Send finished recordings to this environment.")), props.displayUrl]
            .filter(Boolean)
            .join("\n"),
          confirmTitle: m(msg("Use environment")),
        }).then((confirmed) => {
          if (confirmed) void saveVoiceDestination(props.environmentId, m);
        });
      }}
    />
  );
}

function LocalModelMethodRow(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly onOpenModels: () => void;
}) {
  const m = useMessages();
  const connection = useAtomValue(voiceConnectionAtom(props.environmentId));
  const status = AsyncResult.getOrElse(
    useAtomValue(voiceStatusAtom(props.environmentId)),
    () => null,
  );
  const models =
    AsyncResult.getOrElse(useAtomValue(voiceModelsAtom(props.environmentId)), () => null)?.models ??
    [];
  const canManage = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);

  if (!connection || !status || !status.supported) {
    return (
      <ChoiceRow
        title={m(msg("Local model"))}
        description={
          !connection
            ? m(msg("Not available on this environment"))
            : status?.supported === false
              ? status.reason
              : m(msg("Checking…"))
        }
        selected={false}
        disabled
        onPress={() => {}}
      />
    );
  }

  const active = status.state === "missing-model" ? null : status;
  const pending = models.find(isDownloading);
  const description = pending
    ? pending.state === "verifying"
      ? m(msg`Verifying ${{ model: pending.name }}…`)
      : m(
          msg`Downloading ${{ model: pending.name }} · ${{ percent: speechModelDownloadPercent(pending.downloaded ?? 0, pending.size) }}%`,
        )
    : active
      ? m(msg`Local model · ${{ size: formatBytes(active.size) }}`)
      : canManage
        ? m(msg("No model installed · Choose one to download"))
        : m(
            msg`No model installed · Add one using ${{ product: "T3 Code" }} on ${{ environment: props.label }}`,
          );

  return (
    <GroupedRow
      icon="waveform"
      title={active?.model ?? m(msg("Local model"))}
      subtitle={description}
      chevron
      onPress={props.onOpenModels}
    />
  );
}

/** Frees the environment's loaded model on demand; it stays installed and reloads on next use. */
function ModelMemorySection(props: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const focused = useIsFocused();
  const connection = useAtomValue(voiceConnectionAtom(props.environmentId));
  const statusAtom = voiceStatusAtom(props.environmentId);
  const statusResult = useAtomValue(statusAtom);
  const status = AsyncResult.getOrElse(statusResult, () => null);
  const refreshStatus = useAtomRefresh(statusAtom);
  const models =
    AsyncResult.getOrElse(useAtomValue(voiceModelsAtom(props.environmentId)), () => null)?.models ??
    [];
  const canManage = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const [busy, setBusy] = useState(false);
  const disabled = !canManage || busy || models.some(isDownloading);
  const loadState = status?.supported ? status.modelLoadState : undefined;
  const tracked = status?.supported === true && status.modelLoadState !== undefined;

  // The environment changes model memory on its own (idle unload, dictation), so poll while
  // shown, one request at a time: refreshing cancels a pending one.
  useEffect(() => {
    if (!tracked || disabled || !focused || statusResult.waiting) return;
    const timer = setTimeout(refreshStatus, 1_000);
    return () => clearTimeout(timer);
  }, [tracked, disabled, focused, statusResult.waiting, refreshStatus]);

  if (connection === null || !tracked) return null;

  const unload = async () => {
    if (disabled) return;
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, unloadVoiceModel, connection);
    setBusy(false);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      alert(
        m(msg("Could not unload the model")),
        failure instanceof Error
          ? (errorDisplayMessage(failure) ?? failure.message)
          : String(failure),
      );
    }
    refreshStatus();
  };

  return (
    <GroupedSection
      title={m(msg("Model memory"))}
      footer={
        loadState === "busy"
          ? m(msg("The speech engine is busy."))
          : loadState === "unloaded"
            ? m(msg("No speech model is loaded."))
            : m(msg("The model reloads the next time you transcribe."))
      }
    >
      <ActionRow
        icon="brain"
        title={m(msg("Unload now"))}
        busy={busy}
        disabled={disabled || loadState !== "loaded"}
        onPress={() => void unload()}
      />
    </GroupedSection>
  );
}

function MicrophoneOrderRow(props: {
  readonly entry: MicrophoneEntry;
  readonly position: number;
  readonly count: number;
  readonly onMove: (steps: number) => void;
  readonly onForget: (() => void) | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  const kind = MICROPHONE_KINDS[props.entry.kind];
  const title = isMicrophoneDevice(props.entry) ? props.entry.name : m(kind.row);
  const subtitle = isMicrophoneDevice(props.entry) ? m(kind.label) : m(kind.rowDescription);
  const canUp = props.position > 1;
  const canDown = props.position < props.count;

  const openActions = () => {
    const actions: Array<{ readonly title: string; readonly run: () => void }> = [];
    if (canUp) actions.push({ title: m(msg("Move up")), run: () => props.onMove(-1) });
    if (canDown) actions.push({ title: m(msg("Move down")), run: () => props.onMove(1) });
    if (props.onForget) {
      actions.push({
        title: m(msg({ context: "verb, forget a microphone" })`Forget`),
        run: props.onForget,
      });
    }
    if (actions.length === 0) return;
    void chooseOption(
      title,
      actions.map((action) => ({ title: action.title, selected: false })),
    ).then((index) => {
      actions[index]?.run();
    });
  };

  const row = (
    <GroupedRow
      icon={kind.icon}
      title={title}
      subtitle={subtitle}
      detail={`#${props.position}`}
      onPress={openActions}
    />
  );

  if (!props.onForget) return row;
  const forgetLabel = m(msg({ context: "verb, forget a microphone" })`Forget`);
  return (
    <SwipeActions
      actions={[
        {
          id: "forget",
          title: forgetLabel,
          accessibilityLabel: m(msg`Forget ${{ title }}`),
          systemImage: "trash",
          tone: "danger",
        },
      ]}
      resetKey={microphoneEntryKey(props.entry)}
      background={theme.groupedCard}
      onAction={(id) => {
        if (id === "forget") props.onForget?.();
      }}
    >
      {row}
    </SwipeActions>
  );
}

/** The device's language, which the recommended model must transcribe. */
const deviceSpeechLanguage = () =>
  new Intl.DateTimeFormat().resolvedOptions().locale.split("-")[0]!.toLowerCase();

/** What the environment's local model will do now, with the one step it needs next. */
function EnvironmentVoiceStatus(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly onOpenModels: () => void;
}) {
  const m = useMessages();
  const locale = useLocale();
  const connection = useAtomValue(voiceConnectionAtom(props.environmentId));
  const statusAtom = voiceStatusAtom(props.environmentId);
  const status = AsyncResult.getOrElse(useAtomValue(statusAtom), () => null);
  const refreshStatus = useAtomRefresh(statusAtom);
  const modelsAtom = voiceModelsAtom(props.environmentId);
  const models = AsyncResult.getOrElse(useAtomValue(modelsAtom), () => null)?.models ?? [];
  const refreshModels = useAtomRefresh(modelsAtom);
  const canManage = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const [requested, setRequested] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = models.find((model) => isDownloading(model) || model.id === requested);
  const polling = pending !== undefined || requested !== null;

  // The environment reports download progress only when asked, so poll while one runs.
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(refreshModels, 1_000);
    return () => clearInterval(timer);
  }, [polling, refreshModels]);

  if (!connection || !status || !status.supported) {
    return (
      <GroupedRow
        icon="waveform"
        title={m(msg("Local model"))}
        subtitle={
          !connection
            ? m(msg("Not available on this environment"))
            : status?.supported === false
              ? status.reason
              : m(msg("Checking…"))
        }
      />
    );
  }

  const run = async <A, E>(
    command: AtomCommand<
      { readonly prepared: NonNullable<typeof connection>; readonly modelId: string },
      A,
      E
    >,
    modelId: string,
  ) => {
    setRequested(modelId);
    setError(null);
    const result = await runAtomCommand(appAtomRegistry, command, {
      prepared: connection,
      modelId,
    });
    setRequested(null);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error
          ? (errorDisplayMessage(failure) ?? failure.message)
          : String(failure),
      );
    }
    refreshModels();
    refreshStatus();
  };

  const errorNote = error === null ? null : <TextBlock tone="danger" lines={[error]} />;
  if (pending) {
    return (
      <>
        <GroupedRow
          icon="waveform"
          title={pending.name}
          subtitle={
            pending.state === "verifying"
              ? m(msg`Verifying ${{ model: pending.name }}…`)
              : m(
                  msg`Downloading ${{ model: pending.name }} · ${{ percent: speechModelDownloadPercent(pending.downloaded ?? 0, pending.size) }}%`,
                )
          }
        />
        {isDownloading(pending) ? (
          <ActionRow
            icon="xmark.circle"
            title={m(msg("Cancel download"))}
            disabled={!canManage}
            onPress={() => void run(cancelVoiceModelDownload, pending.id)}
          />
        ) : null}
        {errorNote}
      </>
    );
  }
  // The polled list sees a model chosen elsewhere before the status is asked again.
  const active =
    models.find((model) => model.active && model.state === "installed")?.name ??
    (status.state !== "missing-model" ? status.model : undefined);
  if (active !== undefined) {
    return (
      <GroupedRow
        icon="waveform"
        title={active}
        subtitle={m(msg`Ready on ${{ environment: props.label }}`)}
        chevron
        onPress={props.onOpenModels}
      />
    );
  }
  if (!canManage) {
    return (
      <GroupedRow
        icon="waveform"
        title={m(msg("Local model"))}
        subtitle={m(
          msg`No model installed · Add one using ${{ product: "T3 Code" }} on ${{ environment: props.label }}`,
        )}
      />
    );
  }
  return (
    <>
      <RecommendedModelRows
        environmentId={props.environmentId}
        selectedModelId={status.modelId}
        benchmarkTier={status.benchmarkTier}
        locale={locale}
        disabled={requested !== null}
        // One install at a time; Cancel still has to get through while it runs.
        onDownload={(modelId) => {
          if (requested === null) void run(installVoiceModel, modelId);
        }}
        onOpenModels={props.onOpenModels}
      />
      {errorNote}
    </>
  );
}

/** Offers the model the device language needs, so setup takes one tap. */
function RecommendedModelRows(props: {
  readonly environmentId: EnvironmentId;
  readonly selectedModelId: string;
  readonly benchmarkTier: SpeechBenchmarkTier;
  readonly locale: string;
  readonly disabled: boolean;
  readonly onDownload: (modelId: string) => void;
  readonly onOpenModels: () => void;
}) {
  const m = useMessages();
  const catalog = AsyncResult.getOrElse(
    useAtomValue(voiceBenchmarksAtom(props.environmentId)),
    () => null,
  );
  const language = deviceSpeechLanguage();
  const choice = catalog
    ? chooseSetupSpeechModel(catalog.models, {
        selectedModelId: props.selectedModelId,
        intent: "auto",
        preferred: [language],
        benchmarkTier: props.benchmarkTier,
      })
    : undefined;
  if (!choice) {
    return (
      <GroupedRow
        icon="waveform"
        title={m(msg("Local model"))}
        subtitle={m(msg("No model installed · Choose one to download"))}
        chevron
        onPress={props.onOpenModels}
      />
    );
  }
  const size = formatBytes(choice.model.size);
  return (
    <>
      <GroupedRow
        icon="waveform"
        title={choice.model.name}
        subtitle={
          choice.language
            ? m(
                msg`Recommended for ${{ language: speechLanguageLabel(choice.language, props.locale) }} · ${{ size }}`,
              )
            : size
        }
      />
      <ConfirmRow
        icon="arrow.down.circle"
        title={m(msg({ context: "verb" })`Download`)}
        confirmTitle={m(msg`Download ${{ size }} and use it for transcription?`)}
        disabled={props.disabled}
        onConfirm={() => props.onDownload(choice.model.id)}
      />
    </>
  );
}

function EnvironmentMethodSections(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly cloudCapable: boolean;
  readonly onOpenModels: () => void;
  readonly onOpenCloud: () => void;
}) {
  const m = useMessages();
  const cloudUsable = useAtomValue(cloudVoiceConnectionAtom(props.environmentId)) !== null;

  // SettingsPage spaces only its own blocks, and this component is one block.
  return (
    <View layout={{ gap: SETTINGS_SECTION_GAP }}>
      <GroupedSection title={m(msg("Models"))}>
        <LocalModelMethodRow
          environmentId={props.environmentId}
          label={props.label}
          onOpenModels={props.onOpenModels}
        />
      </GroupedSection>
      <ModelMemorySection environmentId={props.environmentId} />
      {props.cloudCapable ? (
        <GroupedSection title={m(msg("Cloud provider"))}>
          <GroupedRow
            icon="cloud"
            title={m(msg("Cloud provider"))}
            subtitle={cloudUsable ? m(msg("API key")) : m(msg("Not connected"))}
            chevron={cloudUsable}
            onPress={cloudUsable ? props.onOpenCloud : undefined}
          />
        </GroupedSection>
      ) : null}
    </View>
  );
}

function useGrantEnvironment() {
  const presentations = [...useAtomValue(environmentPresentations.presentationsAtom).values()];
  const grant = useAtomValue(voiceGrantAtom);
  const grantEnvironment = grant
    ? presentations.find(
        (entry) => entry.entry.target.environmentId === grant.destination.environmentId,
      )
    : undefined;
  return { presentations, grant, grantEnvironment };
}

const OUTPUT_LABEL = msg({ context: "settings section, what dictation produces" })`Output`;

export function VoiceScreen() {
  const m = useMessages();
  const dictationEnabled = useAtomValue(preferencesAtom, (prefs) => prefs.dictationEnabled);
  const rawAudioEnabled = useAtomValue(preferencesAtom, (prefs) => prefs.rawAudioEnabled);
  const preferencesLoaded = useAtomValue(preferencesLoadedAtom);
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const { presentations, grant, grantEnvironment } = useGrantEnvironment();
  const [permission, setPermission] = useState(readMicPermission);
  const floatingDictation =
    Platform.OS === "android" && getNativeVoice().supportsFloatingDictation();
  const studioEnvironment =
    grantEnvironment ?? presentations.find((entry) => entry.connection.phase === "connected");
  const grantEnvironmentId = grantEnvironment?.entry.target.environmentId ?? null;
  const grantLabel = grantEnvironment?.entry.target.label ?? "";

  async function saveToggle(key: "dictationEnabled" | "rawAudioEnabled", value: boolean) {
    try {
      await savePreferences({ [key]: value });
    } catch {
      if (readPreferences()[key] !== value) return;
      const retry = await confirmAlert({
        title: m(msg("Could not save settings")),
        message: key === "dictationEnabled" ? m(msg("Enable dictation")) : m(OUTPUT_LABEL),
        confirmTitle: m(msg("Retry")),
      });
      if (retry && readPreferences()[key] === value) void saveToggle(key, value);
    }
  }

  return (
    <SettingsPage>
      <GroupedSection title={m(msg("Dictation"))}>
        <ToggleRow
          title={m(msg("Enable dictation"))}
          value={dictationEnabled}
          disabled={!preferencesLoaded}
          onChange={(value) => void saveToggle("dictationEnabled", value)}
        />
        {permission === "undetermined" || permission === "denied" ? (
          <GroupedRow
            icon="mic"
            title={
              permission === "undetermined"
                ? m(msg("Allow microphone access"))
                : m(msg("Open Settings"))
            }
            subtitle={
              permission === "undetermined"
                ? m(msg("Allow microphone access to record and to see your microphones."))
                : m(
                    msg`Turn on microphone access for ${{ product: "T3 Code" }} in Settings to use voice input.`,
                  )
            }
            onPress={() => {
              if (permission === "undetermined") {
                void getNativeVoice()
                  .requestMicrophonePermission()
                  .then(() => setPermission(readMicPermission()));
              } else {
                t3Platform().openAppSettings();
              }
            }}
          />
        ) : null}
        <GroupedRow
          title={m(OUTPUT_LABEL)}
        />
        <ChoiceRow
          title={m(msg("Text"))}
          description={m(msg("Transcribe speech into your message."))}
          selected={rawAudioEnabled !== true}
          disabled={!preferencesLoaded}
          onPress={() => void saveToggle("rawAudioEnabled", false)}
        />
        <ChoiceRow
          title={m(msg("Audio recording"))}
          description={m(
            msg(
              "Send the recording to supported models. The transcript stays on this device unless you edit it.",
            ),
          )}
          selected={rawAudioEnabled === true}
          disabled={!preferencesLoaded}
          onPress={() => void saveToggle("rawAudioEnabled", true)}
        />
      </GroupedSection>
      <GroupedSection title={m(msg("Transcription"))}>
        <GroupedRow title={m(msg("Transcribe on"))} />
        <ChoiceRow
          title={m(msg("Off"))}
          selected={grant === null}
          onPress={() => void saveVoiceDestination(null, m)}
        />
        {presentations.map((env) => {
          const envId = env.entry.target.environmentId;
          const displayUrl = connectionCatalogDisplayUrl(env.entry);
          return (
            <EnvironmentDestinationRow
              key={envId}
              environmentId={envId}
              label={env.entry.target.label}
              displayUrl={displayUrl}
              connected={env.connection.phase === "connected"}
              selected={grant?.destination.environmentId === envId}
            />
          );
        })}
        {grant !== null && grantEnvironment === undefined ? (
          <ChoiceRow
            title={m(msg("Previously selected environment"))}
            description={m(msg("No longer paired"))}
            selected
            disabled
            onPress={() => {}}
          />
        ) : null}
        {grantEnvironmentId === null ? null : (
          <EnvironmentVoiceStatus
            key={grantEnvironmentId}
            environmentId={grantEnvironmentId}
            label={grantLabel}
            onOpenModels={() =>
              navigation.push("VoiceModels", { environmentId: grantEnvironmentId })
            }
          />
        )}
      </GroupedSection>
      <GroupedSection title={m(msg("Pipeline"))}>
        <StudioSettingsRow
          feature="dictation"
          environmentId={studioEnvironment?.entry.target.environmentId}
          title={m(msg("Dictation pipeline"))}
        />
      </GroupedSection>
      <GroupedSection
        title={m(msg("Shortcuts"))}
        footer={
          floatingDictation
            ? m(
                msg(
                  "Enable T3 Dictation in the keyboard list. In a text field, switch keyboards to T3 Dictation and tap the floating microphone. Live pipelines show words as you speak.",
                ),
              )
            : undefined
        }
      >
        {floatingDictation ? (
          <ActionRow
            icon="keyboard"
            title={m(msg("Dictate in other apps"))}
            onPress={() => getNativeVoice().openDictationSettings()}
          />
        ) : null}
        <GroupedRow
          icon="mic"
          title={m(msg("Quick dictation"))}
          subtitle={m(msg("Hold New thread or Assistant to dictate a message."))}
        />
      </GroupedSection>
      <GroupedSection>
        <GroupedRow
          icon="slider.horizontal.3"
          title={m(msg("Advanced"))}
          subtitle={m(msg("Models, cloud providers, and microphones"))}
          chevron
          onPress={() => navigation.push("VoiceAdvanced")}
        />
      </GroupedSection>
    </SettingsPage>
  );
}

export function VoiceAdvancedScreen() {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const { presentations, grantEnvironment } = useGrantEnvironment();
  const preferences = useAtomValue(preferencesAtom);
  const [permission] = useState(readMicPermission);
  const [detectingMics, setDetectingMics] = useState(false);
  const entries = deviceMicrophoneOrder(preferences.microphones);

  const moveMicrophone = (key: string, steps: number) => {
    const current = [...deviceMicrophoneOrder(readPreferences().microphones)];
    const from = current.findIndex((entry) => microphoneEntryKey(entry) === key);
    const to = Math.min(current.length - 1, Math.max(0, from + steps));
    if (from === -1 || from === to) return;
    const [moved] = current.splice(from, 1);
    current.splice(to, 0, moved!);
    void savePreferences({ microphones: current });
  };

  const forgetMicrophone = (key: string) => {
    const next = deviceMicrophoneOrder(readPreferences().microphones).filter(
      (entry) => microphoneEntryKey(entry) !== key,
    );
    void savePreferences({ microphones: next });
  };

  const detectMicrophones = async () => {
    if (detectingMics) return;
    setDetectingMics(true);
    try {
      const voice = getNativeVoice();
      await voice.configureRecordingSession(true);
      const inputs = voice.availableInputs();
      await voice.releaseRecording();
      const current = deviceMicrophoneOrder(readPreferences().microphones);
      const updated = rememberMicrophones(current, inputs);
      if (updated !== current) {
        await savePreferences({ microphones: updated });
      }
    } catch {
      // Ignore probe failures on devices/simulators without audio hardware.
    } finally {
      setDetectingMics(false);
    }
  };

  const grantEnvironmentId = grantEnvironment?.entry.target.environmentId ?? null;
  const grantCloudCapable =
    grantEnvironment?.serverConfig?.environment.capabilities.cloudVoiceTranscription === true;

  return (
    <SettingsPage lazy>
      {grantEnvironment !== undefined && grantEnvironmentId !== null ? (
        <EnvironmentMethodSections
          environmentId={grantEnvironmentId}
          label={grantEnvironment.entry.target.label}
          cloudCapable={grantCloudCapable}
          onOpenModels={() => navigation.push("VoiceModels", { environmentId: grantEnvironmentId })}
          onOpenCloud={() => navigation.push("CloudVoice", { environmentId: grantEnvironmentId })}
        />
      ) : presentations.length > 0 ? (
        <Note>
          {m(
            msg(
              "Choose an environment under Transcribe on to manage its models and cloud provider.",
            ),
          )}
        </Note>
      ) : null}

      <GroupedSection
        title={m(msg("Microphones"))}
        footer={m(
          msg(
            "Voice input uses the first connected microphone in this list. Tap a row to reorder it. A wired or Bluetooth microphone is added by name when detected or used; swipe left on a named microphone to forget it.",
          ),
        )}
      >
        {entries.map((entry, index) => {
          const key = microphoneEntryKey(entry);
          return (
            <MicrophoneOrderRow
              key={key}
              entry={entry}
              position={index + 1}
              count={entries.length}
              onMove={(steps) => moveMicrophone(key, steps)}
              onForget={isMicrophoneDevice(entry) ? () => forgetMicrophone(key) : undefined}
            />
          );
        })}
        {permission === "granted" ? (
          <ActionRow
            icon="arrow.clockwise"
            title={m(msg("Detect connected microphones"))}
            busy={detectingMics}
            onPress={() => void detectMicrophones()}
          />
        ) : null}
      </GroupedSection>
    </SettingsPage>
  );
}

export function CloudVoiceScreen() {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const { environmentId } = useRoute().params as SettingsRoutes["CloudVoice"];
  const presentation = useAtomValue(environmentPresentations.presentationAtom(environmentId));
  const connection = useAtomValue(cloudVoiceConnectionAtom(environmentId));
  const keysAtom = cloudVoiceKeysAtom(environmentId);
  const keysResult = useAtomValue(keysAtom);
  const reloadKeys = useAtomRefresh(keysAtom);
  const canManage = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canUseReferences = useEnvironmentScope(environmentId, AuthProvidersManageScope);

  const [editing, setEditing] = useState<CloudSpeechProvider | null>(null);
  const [draft, setDraft] = useState("");
  const [sourceId, setSourceId] = useState<SecretProviderId | null>(null);
  const [saving, setSaving] = useState(false);

  const envLabel = presentation?.entry.target.label ?? String(environmentId);
  const serverConfig = presentation?.serverConfig ?? null;
  const sources =
    canUseReferences &&
    hasFeatureFlag(serverConfig, "secretProviders") &&
    serverConfig?.secretReferences
      ? configuredSecretSources(serverConfig.settings.secretProviders, m)
      : [];
  const source = sources.find((candidate) => candidate.id === sourceId);
  const credential =
    sourceId !== null
      ? source && secretRequestReference(source, draft)
      : isApiKey(draft.trim())
        ? draft.trim()
        : undefined;
  const beginEdit = (provider: CloudSpeechProvider) => {
    const stored = serverConfig?.settings.cloudSpeechCredentials?.[provider];
    const ref =
      isSecretReference(stored) && sources.some((candidate) => candidate.id === stored.provider)
        ? stored
        : null;
    setSourceId(ref?.provider ?? null);
    setDraft(ref?.reference ?? "");
    setEditing(provider);
  };

  const changeKey = async (provider: CloudSpeechProvider, value: SettingsSecretValue | null) => {
    if (!connection || !canManage || saving) return;
    setSaving(true);
    const result = await runAtomCommand(appAtomRegistry, setCloudVoiceKey, {
      prepared: connection,
      provider,
      value,
    });
    setSaving(false);
    if (result._tag === "Failure") {
      alert(
        m(msg("Could not update the API key")),
        m(msg("Check the environment connection and your settings permissions.")),
      );
      return;
    }
    reloadKeys();
    navigation.goBack();
  };

  if (!AsyncResult.isSuccess(keysResult) || !keysResult.value || !connection) {
    return (
      <SettingsPage lazy>
        <GroupedSection>
          <ActionRow
            icon="arrow.clockwise"
            title={
              !connection
                ? m(msg("Environment not connected"))
                : keysResult._tag === "Failure"
                  ? m(msg("Could not load keys · Retry"))
                  : m(msg("Checking API keys…"))
            }
            disabled={!connection || keysResult._tag !== "Failure"}
            onPress={reloadKeys}
          />
        </GroupedSection>
      </SettingsPage>
    );
  }

  const saved = keysResult.value;
  if (editing === null) {
    return (
      <SettingsPage lazy>
        <GroupedSection title={m(msg("API key"))}>
          {CloudSpeechProvider.literals.map((provider) => {
            const label = CLOUD_SPEECH_LABELS[provider];
            const key = saved[provider];
            const editable = key !== undefined && canManage && !saving;
            return (
              <GroupedRow
                key={provider}
                icon="key"
                title={label}
                subtitle={
                  key === undefined
                    ? m(msg("Update the environment to use this provider"))
                    : key
                      ? m(msg("API key saved"))
                      : canManage
                        ? m(msg("Add an API key to use this provider"))
                        : m(msg("Ask an environment administrator to add an API key"))
                }
                disabled={!editable}
                chevron={editable}
                onPress={editable ? () => beginEdit(provider) : undefined}
              />
            );
          })}
        </GroupedSection>
      </SettingsPage>
    );
  }

  const provider = editing;
  const label = CLOUD_SPEECH_LABELS[provider];
  const key = saved[provider];
  const keyFooter =
    draft && !credential
      ? (source?.invalidReferenceMessage ?? m(msg("Enter a valid API key.")))
      : m(msg`Anyone with dictation access to ${{ environment: envLabel }} can bill this key.`);

  return (
    <SettingsPage lazy>
      {canManage ? (
        <GroupedSection title={m(msg("API key"))} footer={keyFooter}>
          {sources.length > 0 ? (
            <View
              layout={{
                flexDirection: "row",
                flexWrap: "wrap",
                gap: 8,
                paddingLeft: 16,
                paddingRight: 16,
                paddingTop: 10,
                paddingBottom: 4,
              }}
            >
              <Pressable
                onPress={() => {
                  setDraft("");
                  setSourceId(null);
                }}
                layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 5, paddingBottom: 5 }}
                style={{
                  background: sourceId === null ? theme.primary : theme.screen,
                  cornerRadius: 12,
                }}
              >
                <Text
                  fontSize={13}
                  color={sourceId === null ? theme.primaryForeground : theme.muted}
                >
                  {m(msg({ context: "enter the secret value directly" })`Value`)}
                </Text>
              </Pressable>
              {sources.map((candidate) => (
                <Pressable
                  key={candidate.id}
                  onPress={() => {
                    setDraft("");
                    setSourceId(candidate.id);
                  }}
                  layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 5, paddingBottom: 5 }}
                  style={{
                    background: sourceId === candidate.id ? theme.primary : theme.screen,
                    cornerRadius: 12,
                  }}
                >
                  <Text
                    fontSize={13}
                    color={sourceId === candidate.id ? theme.primaryForeground : theme.muted}
                  >
                    {candidate.label}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          {sourceId === null ? (
            <ActionRow
              icon="key"
              title={
                draft.trim().length > 0
                  ? m(msg("API key entered · Tap to edit"))
                  : key
                    ? m(msg("Replace saved API key"))
                    : m(msg("Enter API key"))
              }
              disabled={saving}
              onPress={() =>
                void promptSecret({
                  title: m(msg`${{ provider: label }} API key`),
                  message: keyFooter,
                  placeholder: m(msg("API key")),
                  confirmText: m(msg("Use key")),
                }).then((entered) => {
                  if (entered !== undefined) setDraft(entered);
                })
              }
            />
          ) : (
            <View layout={{ paddingLeft: 16, paddingRight: 16, paddingTop: 6, paddingBottom: 6 }}>
              <TextInput
                key={sourceId}
                defaultValue={draft}
                placeholder={source?.referencePlaceholder ?? m(msg("Secret reference"))}
                onTextChanged={(change) => setDraft(change.text)}
                layout={{ height: 42 }}
              />
            </View>
          )}
        </GroupedSection>
      ) : null}

      {canManage ? (
        <GroupedSection>
          <ActionRow
            icon="checkmark.circle"
            title={m(msg("Save key"))}
            busy={saving}
            disabled={!credential}
            onPress={() => {
              if (credential) void changeKey(provider, credential);
            }}
          />
          {key ? (
            <ConfirmRow
              icon="trash"
              title={m(msg("Remove key from environment"))}
              confirmTitle={m(
                msg`Remove the ${{ provider: label }} key from ${{ environment: envLabel }}?`,
              )}
              destructive
              disabled={saving}
              onConfirm={() => void changeKey(provider, null)}
            />
          ) : null}
        </GroupedSection>
      ) : null}

      <GroupedSection>
        <ActionRow
          icon="chevron.left"
          title={m(msg("Back to providers"))}
          disabled={saving}
          onPress={() => {
            setDraft("");
            setEditing(null);
          }}
        />
      </GroupedSection>
    </SettingsPage>
  );
}

export function VoiceModelsScreen() {
  const m = useMessages();
  const theme = useTheme();
  const { environmentId } = useRoute().params as SettingsRoutes["VoiceModels"];
  const presentation = useAtomValue(environmentPresentations.presentationAtom(environmentId));
  const connection = useAtomValue(voiceConnectionAtom(environmentId));
  const status = AsyncResult.getOrElse(useAtomValue(voiceStatusAtom(environmentId)), () => null);
  const modelsAtom = voiceModelsAtom(environmentId);
  const modelsResult = useAtomValue(modelsAtom);
  const refreshModels = useAtomRefresh(modelsAtom);
  const refreshStatus = useAtomRefresh(voiceStatusAtom(environmentId));
  const canManage = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [requested, setRequested] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const models = AsyncResult.getOrElse(modelsResult, () => null)?.models ?? [];
  const downloading = requested || models.some(isDownloading);

  // The environment reports download progress only when asked, so poll while one runs.
  useEffect(() => {
    if (!downloading) return;
    const timer = setInterval(refreshModels, 1_000);
    return () => clearInterval(timer);
  }, [downloading, refreshModels]);

  const ready = connection !== null && status?.supported === true && canManage;
  const disabled = !ready || busy !== null || downloading;
  const run = async <A, E>(
    action: "download" | "cancel" | "select" | "remove",
    command: AtomCommand<
      { readonly prepared: NonNullable<typeof connection>; readonly modelId: string },
      A,
      E
    >,
    modelId: string,
  ) => {
    if (!ready || busy !== null || (downloading && action !== "cancel")) return false;
    if (action === "download") setRequested(true);
    else setBusy(`${action}:${modelId}`);
    setError(null);
    const result = await runAtomCommand(appAtomRegistry, command, {
      prepared: connection,
      modelId,
    });
    if (action === "download") setRequested(false);
    else setBusy(null);
    if (result._tag === "Failure") {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error
          ? (errorDisplayMessage(failure) ?? failure.message)
          : String(failure),
      );
    }
    refreshModels();
    refreshStatus();
    return result._tag === "Success";
  };

  const deleteLabel = m(msg({ context: "verb" })`Delete`);
  const remove = async (model: EnvironmentSpeechModel) => {
    if (disabled || model.state !== "installed") return false;
    const environment = presentation?.entry.target.label ?? String(environmentId);
    const confirmed = await confirmAlert({
      title: m(msg`Delete ${{ model: model.name }}?`),
      message: !readEnvironmentScope(environmentId, AuthFilesystemReadScope)
        ? m(
            msg`This removes the model from ${{ environment }}. If it’s linked, the original file stays on disk.`,
          )
        : model.linkedFrom
          ? m(
              msg`${{ environment }} will stop using ${{ path: model.linkedFrom }}. The file stays on disk.`,
            )
          : m(
              msg`${{ environment }} will free ${{ size: formatBytes(model.size) }} and need to download it again to use it.`,
            ),
      confirmTitle: deleteLabel,
      destructive: true,
    });
    if (
      !confirmed ||
      appAtomRegistry.get(voiceConnectionAtom(environmentId)) !== connection ||
      !readEnvironmentScope(environmentId, AuthSettingsWriteScope)
    )
      return false;
    return run("remove", removeVoiceModel, model.id);
  };

  if (connection === null) {
    return (
      <SettingsPage lazy>
        <Note>
          {m(
            msg(
              "This environment is not connected, or this connection can't use its voice models.",
            ),
          )}
        </Note>
      </SettingsPage>
    );
  }

  return (
    <SettingsPage lazy>
      {status?.supported === false ? <Note>{status.reason}</Note> : null}
      {canManage ? null : (
        <Note>{m(msg("This connection can't change this environment's settings."))}</Note>
      )}
      <GroupedSection
        {...(modelsResult._tag === "Initial"
          ? { footer: m(msg("Loading models…")) }
          : models.length === 0 && !AsyncResult.isFailure(modelsResult)
            ? { footer: m(msg("This environment has no models to list.")) }
            : {})}
      >
        {AsyncResult.isFailure(modelsResult) && models.length === 0 ? (
          <ActionRow
            icon="arrow.clockwise"
            title={m(msg("Could not load models · Retry"))}
            disabled={modelsResult.waiting}
            onPress={refreshModels}
          />
        ) : null}
        {models.map((model) => {
          const percent =
            model.state === "downloading" || model.state === "verifying"
              ? speechModelDownloadPercent(model.downloaded ?? 0, model.size)
              : null;
          const detail = [
            formatBytes(model.size),
            model.languages.length > 3
              ? m(
                  msg`${plural({ count: model.languages.length }, { one: part`${{ count: model.languages.length }} language`, other: part`${{ count: model.languages.length }} languages` })}`,
                )
              : model.languages.join(", ").toUpperCase(),
            model.recommended ? m(msg("Recommended")) : undefined,
          ]
            .filter(Boolean)
            .join(" · ");
          const row = (
            <View key={model.id}>
              <TextBlock
                title={model.active ? m(msg`${{ model: model.name }} (in use)`) : model.name}
                lines={[
                  model.description,
                  detail,
                  percent === null
                    ? undefined
                    : model.state === "verifying"
                      ? m(msg("Verifying…"))
                      : m(msg`Downloading ${{ percent }}%`),
                ]}
              />
              {model.state === "downloadable" ? (
                <ConfirmRow
                  icon="arrow.down.circle"
                  title={m(msg({ context: "verb" })`Download`)}
                  confirmTitle={m(
                    msg`Download ${{ size: formatBytes(model.size) }} and use it for transcription?`,
                  )}
                  disabled={disabled}
                  onConfirm={() => void run("download", installVoiceModel, model.id)}
                />
              ) : null}
              {isDownloading(model) ? (
                <ActionRow
                  icon="xmark.circle"
                  title={m(msg("Cancel download"))}
                  disabled={!ready || busy !== null}
                  onPress={() => void run("cancel", cancelVoiceModelDownload, model.id)}
                />
              ) : null}
              {model.state === "installed" && !model.active ? (
                <ActionRow
                  icon="checkmark.circle"
                  title={m(msg("Use this model"))}
                  busy={busy === `select:${model.id}`}
                  disabled={disabled}
                  onPress={() => void run("select", selectVoiceModel, model.id)}
                />
              ) : null}
              {model.state === "installed" && canManage ? (
                <GroupedRow
                  icon="trash"
                  title={deleteLabel}
                  tint={theme.danger}
                  disabled={disabled}
                  onPress={() => void remove(model)}
                />
              ) : null}
            </View>
          );
          if (model.state !== "installed" || disabled) return row;
          const action = { id: "delete", title: deleteLabel, systemImage: "trash" };
          return (
            <SwipeActions
              key={model.id}
              resetKey={model.id}
              background={theme.groupedCard}
              actions={[
                {
                  ...action,
                  accessibilityLabel: m(msg`Delete ${{ model: model.name }}`),
                  tone: "danger",
                },
              ]}
              onAction={() => remove(model)}
            >
              <ContextMenu
                items={[{ ...action, destructive: true }]}
                onSelect={() => void remove(model)}
              >
                {row}
              </ContextMenu>
            </SwipeActions>
          );
        })}
      </GroupedSection>
      {error === null ? null : <Note tone="danger">{error}</Note>}
    </SettingsPage>
  );
}
