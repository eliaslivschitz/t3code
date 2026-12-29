import {
  latestSideChatExplainReply,
  type AssistantExplainTarget,
} from "@t3tools/client-runtime/assistant-explain";
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { textDirection } from "@t3tools/shared/textDirection";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { ActivityIndicator, Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { uuidv4 } from "../../lib/uuid";
import { threadEnvironment, useEnvironmentThread } from "../../state/threads";
import { useQuietVisibleTurnItems } from "../../state/use-thread-detail";
import { useAtomCommand } from "../../state/use-atom-command";

export function AssistantExplainBubble(props: {
  readonly target: AssistantExplainTarget;
  readonly onClose: () => void;
  readonly onRetry: () => void;
  readonly onOpenSideChat: (sideChatRef: ScopedThreadRef) => void;
  readonly runtimeMode: RuntimeMode;
  readonly modelSelection: ModelSelection;
}) {
  const { target, onClose, onRetry, onOpenSideChat, runtimeMode, modelSelection } = props;
  const gt = useGT();
  const [followUp, setFollowUp] = useState("");
  const [sendingFollowUp, setSendingFollowUp] = useState(false);
  const [followUpError, setFollowUpError] = useState<string | null>(null);
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });

  useEnvironmentThread(
    target.sideChatRef?.environmentId ?? null,
    target.sideChatRef?.threadId ?? null,
  );
  const visibleItems = useQuietVisibleTurnItems(target.sideChatRef);
  const reply = latestSideChatExplainReply(visibleItems);
  const termDir = textDirection(target.term);
  const replyDir = reply ? textDirection(reply.text) : termDir;

  const sendFollowUp = async () => {
    const trimmed = followUp.trim();
    const sideChatRef = target.sideChatRef;
    if (!trimmed || !sideChatRef || sendingFollowUp) return;
    setSendingFollowUp(true);
    setFollowUpError(null);
    const result = await startTurn({
      environmentId: sideChatRef.environmentId,
      input: {
        commandId: CommandId.make(uuidv4()),
        threadId: sideChatRef.threadId,
        message: {
          messageId: MessageId.make(uuidv4()),
          role: "user",
          text: trimmed,
          attachments: [],
        },
        modelSelection,
        titleSeed: target.term.slice(0, 60),
        runtimeMode,
        interactionMode: "default",
        createdAt: new Date().toISOString(),
        resendAfterSocketLoss: false,
      },
    });
    setSendingFollowUp(false);
    if (result._tag === "Failure") {
      setFollowUpError(gt`Could not send follow-up.`);
      return;
    }
    setFollowUp("");
  };

  return (
    <View className="my-2 gap-2 rounded-2xl border border-border bg-card-alt p-3">
      <View className="flex-row items-start justify-between gap-2">
        <View className="min-w-0 flex-1">
          <Text textRole="caption" className="text-foreground-secondary">
            {gt`Side chat explanation`}
          </Text>
          <Text
            textRole="headline"
            numberOfLines={2}
            className="font-t3-semibold text-foreground"
            style={
              termDir
                ? { writingDirection: termDir, textAlign: termDir === "rtl" ? "right" : "left" }
                : undefined
            }
          >
            {target.term}
          </Text>
        </View>
        <View className="flex-row items-center gap-1">
          {target.sideChatRef ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Open side chat`}
              onPress={() => onOpenSideChat(target.sideChatRef!)}
              className="min-h-8 flex-row items-center gap-1 rounded-full bg-subtle px-2.5 py-1 active:opacity-70"
            >
              <SymbolView name="arrow.up.right" size={13} tintColorClassName="accent-foreground" />
              <Text textRole="caption" className="font-t3-medium text-foreground">
                {gt`Open side chat`}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Close explanation`}
            onPress={onClose}
            className="size-8 items-center justify-center rounded-full active:bg-subtle"
          >
            <SymbolView name="xmark" size={13} tintColorClassName="accent-foreground-muted" />
          </Pressable>
        </View>
      </View>

      {target.status === "error" ? (
        <View className="flex-row items-center justify-between gap-2">
          <Text textRole="footnote" className="min-w-0 flex-1 text-danger-foreground">
            {target.error ?? gt`Could not load explanation.`}
          </Text>
          <Button label={gt`Retry`} size="compact" tone="secondary" onPress={onRetry} />
        </View>
      ) : reply ? (
        <View className="gap-1">
          <Text
            textRole="body"
            selectable
            className="text-foreground"
            style={
              replyDir
                ? { writingDirection: replyDir, textAlign: replyDir === "rtl" ? "right" : "left" }
                : undefined
            }
          >
            {reply.text}
          </Text>
          {reply.streaming ? (
            <View className="flex-row items-center gap-1.5">
              <ActivityIndicator size="small" />
              <Text textRole="caption" className="text-foreground-secondary">
                {gt`Streaming…`}
              </Text>
            </View>
          ) : null}
        </View>
      ) : (
        <View className="flex-row items-center gap-2 py-1">
          <ActivityIndicator size="small" />
          <Text textRole="footnote" className="text-foreground-secondary">
            {gt`Explaining in a side chat…`}
          </Text>
        </View>
      )}

      {target.sideChatRef ? (
        <View className="flex-row items-center gap-2 border-t border-border-subtle pt-2">
          <TextInput
            value={followUp}
            onChangeText={setFollowUp}
            editable={!sendingFollowUp}
            placeholder={gt`Ask a follow-up…`}
            returnKeyType="send"
            onSubmitEditing={() => void sendFollowUp()}
            className="min-h-9 min-w-0 flex-1 rounded-xl border border-border-subtle bg-thread-canvas px-3 py-1.5 text-sm text-foreground"
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Send follow-up`}
            disabled={sendingFollowUp || !followUp.trim()}
            onPress={() => void sendFollowUp()}
            className="size-9 items-center justify-center rounded-xl bg-primary active:opacity-80 disabled:opacity-40"
          >
            {sendingFollowUp ? (
              <ActivityIndicator size="small" />
            ) : (
              <SymbolView
                name="arrow.up"
                size={15}
                tintColorClassName="accent-primary-foreground"
                weight="semibold"
              />
            )}
          </Pressable>
        </View>
      ) : null}

      {followUpError ? (
        <Text textRole="footnote" className="text-danger-foreground">
          {followUpError}
        </Text>
      ) : null}
    </View>
  );
}
