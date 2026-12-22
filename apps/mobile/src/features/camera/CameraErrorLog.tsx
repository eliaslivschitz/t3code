import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { useSyncExternalStore } from "react";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { useOpenThread } from "../threads/thread-inspector-navigation";
import {
  cameraErrorComputersAtom,
  cameraErrorState,
  clearCameraErrors,
  sendCameraErrors,
  setCameraAutoSend,
  setCameraErrorComputer,
  subscribeCameraErrors,
  type CameraErrorState,
} from "./cameraErrorCapture";
import { cameraErrorComputer, cameraErrorsToSend } from "./cameraErrorCaptureLogic";
import { SheetButton, SheetField, SheetSection, SheetToggle } from "./CameraSheet";

export function useCameraErrors(): CameraErrorState {
  return useSyncExternalStore(subscribeCameraErrors, cameraErrorState);
}

/** What went wrong in the camera, and which of it an agent already has. */
export function CameraErrorLog() {
  const gt = useGT();
  const openThread = useOpenThread();
  const { autoSend, records, thread, computer, blocked } = useCameraErrors();
  const computers = useAtomValue(cameraErrorComputersAtom);
  const target = cameraErrorComputer(computers, computer);
  const unsent = cameraErrorsToSend(records);
  const blockedText = {
    "no-project": gt`Not sent: no computer has the T3 Code project.`,
    offline: gt`Not sent yet: the computer is not connected. It will try again.`,
    "no-model": gt`Not sent: the computer has no agent to send it to.`,
    failed: gt`Sending failed. It will try again.`,
  };
  return (
    <SheetSection
      title={gt`Camera errors`}
      detail={records.length > 0 ? `${records.length}` : null}
    >
      <SheetToggle
        label={gt`Send errors to an agent`}
        detail={gt`The agent gets each new error once, with what the camera was doing`}
        value={autoSend}
        onChange={setCameraAutoSend}
      />
      {computers.length > 1 || (computers.length === 1 && !target) ? (
        <SheetField label={gt`The agent works on`}>
          <View className="flex-row flex-wrap gap-2">
            {computers.map((item) => (
              <SheetButton
                key={item.environmentId}
                label={item.label}
                tone={item === target ? "primary" : "plain"}
                onPress={() => setCameraErrorComputer(item.environmentId)}
              />
            ))}
          </View>
        </SheetField>
      ) : null}
      {blocked && unsent.length > 0 ? (
        <AppText className="px-3 text-sm text-amber-200">{blockedText[blocked]}</AppText>
      ) : null}
      {records.length === 0 ? (
        <AppText className="px-3 text-sm text-white/60">{gt`No errors.`}</AppText>
      ) : null}
      {thread || records.length > 0 ? (
        <View className="flex-row flex-wrap gap-2">
          {thread ? (
            <SheetButton
              label={gt`Open the agent`}
              icon="chevron.right"
              onPress={() => openThread(thread)}
            />
          ) : null}
          {records.length > 0 ? (
            <>
              <SheetButton
                label={unsent.length > 0 ? gt`Send now` : gt`Send again`}
                onPress={() => void sendCameraErrors(unsent.length > 0 ? unsent : records)}
              />
              <SheetButton label={gt`Clear`} onPress={clearCameraErrors} />
            </>
          ) : null}
        </View>
      ) : null}
      {records.map((record) => (
        <View key={record.id} className="gap-1 rounded-xl bg-white/5 px-3 py-2.5">
          <AppText
            className="text-sm text-white"
            numberOfLines={4}
            onLongPress={() => copyTextWithHaptic(record.message, { target: "error details" })}
          >
            {record.message}
          </AppText>
          <AppText className="text-xs text-white/60">
            {[
              new Date(record.lastAt).toLocaleString(),
              ...(record.count > 1 ? [`×${record.count}`] : []),
              unsent.includes(record) ? gt`Not sent` : gt`Sent to the agent`,
            ].join(" · ")}
          </AppText>
        </View>
      ))}
    </SheetSection>
  );
}
