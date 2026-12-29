import { useFocusEffect } from "@react-navigation/native";
import { useCallback } from "react";
import { AppState } from "react-native";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { assistantInbox, isAssistantInbox } from "@t3tools/shared/assistantInbox";
import type { LiveCallOptions, LiveProvider } from "@t3tools/client-runtime/voice-input";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useGT } from "gt-react-native";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentSessionId, environmentSession, sessionHasScope } from "../../state/session";
import { createLiteVoiceSync } from "../connection/litePair";
import { requestFromPlus } from "../connection/litePairClient";
import { liteAssistantBook } from "./geminiLiveNotebook";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useGlobalVoiceInput } from "./VoiceInputProvider";
import { GeminiLiveComposerControl, useGeminiLiveCall } from "./GeminiLiveComposerControl";

const syncVoice = createLiteVoiceSync(requestFromPlus);

export function LiteAssistantCall(props: {
  readonly thread: EnvironmentThreadShell;
  readonly options: LiveCallOptions;
}) {
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const { thread } = props;
  const personal =
    thread.environmentId === assistantInbox.environmentId && isAssistantInbox(thread);
  const environmentId = thread.environmentId;
  const session = useEnvironmentSessionId(personal ? environmentId : null);
  const sync = useCallback(
    (select?: LiveProvider) => {
      if (!personal || !session) return;
      const active = () => {
        const state = appAtomRegistry.get(environmentSession.sessionStateAtom(environmentId));
        return (
          state._tag === "Success" &&
          state.value.sessionId === session &&
          sessionHasScope(state, AuthOrchestrationOperateScope)
        );
      };
      void syncVoice(session, active, liteAssistantBook, select);
    },
    [environmentId, personal, session],
  );
  useFocusEffect(
    useCallback(() => {
      if (!personal || !session) return;
      sync();
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") sync();
      });
      return () => subscription.remove();
    }, [personal, session, sync]),
  );
  const key = scopedThreadKey(thread.environmentId, thread.id);
  // The composer owns the in-call controls, including camera orientation and captions.
  const call = useGeminiLiveCall(key, true);
  const voice = useGlobalVoiceInput();
  const title = gt`T3 Assistant`;
  if (call.running) return null;
  return (
    <GeminiLiveComposerControl
      floating
      onPersonalProvider={personal ? sync : undefined}
      call={call}
      disabled={voice.state.phase !== "idle" && voice.state.phase !== "error"}
      owner={{
        key,
        assistant: true,
        title,
        environmentId: thread.environmentId,
        open: () =>
          selectDetail({
            name: "Thread",
            params: { environmentId: thread.environmentId, threadId: thread.id },
          }),
      }}
      options={() => ({
        ...props.options,
        thread: thread.title,
        threadId: thread.id,
      })}
    />
  );
}
