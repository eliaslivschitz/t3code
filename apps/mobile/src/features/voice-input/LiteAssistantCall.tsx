import type { LiveCallOptions } from "@t3tools/client-runtime/voice-input";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useGT } from "gt-react-native";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useGlobalVoiceInput } from "./VoiceInputProvider";
import { GeminiLiveComposerControl, useGeminiLiveCall } from "./GeminiLiveComposerControl";

export function LiteAssistantCall(props: {
  readonly thread: EnvironmentThreadShell;
  readonly options: LiveCallOptions;
}) {
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const { thread } = props;
  const key = scopedThreadKey(thread.environmentId, thread.id);
  // The composer owns the in-call controls, including camera orientation and captions.
  const call = useGeminiLiveCall(key, true);
  const voice = useGlobalVoiceInput();
  const title = gt`T3 Assistant`;
  if (call.running) return null;
  return (
    <GeminiLiveComposerControl
      floating
      call={call}
      disabled={voice.state.phase !== "idle" && voice.state.phase !== "error"}
      owner={{
        key,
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
        uiActions: undefined,
        thread: thread.title,
        threadId: thread.id,
      })}
    />
  );
}
