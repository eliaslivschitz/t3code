import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  assistantTopicId,
  type ThreadFeedMessage,
} from "@t3tools/client-runtime/work-log/thread-feed";
import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";
import { useRef } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { useStableCallback } from "../../lib/useStableCallback";
import { readThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { waitForThreadShell, watchShownPage } from "./threadForkNavigation";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

export function useOpenAssistantTopic(source: ScopedThreadRef) {
  const gt = useGT();
  const open = useOpenLinkedThread();
  const fork = useAtomCommand(threadEnvironment.forkSideChat, { reportFailure: false });
  const opening = useRef<ThreadId | null>(null);
  return useStableCallback(async (message: ThreadFeedMessage) => {
    if (opening.current) return;
    if (message.sourceThreadId !== source.threadId) {
      open(scopeThreadRef(source.environmentId, message.sourceThreadId));
      return;
    }
    const targetThreadId = assistantTopicId(message.id);
    const target = scopeThreadRef(source.environmentId, targetThreadId);
    const stillHere = watchShownPage();
    opening.current = targetThreadId;
    const navigate = async () => {
      if (!readThreadShell(target)) {
        if (!message.runId) {
          Dialog.alert(gt`Wait for this question to be sent.`);
          return;
        }
        // Repeated gestures, other clients and reconnects all address the same fork. No turn is sent.
        await fork({
          environmentId: source.environmentId,
          input: {
            commandId: CommandId.make(targetThreadId),
            sourceThreadId: source.threadId,
            sourceRunId: message.runId,
            targetThreadId,
            title: message.text.trim().slice(0, 80) || gt`Conversation`,
            creationSource: "mobile",
          },
        });
        await waitForThreadShell(target);
      }
      if (!stillHere()) return;
      const topic = readThreadShell(target);
      if (
        !topic?.lineage.sideChat ||
        topic.lineage.parentThreadId !== source.threadId ||
        topic.forkedFrom?.type !== "run" ||
        topic.forkedFrom.runId !== message.runId
      ) {
        Dialog.alert(
          gt`Could not open this topic`,
          gt`Try again after the answer finishes and the connection is ready.`,
        );
        return;
      }
      open(target);
    };
    await navigate().catch(() => {
      if (stillHere()) Dialog.alert(gt`Could not open this topic`);
    });
    opening.current = null;
  });
}
