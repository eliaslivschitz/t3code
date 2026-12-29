import type { CameraTakeEdit } from "@t3tools/contracts/cameraTakes";
import * as Clipboard from "expo-clipboard";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";

import { SymbolView as AppSymbol } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { CAMERA_COLORS } from "./CameraControls";

const COPIED_MS = 1_600;
const MUTED = "rgba(255,255,255,0.6)";
const CARD = "rgba(255,255,255,0.07)";

type GT = ReturnType<typeof useGT>;

export function editStatusText(status: CameraTakeEdit["status"], gt: GT): string {
  switch (status) {
    case "waiting":
      return gt`Waiting for the computer to start`;
    case "queued":
      return gt`Queued on the computer`;
    case "transcribing":
      return gt`Transcribing`;
    case "transcribed":
      return gt`Ready`;
    case "rendering":
      return gt`Adding subtitles`;
    case "ready":
      return gt`Ready`;
    case "failed":
      return gt`Editing failed`;
  }
}

/** Small rounded facts about the file, wrapping onto as many lines as they need. */
export function SpecChips(props: { readonly parts: ReadonlyArray<string> }) {
  return (
    <View className="flex-row flex-wrap gap-1.5">
      {props.parts.map((part) => (
        <View
          key={part}
          className="rounded-full px-2.5 py-1"
          style={{ backgroundColor: "rgba(255,255,255,0.1)" }}
        >
          <AppText className="text-xs text-white/80" style={{ fontVariant: ["tabular-nums"] }}>
            {part}
          </AppText>
        </View>
      ))}
    </View>
  );
}

/** One line for where the editing stands: spinner while the computer works, a mark when it is done. */
function EditStatusRow(props: { readonly status: CameraTakeEdit["status"] }) {
  const gt = useGT();
  const finished = props.status === "ready" || props.status === "transcribed";
  const working = !finished && props.status !== "failed";
  const color = finished
    ? CAMERA_COLORS.ok
    : props.status === "failed"
      ? CAMERA_COLORS.record
      : MUTED;
  return (
    <View className="flex-row items-center gap-2">
      {working ? (
        <ActivityIndicator size="small" color={MUTED} />
      ) : (
        <AppSymbol
          name={finished ? "checkmark" : "exclamationmark.triangle"}
          size={16}
          tintColor={color}
        />
      )}
      <AppText className="flex-1 font-semibold" style={{ color }}>
        {editStatusText(props.status, gt)}
      </AppText>
    </View>
  );
}

/** A piece of generated text with its own copy button; the text is also selectable. */
function CopyCard(props: {
  readonly label: string;
  readonly text: string;
  readonly copied: boolean;
  readonly onCopy: () => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const collapsible = props.text.length > 240;
  return (
    <View className="gap-2 rounded-xl p-3" style={{ backgroundColor: CARD }}>
      <View className="flex-row items-center justify-between">
        <AppText className="flex-1 text-xs font-semibold uppercase text-white/55" numberOfLines={1}>
          {props.label}
        </AppText>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Copy ${{ what: props.label }}`}
          onPress={props.onCopy}
          hitSlop={6}
          className="h-8 flex-row items-center gap-1.5 rounded-full px-3 active:opacity-70"
          style={{
            backgroundColor: props.copied ? "rgba(48,209,88,0.18)" : "rgba(255,255,255,0.1)",
          }}
        >
          <AppSymbol
            name={props.copied ? "checkmark" : "doc.on.doc"}
            size={14}
            tintColor={props.copied ? CAMERA_COLORS.ok : "white"}
          />
          <AppText
            className="text-xs font-semibold"
            style={{ color: props.copied ? CAMERA_COLORS.ok : "white" }}
          >
            {props.copied ? gt`Copied` : gt`Copy`}
          </AppText>
        </Pressable>
      </View>
      <AppText
        selectable
        className="text-base leading-6 text-white"
        numberOfLines={collapsible && !expanded ? 4 : undefined}
      >
        {props.text}
      </AppText>
      {collapsible ? (
        <Pressable accessibilityRole="button" onPress={() => setExpanded(!expanded)} hitSlop={6}>
          <AppText className="text-sm font-semibold text-white/70">
            {expanded ? gt`Show less` : gt`Show more`}
          </AppText>
        </Pressable>
      ) : null}
    </View>
  );
}

/** The computer's edit of a take: how far it got, then the hook and caption ready to copy. */
export function TakeEditSection(props: { readonly edit: CameraTakeEdit }) {
  const gt = useGT();
  const [copied, setCopied] = useState<"hook" | "caption" | "transcript" | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { edit } = props;

  const copy = (which: "hook" | "caption" | "transcript", text: string) => {
    void Clipboard.setStringAsync(text).then(() => {
      setCopied(which);
      if (resetTimer.current) clearTimeout(resetTimer.current);
      resetTimer.current = setTimeout(() => setCopied(null), COPIED_MS);
    });
  };

  return (
    <View className="gap-3">
      <EditStatusRow status={edit.status} />
      {edit.error ? <AppText className="text-sm text-white/70">{edit.error}</AppText> : null}
      {edit.transcript ? (
        <CopyCard
          label={gt`Transcript`}
          text={edit.transcript}
          copied={copied === "transcript"}
          onCopy={() => copy("transcript", edit.transcript ?? "")}
        />
      ) : null}
      {edit.hook ? (
        <CopyCard
          label={gt`Hook`}
          text={edit.hook}
          copied={copied === "hook"}
          onCopy={() => copy("hook", edit.hook ?? "")}
        />
      ) : null}
      {edit.caption ? (
        <CopyCard
          label={gt`Caption`}
          text={edit.caption}
          copied={copied === "caption"}
          onCopy={() => copy("caption", edit.caption ?? "")}
        />
      ) : null}
    </View>
  );
}

/** A full-width action: one filled primary, with its label always visible next to the icon. */
export function ActionButton(props: {
  readonly label: string;
  readonly icon: React.ComponentProps<typeof AppSymbol>["name"];
  readonly busy?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      disabled={props.busy}
      className="h-12 flex-1 flex-row items-center justify-center gap-2 rounded-xl bg-white active:opacity-80"
    >
      {props.busy ? (
        <ActivityIndicator size="small" color="black" />
      ) : (
        <AppSymbol name={props.icon} size={18} tintColor="black" />
      )}
      <AppText className="font-semibold text-black">{props.label}</AppText>
    </Pressable>
  );
}
