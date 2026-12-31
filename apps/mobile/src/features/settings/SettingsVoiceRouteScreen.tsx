import { ReadAloudSection } from "./ReadAloudSection";
import { rehearingOf } from "@t3tools/client-runtime/voice-input";
import { type M, msg, useGT, useMessages, type Msg } from "gt-react-native";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from "expo-audio";
import Constants from "expo-constants";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import { useCallback, useState } from "react";
import { Linking, Platform, useWindowDimensions, View } from "react-native";
import Reanimated, { ReduceMotion, useAnimatedStyle, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { type AppSymbolName } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import { makePermissionStatusAtom } from "../../lib/permissionStatusAtom";
import {
  isMicrophoneDevice,
  type MicrophoneEntry,
  type MicrophoneKind,
  microphoneEntryKey,
} from "../../lib/microphonePriority";
import {
  isAndroidAccessibilityEnabled,
  isFloatingDictationBubbleAvailable,
  isFloatingDictationBubbleEnabled,
  isThreadDictationButtonEnabled,
  openAndroidAccessibilitySettings,
  setFloatingDictationBubbleEnabled,
  setThreadDictationButtonEnabled,
} from "../../lib/native/android-control";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import * as Dialog from "../../components/ui/Dialog";
import { useEnvironments, type EnvironmentPresentation } from "../../state/environments";
import {
  chooseVoiceDestination,
  voiceConnectionAtom,
  voiceGrantAtom,
  hasEnvironmentVoiceCapture,
} from "../voice-input/voiceDestination";
import {
  EnvironmentVoiceStatus,
  LocalModelChoice,
  ModelMemorySection,
  VoiceStatusRow,
} from "./VoiceModelSection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ThreadSwipeable } from "../home/thread-swipe-actions";
import { AssistantSettingsSection } from "./AssistantSettingsSection";
import { SettingsDragHandle } from "./components/SettingsDragHandle";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { StudioSettingsRow } from "./components/StudioSettingsRow";
import { hasStudio } from "../studio/openStudio";
import { useDictationPipelines } from "../voice-input/DictationPipelinesList";
import { KeptRecordingsSection } from "../voice-input/KeptRecordingNotice";
import { drawnStepsAtom, localRecordingStepsAtom, runsDrawnSteps } from "../voice-input/phoneSteps";
import { deviceMicrophoneOrder } from "../voice-input/VoiceInputProvider";

type MicrophonePermission = "checking" | "granted" | "ask" | "denied";

function toMicrophonePermission(response: {
  readonly granted: boolean;
  readonly canAskAgain: boolean;
}): MicrophonePermission {
  return response.granted ? "granted" : response.canAskAgain ? "ask" : "denied";
}

const readMicrophonePermission = () =>
  getRecordingPermissionsAsync().then(toMicrophonePermission, (): MicrophonePermission => "ask");

const microphonePermissionAtom = makePermissionStatusAtom<MicrophonePermission>({
  label: "mobile:microphone-permission",
  initial: "checking",
  read: readMicrophonePermission,
});

function useMicrophonePermission() {
  const permission = useAtomValue(microphonePermissionAtom);
  const setPermission = useAtomSet(microphonePermissionAtom);
  const request = () =>
    void requestRecordingPermissionsAsync()
      .then(toMicrophonePermission, readMicrophonePermission)
      .then(setPermission);
  return { permission, request };
}

const KINDS: Record<
  MicrophoneKind,
  {
    readonly label: string | Msg;
    readonly row: string;
    readonly rowDescription: string;
    readonly icon: AppSymbolName;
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

function saveDestination(id: EnvironmentId | null, m: M) {
  try {
    chooseVoiceDestination(id);
  } catch {
    Dialog.alert(
      m(msg("Could not save transcription choice")),
      m(
        msg(
          "Dictation on an environment is off for this session. Save again before closing the app, or your previous choice may return when it restarts.",
        ),
      ),
    );
  }
}

function EnvironmentChoice({
  environment,
  selected,
}: {
  environment: EnvironmentPresentation;
  selected: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const usable = useAtomValue(voiceConnectionAtom(environment.environmentId)) !== null;
  return (
    <ListChoiceRow
      label={environment.label}
      selected={selected}
      disabled={!usable}
      description={
        environment.connection.phase !== "connected"
          ? gt`Not connected`
          : !usable
            ? gt`Transcription unavailable`
            : (environment.displayUrl ?? gt`Send finished recordings to this environment.`)
      }
      separated
      onPress={() => {
        if (selected) return;
        Dialog.confirm({
          title: gt`Send microphone audio to ${{ environment: environment.label }}?`,
          message: gt`Finished recordings will be sent to ${{ destination: environment.displayUrl ?? environment.label }} for transcription. You can switch back to This device at any time.`,
          confirmText: gt`Use environment`,
          onConfirm: () => saveDestination(environment.environmentId, m),
        });
      }}
    />
  );
}

function useGrantEnvironment() {
  const grant = useAtomValue(voiceGrantAtom);
  const { environments, isReady } = useEnvironments();
  const grantEnvironment = grant
    ? environments.find(
        (environment) => environment.environmentId === grant.destination.environmentId,
      )
    : undefined;
  return { grant, environments, isReady, grantEnvironment };
}

export function SettingsVoiceRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const runsPipeline = useAtomValue(drawnStepsAtom) !== null && runsDrawnSteps;
  const correctsOnComputer = rehearingOf(useAtomValue(localRecordingStepsAtom)) !== undefined;
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferencesReady = AsyncResult.isSuccess(preferences) && !preferences.waiting;
  const sendsAudio =
    AsyncResult.isSuccess(preferences) && preferences.value.rawAudioEnabled === true;
  const { grant, environments, isReady, grantEnvironment } = useGrantEnvironment();
  const studioEnvironment =
    grantEnvironment ??
    environments.find((environment) => environment.connection.phase === "connected");
  const insets = useSafeAreaInsets();
  const { permission, request: requestPermission } = useMicrophonePermission();
  const destination = grant?.destination;
  const status = !destination ? (
    <VoiceStatusRow
      label={gt`On-device transcription`}
      description={
        runsPipeline
          ? gt`Runs the dictation pipeline from your studio. The first time, this device downloads its models.`
          : gt`Not available on this device`
      }
    />
  ) : destination.kind === "cloud" ? (
    <VoiceStatusRow
      label={gt`Transcription unavailable`}
      description={gt`Previously selected environment`}
    />
  ) : !hasEnvironmentVoiceCapture || !grantEnvironment ? null : (
    <EnvironmentVoiceStatus
      key={grantEnvironment.environmentId}
      environmentId={grantEnvironment.environmentId}
      label={grantEnvironment.label}
    />
  );

  return (
    <SettingsScreen title={gt`Dictation`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-3 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SettingsSection title={gt`Dictation`}>
          <SettingsSwitchRow
            label={gt`Enable dictation`}
            value={
              !AsyncResult.isSuccess(preferences) || preferences.value.dictationEnabled !== false
            }
            disabled={!preferencesReady}
            onValueChange={(dictationEnabled) => void savePreferences({ dictationEnabled })}
          />
          {permission === "ask" || permission === "denied" ? (
            <ListRow
              icon="mic"
              label={permission === "ask" ? gt`Allow microphone access` : gt`Open Settings`}
              description={
                permission === "ask"
                  ? gt`Allow microphone access to record and to see your microphones.`
                  : gt`Turn on microphone access for ${{ product: "T3 Code" }} in Settings to use voice input.`
              }
              onPress={permission === "ask" ? requestPermission : () => void Linking.openSettings()}
            />
          ) : null}
          {hasEnvironmentVoiceCapture ? (
            <>
              <ListRowLayout
                label={gt({ context: "settings section, what dictation produces" })`Output`}
              />
              <ListChoiceRow
                label={gt`Text`}
                description={gt`Transcribe speech into your message.`}
                selected={!sendsAudio}
                disabled={!preferencesReady}
                onPress={() => void savePreferences({ rawAudioEnabled: false })}
              />
              <ListChoiceRow
                label={gt`Audio recording`}
                description={gt`Send the recording to supported models. The transcript stays on this device unless you edit it.`}
                separated
                selected={sendsAudio}
                disabled={!preferencesReady}
                onPress={() => void savePreferences({ rawAudioEnabled: true })}
              />
            </>
          ) : null}
        </SettingsSection>
        <SettingsSection title={gt`Transcription`}>
          <ListRowLayout label={gt`Transcribe on`} />
          <ListChoiceRow
            label={gt`This device`}
            description={
              correctsOnComputer
                ? gt`Transcribed on this device. Your dictation pipeline also sends the audio to your computer with Hex, to correct the text.`
                : gt`Audio stays on this device and is transcribed here.`
            }
            selected={!grant}
            onPress={() => saveDestination(null, m)}
          />
          {hasEnvironmentVoiceCapture &&
            environments.map((environment) => (
              <EnvironmentChoice
                key={environment.environmentId}
                environment={environment}
                selected={
                  destination?.kind === "environment" &&
                  destination.environmentId === environment.environmentId
                }
              />
            ))}
          {isReady && grant && !grantEnvironment ? (
            <ListChoiceRow
              label={gt`Previously selected environment`}
              description={gt`No longer paired`}
              separated
              selected
              disabled
              onPress={() => {}}
            />
          ) : null}
          {status}
        </SettingsSection>
        {hasStudio() ? (
          <DictationPipelineSection environmentId={studioEnvironment?.environmentId} />
        ) : null}
        <KeptRecordingsSection />
        <SettingsSection title={gt`Shortcuts`}>
          {Platform.OS === "android" ? <FloatingDictationBubbleRows /> : null}
          {Platform.OS === "android" && Number(Platform.Version) >= 33 && appVariant !== "lite" ? (
            <ListRow
              icon="keyboard"
              label={gt`Dictation keyboard`}
              description={gt`Optional keyboard switcher method. Enable ${m(androidDictationKeyboardName(appVariant))} in Android's keyboard list to switch keyboards manually.`}
              onPress={() => void Linking.sendIntent("android.settings.INPUT_METHOD_SETTINGS")}
            />
          ) : null}
          <ListRowLayout
            icon="mic"
            label={gt`Quick dictation`}
            description={gt`Hold New thread or Assistant to dictate a message.`}
          />
        </SettingsSection>
        <AssistantSettingsSection />
        <SettingsSection>
          <ListRow
            icon="slider.horizontal.3"
            label={gt`Advanced`}
            description={gt`Microphones, models, and read aloud`}
            onPress={() => navigation.navigate("SettingsVoiceAdvanced")}
          />
        </SettingsSection>
      </ScrollView>
    </SettingsScreen>
  );
}

const appVariant = Constants.expoConfig?.extra?.appVariant;

function androidDictationKeyboardName(variant: unknown) {
  switch (variant) {
    case "plus":
      return msg("T3 Plus Dictation");
    case "development":
      return msg("T3 Code Dev Dictation");
    case "preview":
      return msg("T3 Code Preview Dictation");
    default:
      return msg("T3 Dictation");
  }
}

/** T3 Plus floating microphone bubble that stays above any active keyboard without switching IMEs. */
function FloatingDictationBubbleRows() {
  const gt = useGT();
  const available = isFloatingDictationBubbleAvailable();
  const [enabled, setEnabled] = useState(isFloatingDictationBubbleEnabled);
  const [threadButton, setThreadButton] = useState(isThreadDictationButtonEnabled);
  const [accessibilityOn, setAccessibilityOn] = useState(isAndroidAccessibilityEnabled);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);

  useFocusEffect(
    useCallback(() => {
      if (!available) return;
      setEnabled(isFloatingDictationBubbleEnabled());
      setThreadButton(isThreadDictationButtonEnabled());
      setAccessibilityOn(isAndroidAccessibilityEnabled());
    }, [available]),
  );

  if (!available) return null;

  return (
    <>
      <SettingsSwitchRow
        label={gt`Floating dictation bubble`}
        subtitle={gt`Float a draggable microphone over your current keyboard in other apps without switching keyboards.`}
        value={enabled}
        onValueChange={(next) => {
          setEnabled(next);
          void setFloatingDictationBubbleEnabled(next)
            .then((saved) => setEnabled(saved))
            .catch(() => setEnabled(isFloatingDictationBubbleEnabled()));
        }}
      />
      <SettingsSwitchRow
        label={gt`Floating button while dictating`}
        subtitle={gt`When a dictation goes on in another app, show a button that stops it.`}
        value={threadButton}
        onValueChange={(next) => {
          setThreadButton(next);
          void setThreadDictationButtonEnabled(next).catch(() =>
            setThreadButton(isThreadDictationButtonEnabled()),
          );
        }}
      />
      <SettingsSwitchRow
        label={gt`Screenshots while dictating`}
        subtitle={gt`Add a camera to the floating button. Tap it for a screenshot, or hold it while you talk about one.`}
        value={
          AsyncResult.isSuccess(preferences) &&
          preferences.value.dictationScreenshotsEnabled !== false
        }
        onValueChange={(next) => void savePreferences({ dictationScreenshotsEnabled: next })}
      />
      {(enabled || threadButton) && !accessibilityOn ? (
        <ListRow
          icon="slider.horizontal.3"
          label={gt`Enable T3Code+ accessibility`}
          description={gt`The floating buttons do not show until this is on. It also inserts text and takes screenshots of other apps.`}
          onPress={openAndroidAccessibilitySettings}
        />
      ) : null}
    </>
  );
}

/** The dictation canvas in use, by name, and the way to it. */
function DictationPipelineSection({ environmentId }: { environmentId: EnvironmentId | undefined }) {
  const gt = useGT();
  const { ways, trouble } = useDictationPipelines().view;
  return (
    <SettingsSection title={gt`Pipeline`}>
      <ListRowLayout
        label={gt`Dictation pipeline`}
        description={
          ways?.find((way) => way.current)?.title ??
          trouble ??
          (ways ? gt`Custom pipeline` : gt`Checking…`)
        }
      />
      <StudioSettingsRow
        feature="dictation"
        environmentId={environmentId}
        label={gt`Open in Studio`}
      />
    </SettingsSection>
  );
}

export function SettingsVoiceAdvancedRouteScreen() {
  const gt = useGT();
  const { grant, grantEnvironment } = useGrantEnvironment();
  const insets = useSafeAreaInsets();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const ready = AsyncResult.isSuccess(preferencesResult) && !preferencesResult.waiting;
  const entries = deviceMicrophoneOrder(
    AsyncResult.isSuccess(preferencesResult) ? preferencesResult.value.microphones : undefined,
  );
  const [drag, setDrag] = useState<{ readonly key: string; readonly translation: number } | null>(
    null,
  );
  const [rowHeight, setRowHeight] = useState(0);
  // Each drop remounts the rows so the new order and the cleared offsets land in one frame.
  const [drops, setDrops] = useState(0);

  // Transforms apply to the stored order, so a device recorded meanwhile is kept.
  const move = (key: string, steps: number) => {
    void savePreferences({
      transform: (current) => {
        const next = [...deviceMicrophoneOrder(current.microphones)];
        const from = next.findIndex((entry) => microphoneEntryKey(entry) === key);
        const to = Math.min(next.length - 1, Math.max(0, from + steps));
        if (from === -1 || from === to) return {};
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved!);
        return { microphones: next };
      },
    });
  };
  const forget = (key: string) => {
    void savePreferences({
      transform: (current) => ({
        microphones: deviceMicrophoneOrder(current.microphones).filter(
          (entry) => microphoneEntryKey(entry) !== key,
        ),
      }),
    });
  };
  const dropSteps = (from: number, translation: number) =>
    rowHeight === 0
      ? 0
      : Math.min(entries.length - 1, Math.max(0, from + Math.round(translation / rowHeight))) -
        from;

  const dragFrom =
    drag === null ? -1 : entries.findIndex((entry) => microphoneEntryKey(entry) === drag.key);
  const dragTo = drag === null ? -1 : dragFrom + dropSteps(dragFrom, drag.translation);

  return (
    <SettingsScreen title={gt`Advanced`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-3 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {hasEnvironmentVoiceCapture &&
        grantEnvironment &&
        grant?.destination.kind === "environment" ? (
          <>
            <SettingsSection title={gt`Models`}>
              <LocalModelChoice
                environmentId={grantEnvironment.environmentId}
                label={grantEnvironment.label}
                hexActive={grantEnvironment.serverConfig?.settings.speechEngine === "hex"}
              />
            </SettingsSection>
            <ModelMemorySection
              environmentId={grantEnvironment.environmentId}
              label={grantEnvironment.label}
            />
          </>
        ) : null}
        <SettingsSection
          title={gt`Microphones`}
          footer={
            Platform.OS === "android"
              ? gt`Voice input uses the first connected microphone in this list. A wired or Bluetooth microphone is added by name the first time you dictate with it connected; until then it falls under Other. Swipe left on a named microphone to forget it. Android may still use a different microphone if the preferred one can’t be routed.`
              : gt`Voice input uses the first connected microphone in this list. A wired or Bluetooth microphone is added by name the first time you dictate with it connected; until then it falls under Other. Swipe left on a named microphone to forget it.`
          }
        >
          {entries.map((entry, index) => {
            const key = microphoneEntryKey(entry);
            const shift =
              dragFrom === -1 || index === dragFrom
                ? 0
                : dragFrom < dragTo && index > dragFrom && index <= dragTo
                  ? -rowHeight
                  : dragFrom > dragTo && index < dragFrom && index >= dragTo
                    ? rowHeight
                    : 0;
            return (
              <MicrophoneRow
                key={`${key}:${drops}`}
                entry={entry}
                position={index + 1}
                count={entries.length}
                reorderable={ready}
                offset={index === dragFrom ? (drag?.translation ?? 0) : shift}
                lifted={index === dragFrom}
                onHeight={setRowHeight}
                onDragStart={() => setDrag({ key, translation: 0 })}
                onDragMove={(translation) => setDrag({ key, translation })}
                onDragEnd={(translation, cancelled) => {
                  setDrag(null);
                  setDrops((count) => count + 1);
                  if (!cancelled) move(key, dropSteps(index, translation));
                }}
                onStep={(direction) => move(key, direction === "up" ? -1 : 1)}
                onForget={isMicrophoneDevice(entry) ? () => forget(key) : undefined}
              />
            );
          })}
        </SettingsSection>
        <ReadAloudSection />
      </ScrollView>
    </SettingsScreen>
  );
}

function MicrophoneRow(props: {
  readonly entry: MicrophoneEntry;
  readonly position: number;
  readonly count: number;
  readonly reorderable: boolean;
  readonly offset: number;
  readonly lifted: boolean;
  readonly onHeight: (height: number) => void;
  readonly onDragStart: () => void;
  readonly onDragMove: (translation: number) => void;
  readonly onDragEnd: (translation: number, cancelled: boolean) => void;
  readonly onStep: (direction: "up" | "down") => void;
  readonly onForget: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { lifted, offset, entry, onForget } = props;
  const kind = KINDS[entry.kind];
  const title = isMicrophoneDevice(entry) ? entry.name : m(kind.row);
  const { width: windowWidth } = useWindowDimensions();
  const style = useAnimatedStyle(() => ({
    transform: [
      {
        translateY: lifted
          ? offset
          : withTiming(offset, { duration: 160, reduceMotion: ReduceMotion.System }),
      },
    ],
    zIndex: lifted ? 1 : 0,
  }));
  const row = (
    // Opaque so the swipe actions stay hidden until the row slides over them.
    <View className="flex-row items-center bg-grouped-card">
      <View
        accessible
        accessibilityLabel={gt`${{ title }}, ${{ kind: m(kind.label) }}, ${{ position: props.position }} of ${{ count: props.count }}`}
        accessibilityActions={
          onForget
            ? [{ name: "forget", label: gt({ context: "verb, forget a microphone" })`Forget` }]
            : undefined
        }
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === "forget") onForget?.();
        }}
        className="min-w-0 flex-1"
      >
        <ListRowLayout
          icon={kind.icon}
          label={title}
          description={isMicrophoneDevice(entry) ? m(kind.label) : m(kind.rowDescription)}
        />
      </View>
      {props.reorderable ? (
        <SettingsDragHandle
          title={title}
          canMoveUp={props.position > 1}
          canMoveDown={props.position < props.count}
          onStart={props.onDragStart}
          onMove={props.onDragMove}
          onEnd={props.onDragEnd}
          onStep={props.onStep}
        />
      ) : null}
    </View>
  );
  return (
    <Reanimated.View
      style={style}
      onLayout={(event) => props.onHeight(event.nativeEvent.layout.height)}
      className={cn(
        props.position > 1 && !lifted && "border-t border-border-subtle",
        lifted && "bg-grouped-card shadow-md",
      )}
    >
      {onForget ? (
        <ThreadSwipeable
          backgroundColor="transparent"
          fullSwipeAction="primary"
          fullSwipeWidth={windowWidth - 40}
          onDelete={onForget}
          primaryAction={{
            accessibilityLabel: gt`Forget ${{ title }}`,
            destructive: true,
            icon: "trash",
            label: gt({ context: "verb, forget a microphone" })`Forget`,
            onPress: onForget,
          }}
          secondaryAction={null}
          threadKey={`microphone:${microphoneEntryKey(entry)}`}
          threadTitle={title}
        >
          {() => row}
        </ThreadSwipeable>
      ) : (
        row
      )}
    </Reanimated.View>
  );
}
