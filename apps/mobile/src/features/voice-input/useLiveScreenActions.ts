import {
  createLiveScreenActions,
  type LiveScreenAction,
} from "@t3tools/client-runtime/voice-input";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import { useLayoutEffect, useRef } from "react";
import { AppState } from "react-native";
import { readEnvironmentScope } from "../../state/session";
import { useStableCallback } from "../../lib/useStableCallback";

export const liveScreenActions = createLiveScreenActions();

export function useLiveScreenActions(
  environmentId: EnvironmentId | undefined,
  threadId: ThreadId | undefined,
  enabled: boolean,
  actions: () => readonly LiveScreenAction[],
) {
  const focused = useIsFocused();
  const navigation = useNavigation();
  const read = useStableCallback(() =>
    environmentId &&
    AppState.currentState === "active" &&
    navigation.isFocused() &&
    readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
      ? actions()
      : [],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- calls outlive routes and can only invoke controls on the focused screen
  useLayoutEffect(() => {
    if (focused && enabled && environmentId && threadId)
      return liveScreenActions.mount({ environmentId, threadId, actions: read });
  }, [enabled, focused, environmentId, threadId, read]);
}

/** Check committed screen state before telling a caller a change succeeded. */
export function useLiveConfirmation<T>(state: T) {
  const pending = useRef(new Set<(current: T) => void>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- acknowledge live commands after React commits the requested state
  useLayoutEffect(() => {
    for (const check of pending.current) check(state);
  });
  return (confirmed: (current: T) => boolean) =>
    new Promise<void>((resolve, reject) => {
      const checks = pending.current;
      const check = (current: T) => {
        if (!confirmed(current)) return;
        checks.delete(check);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        checks.delete(check);
        reject(new Error("Screen did not confirm the change. Check the current thread."));
      }, 2000);
      checks.add(check);
    });
}
