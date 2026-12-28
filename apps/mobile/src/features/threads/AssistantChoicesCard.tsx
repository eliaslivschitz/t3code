import {
  formatAssistantChoiceReply,
  type AssistantChoiceBlock,
  type AssistantChoiceOption,
} from "@t3tools/shared/assistantChoices";
import { canSubmitAssistantChoice } from "@t3tools/client-runtime/state/pending-user-input";
import { textDirection } from "@t3tools/shared/textDirection";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";

export function AssistantChoicesCard(props: {
  readonly block: AssistantChoiceBlock;
  readonly isLatestAssistantMessage: boolean;
  readonly canOperate: boolean;
  readonly onSubmitChoice: (replyText: string, choiceId: string) => Promise<boolean>;
}) {
  const { block, isLatestAssistantMessage, canOperate, onSubmitChoice } = props;
  const gt = useGT();
  const inFlightRef = useRef(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlyArray<string>>([]);
  const [sendingOptionId, setSendingOptionId] = useState<string | null>(null);
  const [submittedIds, setSubmittedIds] = useState<ReadonlyArray<string> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isAnswered = submittedIds !== null;
  const isSending = sendingOptionId !== null;
  const interactive = canSubmitAssistantChoice({
    isLatestAssistantMessage,
    isAnswered,
    isSending,
    canOperate,
  });
  const stale = !isLatestAssistantMessage && !isAnswered;
  const direction = textDirection(
    block.prompt ?? block.options.map((option) => option.label).join(" "),
  );

  const sendOptions = async (options: ReadonlyArray<AssistantChoiceOption>, activeId: string) => {
    if (!interactive || inFlightRef.current || options.length === 0) return;
    inFlightRef.current = true;
    setError(null);
    setSendingOptionId(activeId);
    try {
      const ok = await onSubmitChoice(formatAssistantChoiceReply(block, options), block.id);
      if (ok) {
        setSubmittedIds(options.map((option) => option.id));
      } else {
        setError(gt`Could not send choice. Try again.`);
      }
    } catch {
      setError(gt`Could not send choice. Try again.`);
    }
    // No `finally`: React Compiler cannot lower it.
    inFlightRef.current = false;
    setSendingOptionId(null);
  };

  const handleOptionPress = (option: AssistantChoiceOption) => {
    if (!interactive) return;
    if (block.multiSelect) {
      setSelectedIds((prev) =>
        prev.includes(option.id) ? prev.filter((id) => id !== option.id) : [...prev, option.id],
      );
      return;
    }
    void sendOptions([option], option.id);
  };

  return (
    <View
      className={cn(
        "my-2 gap-2 rounded-2xl border border-border bg-card-alt p-3",
        stale && "opacity-60",
      )}
    >
      {block.prompt ? (
        <View className="flex-row items-start justify-between gap-2">
          <Text
            textRole="headline"
            className="min-w-0 flex-1 font-t3-semibold text-foreground"
            style={
              direction
                ? { writingDirection: direction, textAlign: direction === "rtl" ? "right" : "left" }
                : undefined
            }
          >
            {block.prompt}
          </Text>
          {stale || isAnswered ? (
            <View className="shrink-0 rounded-full bg-subtle px-2 py-0.5">
              <Text textRole="caption" className="text-foreground-secondary">
                {isAnswered ? gt`Sent` : gt`Previous options`}
              </Text>
            </View>
          ) : null}
        </View>
      ) : stale || isAnswered ? (
        <View className="self-start rounded-full bg-subtle px-2 py-0.5">
          <Text textRole="caption" className="text-foreground-secondary">
            {isAnswered ? gt`Sent` : gt`Previous options`}
          </Text>
        </View>
      ) : null}

      <View className="gap-1.5">
        {block.options.map((option, index) => {
          const isChosen =
            submittedIds?.includes(option.id) === true ||
            (block.multiSelect && selectedIds.includes(option.id));
          const isOptionSending = sendingOptionId === option.id;
          const optionDir = textDirection(option.label);
          return (
            <Pressable
              key={option.id}
              accessibilityRole={block.multiSelect ? "checkbox" : "button"}
              accessibilityState={{
                disabled: !interactive,
                checked: block.multiSelect ? isChosen : undefined,
              }}
              disabled={!interactive}
              onPress={() => handleOptionPress(option)}
              className={cn(
                "min-h-12 flex-row items-center gap-2.5 rounded-xl border px-3 py-2.5 active:bg-subtle",
                isChosen ? "border-primary bg-subtle" : "border-border-subtle bg-thread-canvas",
              )}
            >
              <View className="size-6 shrink-0 items-center justify-center rounded-md bg-subtle">
                {isOptionSending ? (
                  <ActivityIndicator size="small" />
                ) : isChosen ? (
                  <SymbolView
                    name="checkmark"
                    size={14}
                    tintColorClassName="accent-primary-text"
                    weight="semibold"
                  />
                ) : (
                  <Text textRole="caption" className="font-t3-semibold text-foreground-secondary">
                    {String(index + 1)}
                  </Text>
                )}
              </View>
              <View className="min-w-0 flex-1 gap-0.5">
                <Text
                  textRole="body"
                  className="font-t3-medium text-foreground"
                  style={
                    optionDir
                      ? {
                          writingDirection: optionDir,
                          textAlign: optionDir === "rtl" ? "right" : "left",
                        }
                      : undefined
                  }
                >
                  {option.label}
                </Text>
                {option.description ? (
                  <Text textRole="footnote" className="text-foreground-secondary">
                    {option.description}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        })}
      </View>

      {block.multiSelect ? (
        <Button
          label={gt`Send selection`}
          tone="primary"
          fullWidth
          disabled={!interactive || selectedIds.length === 0}
          onPress={() => {
            const chosen = block.options.filter((option) => selectedIds.includes(option.id));
            void sendOptions(chosen, "__multi__");
          }}
        />
      ) : null}

      {error ? (
        <Text textRole="footnote" className="text-danger-foreground">
          {error}
        </Text>
      ) : null}
    </View>
  );
}
