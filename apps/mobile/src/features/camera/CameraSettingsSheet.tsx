import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView as AppSymbol } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { CameraErrorLog } from "./CameraErrorLog";
import {
  formatBytes,
  formatEv,
  formatOptions,
  formatSampleRate,
  modeFor,
  resolutionLabel,
} from "./cameraFormat";
import {
  CameraSheet,
  Segmented,
  SheetButton,
  SheetChoice,
  SheetSection,
  SheetToggle,
  type CameraDock,
} from "./CameraSheet";
import { ExposureSlider } from "./ExposureSlider";
import type {
  CameraAiModelInfo,
  CameraAudioInput,
  CameraControlUpdate,
  CameraLens,
  CameraMode,
  CameraStatus,
} from "./nativeCamera";

function audioKindLabel(kind: CameraAudioInput["kind"], gt: ReturnType<typeof useGT>) {
  switch (kind) {
    case "usb":
      return gt`USB`;
    case "bluetooth":
      return gt`Bluetooth`;
    case "bluetooth-le":
      return gt`Bluetooth LE`;
    case "wired":
      return gt`Wired`;
    case "builtin":
    case "other":
      return null;
  }
}

/** Everything that is not needed mid-shot, from brightness and format to the camera's errors. */
export function CameraSettingsSheet(props: {
  readonly lens: CameraLens;
  readonly status: CameraStatus | null;
  readonly mode: CameraMode | undefined;
  readonly inputs: ReadonlyArray<CameraAudioInput>;
  readonly audioChoice: string;
  readonly dock: CameraDock;
  readonly onMode: (mode: CameraMode) => void;
  readonly onControls: (update: CameraControlUpdate) => void;
  readonly onAudio: (uid: string) => void;
  readonly onRefreshInputs: () => void;
  readonly onPinToHomeScreen: () => void;
  readonly clipTapMode: boolean;
  readonly onClipTapMode: (next: boolean) => void;
  readonly deleteAfterUpload: boolean;
  readonly onDeleteAfterUpload: (next: boolean) => void;
  readonly autoDownload: boolean;
  readonly onAutoDownload: (next: boolean) => void;
  readonly models: ReadonlyArray<CameraAiModelInfo>;
  /** Those of the pipelines that are on. They cannot be deleted under a picture that uses them. */
  readonly modelsInUse: ReadonlyArray<string>;
  readonly onDeleteModel: (id: string) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const recording = props.status?.recording ?? false;
  const ev = props.status?.ev ?? 0;
  const options = formatOptions(props.lens);
  const models = props.models.filter((model) => model.ready);
  const shortSide = props.mode ? Math.min(props.mode.width, props.mode.height) : undefined;
  const rates = options.find((option) => option.shortSide === shortSide)?.fps ?? [];
  const evText = ev === 0 ? gt`Auto` : `${formatEv(ev, props.lens.evStep)} EV`;
  // The buttons move a third of a stop, the step cameras print on their dials.
  const thirdStop = Math.max(1, Math.round(1 / (3 * props.lens.evStep)));
  const stepEv = (direction: 1 | -1) => {
    const next = Math.min(props.lens.evMax, Math.max(props.lens.evMin, ev + direction * thirdStop));
    if (next === ev) return;
    void Haptics.selectionAsync();
    props.onControls({ ev: next });
  };
  const canStabilize =
    props.lens.videoStabilization ||
    props.lens.previewStabilization ||
    props.lens.opticalStabilization;

  return (
    <CameraSheet
      title={gt`Camera settings`}
      closeLabel={gt`Close settings`}
      dock={props.dock}
      onClose={props.onClose}
    >
      <SheetSection title={gt`Brightness`} detail={evText}>
        <View className="flex-row items-center gap-2">
          <StepButton
            icon="minus"
            label={gt`Darker`}
            disabled={ev <= props.lens.evMin}
            onPress={() => stepEv(-1)}
          />
          <View className="flex-1">
            <ExposureSlider
              ev={ev}
              evMin={props.lens.evMin}
              evMax={props.lens.evMax}
              evStep={props.lens.evStep}
              label={gt`Brightness`}
              valueText={evText}
              onChange={(next) => props.onControls({ ev: next })}
            />
          </View>
          <StepButton
            icon="plus"
            label={gt`Brighter`}
            disabled={ev >= props.lens.evMax}
            onPress={() => stepEv(1)}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Set brightness to automatic`}
            disabled={ev === 0}
            onPress={() => props.onControls({ ev: 0 })}
            hitSlop={8}
            className="h-9 items-center justify-center rounded-full bg-white/10 px-3 active:opacity-70"
            style={{ opacity: ev === 0 ? 0.35 : 1 }}
          >
            <AppText className="font-semibold text-white">{gt`Auto`}</AppText>
          </Pressable>
        </View>
      </SheetSection>

      <SheetSection title={gt`Video`} detail={recording ? gt`Locked while recording` : null}>
        <Segmented
          options={options.map((option) => ({
            value: option.shortSide,
            label: resolutionLabel(option.shortSide),
          }))}
          value={shortSide}
          disabled={recording}
          onChange={(next) => {
            const mode = modeFor(props.lens, next, props.mode?.fps ?? 30);
            if (mode) props.onMode(mode);
          }}
        />
        <Segmented
          options={rates.map((fps) => ({ value: fps, label: gt`${{ fps }} fps` }))}
          value={props.mode?.fps}
          disabled={recording}
          onChange={(fps) => {
            if (shortSide === undefined) return;
            const mode = modeFor(props.lens, shortSide, fps);
            if (mode) props.onMode(mode);
          }}
        />
      </SheetSection>

      <SheetSection title={gt`Clips`}>
        <SheetToggle
          label={gt`Tap to record clips`}
          detail={
            props.clipTapMode
              ? gt`Each tap starts or stops a clip`
              : gt`Hold the shutter to record a clip; a tap records a single take`
          }
          value={props.clipTapMode}
          disabled={recording}
          onChange={props.onClipTapMode}
        />
      </SheetSection>

      <SheetSection title={gt`Phone storage`}>
        <SheetToggle
          label={gt`Delete from phone after it reaches the computer`}
          detail={
            props.deleteAfterUpload
              ? gt`Only once the computer confirms an identical copy. The take stays in Takes.`
              : gt`Takes stay on the phone until you delete them`
          }
          value={props.deleteAfterUpload}
          onChange={props.onDeleteAfterUpload}
        />
        <SheetToggle
          label={gt`Download finished edits automatically`}
          detail={
            props.autoDownload
              ? gt`Each finished edit is saved once in Downloads, T3 Camera`
              : gt`Finished edits stay on the computer until you download them`
          }
          value={props.autoDownload}
          onChange={props.onAutoDownload}
        />
      </SheetSection>

      <SheetSection title={gt`Microphone`}>
        <View>
          <SheetChoice
            label={gt`Automatic`}
            detail={gt`USB receiver, then Bluetooth, then the phone`}
            selected={props.audioChoice === "auto"}
            disabled={recording}
            onPress={() => props.onAudio("auto")}
          />
          {props.inputs.map((input) => {
            const kind = audioKindLabel(input.kind, gt);
            const rate = formatSampleRate(Math.max(0, ...input.sampleRates));
            return (
              <SheetChoice
                key={input.uid}
                label={input.kind === "builtin" ? gt`Phone mic` : input.name}
                detail={[kind, rate].filter(Boolean).join(" · ") || null}
                selected={props.audioChoice === input.uid}
                disabled={recording}
                onPress={() => props.onAudio(input.uid)}
              />
            );
          })}
          <Pressable
            accessibilityRole="button"
            onPress={props.onRefreshInputs}
            className="min-h-11 justify-center rounded-xl px-3 active:bg-white/10"
          >
            <AppText className="text-white/70">{gt`Look for microphones again`}</AppText>
          </Pressable>
        </View>
      </SheetSection>

      {props.lens.facing === "front" ? (
        <SheetSection title={gt({ context: "camera settings section" })`Selfie`}>
          <SheetToggle
            label={gt({ context: "camera setting" })`Mirror selfie`}
            detail={gt`The preview and the saved take match`}
            value={props.status?.mirrorFront ?? true}
            disabled={recording}
            onChange={(mirrorFront) => props.onControls({ mirrorFront })}
          />
        </SheetSection>
      ) : null}

      {canStabilize ? (
        <SheetSection title={gt`Stabilization`}>
          <SheetToggle
            label={gt`Steady video`}
            value={props.status?.stabilization ?? false}
            disabled={recording}
            onChange={(stabilization) => props.onControls({ stabilization })}
          />
        </SheetSection>
      ) : null}

      <SheetSection title={gt`Home screen`}>
        <Pressable
          accessibilityRole="button"
          onPress={props.onPinToHomeScreen}
          className="min-h-11 flex-row items-center gap-3 rounded-xl px-3 active:bg-white/10"
        >
          <AppSymbol name="square.grid.2x2" size={18} tintColor="white" />
          <View className="flex-1">
            <AppText className="text-white">{gt`Add Camera to home screen`}</AppText>
            <AppText className="text-white/60">{gt`Opens straight into the camera`}</AppText>
          </View>
        </Pressable>
      </SheetSection>

      {models.length > 0 ? (
        <SheetSection
          title={gt`AI models on this phone`}
          detail={formatBytes(models.reduce((sum, model) => sum + model.localBytes, 0))}
        >
          {models.map((model) => (
            <View key={model.id} className="min-h-12 flex-row items-center gap-3 px-3">
              <View className="flex-1">
                <AppText className="text-white" numberOfLines={1}>
                  {model.name}
                </AppText>
                <AppText className="text-sm text-white/55">{formatBytes(model.localBytes)}</AppText>
              </View>
              {props.modelsInUse.includes(model.id) ? (
                <AppText className="text-sm text-white/55">{gt`In use`}</AppText>
              ) : (
                <SheetButton label={gt`Delete`} onPress={() => props.onDeleteModel(model.id)} />
              )}
            </View>
          ))}
        </SheetSection>
      ) : null}

      <CameraErrorLog />
    </CameraSheet>
  );
}

function StepButton(props: {
  readonly icon: "minus" | "plus";
  readonly label: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      disabled={props.disabled}
      onPress={props.onPress}
      hitSlop={6}
      className="h-9 w-9 items-center justify-center rounded-full bg-white/10 active:scale-95 active:bg-white/20"
      style={{ opacity: props.disabled ? 0.35 : 1 }}
    >
      <AppSymbol name={props.icon} size={16} tintColor="white" />
    </Pressable>
  );
}
