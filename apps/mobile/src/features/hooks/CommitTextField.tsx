import { useState, type ComponentProps } from "react";

import { AppTextInput } from "../../components/ui/AppText";

/**
 * Edits locally and hands the value over when focus leaves, so each keystroke is not a settings
 * write. `onCommit` returns false for a value it refuses, which puts the saved text back.
 */
export function CommitTextField(
  props: Omit<ComponentProps<typeof AppTextInput>, "value" | "onChangeText" | "onBlur"> & {
    readonly value: string;
    readonly onCommit: (value: string) => boolean;
  },
) {
  const { value, onCommit, className, multiline, ...rest } = props;
  const [draft, setDraft] = useState<{ readonly saved: string; readonly value: string }>();
  const shown = draft?.saved === value ? draft.value : value;
  return (
    <AppTextInput
      {...rest}
      multiline={multiline}
      value={shown}
      onChangeText={(next) => setDraft({ saved: value, value: next })}
      onBlur={() => {
        if (shown === value) return;
        if (!onCommit(shown)) setDraft(undefined);
      }}
      className={
        className ??
        (multiline
          ? "min-h-24 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
          : "rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground")
      }
      textAlignVertical={multiline ? "top" : "center"}
    />
  );
}
