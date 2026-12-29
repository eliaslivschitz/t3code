import {
  quickDictationDestinationText,
  quickDictationStatusText,
  quickDictationTime,
  type QuickDictationDelivery,
  type QuickDictationSnapshot,
} from "@t3tools/client-runtime/voice-input";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useSyncExternalStore } from "react";
import { AccessibilityInfo, Linking, Platform, Pressable, ScrollView, View } from "react-native";
import Animated, { FadeIn, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { cn } from "../../lib/cn";
import { useComposerDraft } from "../../state/use-composer-drafts";
import { magicRewriteNote } from "@t3tools/client-runtime/state/magic-composer";
import { magicComposerSessionDisplay } from "../../state/magicComposer";
import { MagicRouteCard } from "../threads/MagicRouteCard";
import { NewTaskFlowProvider, useNewTaskFlow } from "../threads/new-task-flow-provider";
import { CompactVoiceWaveform } from "./ComposerDictationControl";
import {
  openQuickDictationThread,
  publishQuickDictationFlow,
  quickDictation,
  readQuickDictationModelLabel,
  recoverQuickDictations,
  subscribeQuickDictationModelLabel,
} from "./quickDictation";
import {
  confirmQuickDictationMagic,
  confirmQuickDictationMagicIndependent,
  getQuickDictationMagicState,
  refreshQuickDictationMagicStatus,
  retryQuickDictationMagic,
  retryQuickDictationMagicAssessment,
  sendQuickDictationMagicHere,
  subscribeQuickDictationMagic,
  undoQuickDictationMagic,
} from "./quickDictationMagic";
import { useGlobalVoiceInput } from "./VoiceInputProvider";

const ENTERING = FadeIn.duration(180).reduceMotion(ReduceMotion.System);
const SENT_NOTE_MS = 6_000;
const IOS_BOTTOM_CHROME_CLEARANCE = 64;
const TARGET = Platform.OS === "android" ? 48 : 44;

export const useQuickDictation = () =>
  useSyncExternalStore(quickDictation.subscribe, quickDictation.getSnapshot);

function FlowReporter(props: { readonly draftKey: string }) {
  const { draftKey } = props;
  const flow = useNewTaskFlow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the flow's resolved model and workspace to the recording service, which outlives every screen
  useEffect(() => publishQuickDictationFlow(draftKey, flow));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- withdraws the flow from the recording service on unmount
  useEffect(() => () => publishQuickDictationFlow(draftKey, null), [draftKey]);
  return null;
}

/** Resolves a held New thread's model, worktree and limits as its composer would, unseen. */
export function QuickDictationFlow() {
  const { delivery } = useQuickDictation();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- once per launch, moves recordings an app restart left unsent into the assistant's saved draft
  useEffect(() => void recoverQuickDictations(), []);
  if (delivery?.kind !== "new-thread") return null;
  const { ownerKey } = delivery;
  return (
    <NewTaskFlowProvider key={ownerKey} flowKey={`quick:${ownerKey}`} routeDraftId={ownerKey}>
      <FlowReporter draftKey={ownerKey} />
    </NewTaskFlowProvider>
  );
}

function PillDestination({ delivery }: { readonly delivery: QuickDictationDelivery }) {
  const m = useMessages();
  const model = useSyncExternalStore(subscribeQuickDictationModelLabel, () =>
    readQuickDictationModelLabel(delivery),
  );
  return (
    <View className="min-h-5 flex-row items-center gap-2 px-2.5">
      <Text
        className="min-w-0 flex-1 text-xs font-t3-medium text-foreground-muted"
        numberOfLines={1}
        style={{ writingDirection: "auto" }}
      >
        {quickDictationDestinationText(delivery, m)}
      </Text>
      {model ? (
        <View className="max-w-[50%] shrink-0 rounded-full bg-update px-2 py-0.5">
          <Text
            className="text-2xs font-t3-semibold text-update-foreground"
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {model}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function PillButton(props: {
  readonly icon?: AppSymbolName;
  readonly text?: string;
  readonly label: string;
  readonly primary?: boolean;
  readonly busy?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityLabel={props.label}
      accessibilityRole="button"
      accessibilityState={{ busy: props.busy === true, disabled: props.busy === true }}
      disabled={props.busy}
      className={cn(
        "shrink-0 items-center justify-center rounded-full active:scale-95 active:opacity-70",
        props.primary && "bg-primary",
        props.text !== undefined && "max-w-[45%] px-2.5",
      )}
      style={{ minHeight: TARGET, minWidth: TARGET }}
      onPress={props.onPress}
    >
      {props.busy ? (
        <AppActivityIndicator size="small" colorClassName="accent-primary-foreground" />
      ) : props.text !== undefined ? (
        <Text className="text-center text-sm font-t3-semibold text-primary-text">{props.text}</Text>
      ) : props.icon === "stop.fill" ? (
        <View className="size-10 items-center justify-center rounded-full bg-danger">
          <SymbolView
            name={props.icon}
            size={18}
            tintColorClassName="accent-danger-foreground"
            type="monochrome"
          />
        </View>
      ) : props.icon ? (
        <SymbolView
          name={props.icon}
          size={props.primary ? 23 : props.icon === "xmark" ? 17 : 20}
          tintColorClassName={
            props.primary
              ? "accent-primary-foreground"
              : props.icon === "xmark"
                ? "accent-icon-muted"
                : "accent-icon"
          }
          type="monochrome"
        />
      ) : null}
    </Pressable>
  );
}

function PillText(props: { readonly snapshot: QuickDictationSnapshot }) {
  const { snapshot } = props;
  const { phase, delivery } = snapshot;
  const m = useMessages();
  const voice = useGlobalVoiceInput();
  const { text } = useComposerDraft(phase === "ready" ? (delivery?.ownerKey ?? null) : null);
  const status = quickDictationStatusText(snapshot, m);
  const recording = phase === "recording";
  const announced = phase === "idle" || phase === "error" || recording || phase === "ready";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- VoiceOver has no live regions, so each new state is announced
  useEffect(() => {
    if (Platform.OS === "ios" && announced && status)
      AccessibilityInfo.announceForAccessibility(status);
  }, [announced, status]);
  const detail =
    phase === "ready"
      ? snapshot.audio
        ? [status, quickDictationTime(snapshot.durationSeconds)].join(" · ")
        : text.trim() || status
      : status;
  return (
    <View className={cn("min-w-0 flex-1 justify-center py-1", phase === "sending" && "px-2.5")}>
      {recording ? (
        <View className="flex-row flex-wrap items-center gap-x-2">
          <Text
            accessibilityElementsHidden
            importantForAccessibility="no"
            className="max-w-full text-base font-t3-semibold tabular-nums text-foreground"
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {quickDictationTime(voice.elapsedSeconds)}
          </Text>
          <CompactVoiceWaveform audioLevels={voice.audioLevels} />
          <Text
            accessibilityLiveRegion="polite"
            className="max-w-full text-2xs text-foreground-muted"
          >
            {status}
          </Text>
        </View>
      ) : (
        <Text
          accessibilityLiveRegion="polite"
          accessibilityRole={phase === "error" ? "alert" : undefined}
          className={cn(
            "text-sm font-t3-medium",
            phase === "error" ? "text-danger-foreground" : "text-foreground",
          )}
          style={{ writingDirection: "auto" }}
          numberOfLines={phase === "error" ? 3 : 2}
        >
          {detail}
        </Text>
      )}
    </View>
  );
}

/** The one recording a held New thread or Assistant button started, wherever the user goes. */
export function QuickDictationPill() {
  const snapshot = useQuickDictation();
  const m = useMessages();
  const magicState = useSyncExternalStore(
    subscribeQuickDictationMagic,
    getQuickDictationMagicState,
  );
  const { phase, delivery, error, sent } = snapshot;
  const activeMagic =
    magicState && delivery && magicState.delivery.ownerKey === delivery.ownerKey
      ? magicState
      : null;
  const magicSnap = activeMagic?.snapshot;
  const magicDisplay = magicSnap ? magicComposerSessionDisplay(magicSnap) : null;
  const magicReview = magicSnap?.outcome?._tag === "review" ? magicSnap.outcome : undefined;
  const magicAutoHolding = magicSnap?.status === "holding" && magicSnap.undoUntil !== undefined;
  const magicMixed =
    magicReview !== undefined &&
    magicReview.tasks.some((task) => task.relation === "independent") &&
    magicReview.tasks.some((task) => task.relation !== "independent");
  const magicHasRemainder =
    magicSnap !== undefined &&
    (magicSnap.remainingText.length > 0 ||
      (magicSnap.delivery?.unsentText.length ?? 0) > 0 ||
      (magicSnap.delivery?.unresolvedText.length ?? 0) > 0);
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { fabClearance } = useAndroidControlSizing();
  const { session } = useGlobalVoiceInput();
  const silent = error?.reason === "capture" && error.state.errorCode === "no-speech";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the recorder owns the deadline that clears a recording with no words
  useEffect(() => {
    if (silent) session.showSilenceNote();
  }, [session, silent]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the sent note leaves by itself after a while
  useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(quickDictation.dismissSent, SENT_NOTE_MS);
    return () => clearTimeout(timer);
  }, [sent]);
  if (!delivery && !sent) return null;
  const bottom =
    Platform.OS === "android"
      ? insets.bottom + fabClearance + 16
      : Math.max(insets.bottom, 12) + IOS_BOTTOM_CHROME_CLEARANCE;
  const openSettings = error?.reason === "capture" && error.state.errorAction === "settings";
  return (
    <View
      pointerEvents="box-none"
      className="absolute inset-x-0 items-center"
      style={{ bottom, paddingLeft: insets.left + 12, paddingRight: insets.right + 12 }}
    >
      <Animated.View
        entering={ENTERING}
        className={cn(
          "w-full max-w-[440px] gap-1 rounded-[26px] border bg-card p-1.5 shadow-md shadow-black/10",
          delivery && "pt-2.5",
          phase === "error" ? "border-danger-border" : "border-border",
        )}
      >
        {delivery ? <PillDestination delivery={delivery} /> : null}
        {activeMagic && magicSnap && magicDisplay ? (
          <View className="gap-1 px-1 pb-1">
            <ScrollView className="max-h-56" nestedScrollEnabled>
              <MagicRouteCard
                tasks={magicReview?.tasks ?? []}
                auto={magicAutoHolding}
                status={magicSnap.status}
                busy={magicSnap.status === "sending" || magicSnap.status === "assessing"}
                needsConfirmation={magicReview?.needsConfirmation ?? true}
                canRoute={
                  magicReview !== undefined &&
                  magicSnap.status === "review" &&
                  magicReview.assessment?.prepared !== undefined &&
                  magicReview.tasks.length > 0
                }
                hasRemainder={magicHasRemainder}
                rewrite={magicRewriteNote(magicReview?.assessment, m)}
                reason={magicDisplay.reason}
                undoAction={magicDisplay.undoAction}
                onRoute={confirmQuickDictationMagic}
                onIndependent={magicMixed ? confirmQuickDictationMagicIndependent : undefined}
                onUndo={magicDisplay.actions.undo ? undoQuickDictationMagic : undefined}
                onSendHere={magicDisplay.actions.sendHere ? sendQuickDictationMagicHere : undefined}
                onCancel={magicDisplay.actions.cancel ? quickDictation.cancel : undefined}
                onRetryAssessment={
                  magicDisplay.actions.retryAssessment
                    ? retryQuickDictationMagicAssessment
                    : undefined
                }
                onRetrySendHere={
                  magicDisplay.actions.retrySendHere ? sendQuickDictationMagicHere : undefined
                }
                onRetry={magicDisplay.actions.retryNotSent ? retryQuickDictationMagic : undefined}
                onRefresh={
                  magicDisplay.actions.refreshStatus ? refreshQuickDictationMagicStatus : undefined
                }
              />
            </ScrollView>
            <View className="flex-row items-center justify-end gap-1">
              <PillButton
                icon="square.and.pencil"
                label={gt`Review before sending`}
                onPress={quickDictation.review}
              />
            </View>
          </View>
        ) : sent && !delivery ? (
          <View className="flex-row items-center gap-1">
            <PillButton icon="xmark" label={gt`Dismiss`} onPress={quickDictation.dismissSent} />
            <SymbolView
              name="checkmark.circle.fill"
              size={18}
              tintColorClassName="accent-primary-text"
            />
            <PillText snapshot={snapshot} />
            <PillButton
              label={sent.kind === "new-thread" ? gt`Open thread` : gt`Open Assistant`}
              text={gt({ context: "verb, shows the thread" })`Open`}
              onPress={() => {
                quickDictation.dismissSent();
                openQuickDictationThread(sent);
              }}
            />
          </View>
        ) : (
          <View className="flex-row items-center gap-1">
            {phase === "sending" ? null : (
              <PillButton
                icon="xmark"
                label={
                  phase === "ready" || (phase === "error" && error?.reason !== "audio-unsupported")
                    ? gt`Discard recording`
                    : gt`Cancel recording`
                }
                onPress={quickDictation.cancel}
              />
            )}
            <PillText snapshot={snapshot} />
            {phase === "recording" ? (
              <PillButton
                icon="stop.fill"
                label={gt`Stop recording`}
                onPress={quickDictation.stop}
              />
            ) : null}
            {phase === "error" ? (
              error?.reason === "audio-unsupported" ? (
                <PillButton
                  label={gt`Use text`}
                  text={gt`Use text`}
                  onPress={quickDictation.recordText}
                />
              ) : silent ? null : openSettings ? (
                <PillButton
                  icon="gearshape"
                  label={gt`Open microphone settings`}
                  onPress={() => {
                    quickDictation.cancel();
                    void Linking.openSettings();
                  }}
                />
              ) : (
                <PillButton
                  icon="arrow.clockwise"
                  label={gt`Retry`}
                  onPress={quickDictation.retry}
                />
              )
            ) : null}
            {phase === "ready" || (phase === "error" && error?.reason === "delivery") ? (
              <PillButton
                icon="square.and.pencil"
                label={gt`Review before sending`}
                onPress={quickDictation.review}
              />
            ) : null}
            {phase === "recording" || phase === "ready" || phase === "sending" ? (
              <PillButton
                icon="arrow.up"
                label={gt({ context: "verb, submits the dictated message" })`Send`}
                primary
                busy={phase === "sending"}
                onPress={quickDictation.send}
              />
            ) : phase === "processing" || phase === "preparing" ? (
              <View
                className="items-center justify-center"
                style={{ width: TARGET, height: TARGET }}
              >
                <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
              </View>
            ) : null}
          </View>
        )}
      </Animated.View>
    </View>
  );
}
