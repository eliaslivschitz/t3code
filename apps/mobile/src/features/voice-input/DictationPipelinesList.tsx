import type { DictationWays, DictationWaysView } from "@t3tools/sound-studio/ways";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { drawnStepsAtom } from "./phoneSteps";
import { StudioVoiceReader, type VoiceRequest } from "./StudioVoiceReader";
import { PopupChoiceRow, PopupSectionLabel } from "./VoiceButtonPopup";

const NATURAL_DIRECTION = { writingDirection: "auto" } as const;
const loadDictationWays = () => import("./dictationWays");

export type DictationPipelinesState = {
  readonly view: DictationWaysView;
  readonly choose: DictationWays["choose"];
  readonly offersQuietStart: boolean;
};

/** Keeps the studio pipelines subscription alive across popup sub-menu transitions. */
export function useDictationPipelines(): DictationPipelinesState {
  const drawn = useAtomValue(drawnStepsAtom);
  const checks = drawn?.nodes.filter(
    (node) =>
      node.type === "voiceprint" && node.params.verify === true && node.params.learn === true,
  );
  const menu = useRef<DictationWays | null>(null);
  const [view, setView] = useState<DictationWaysView>({});

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dynamically loads and subscribes to studio dictation pipelines while the popup is open
  useEffect(() => {
    let open = true;
    void loadDictationWays().then(
      ({ followDictationWays }) => {
        if (open) menu.current = followDictationWays(setView);
      },
      (error: unknown) => {
        if (open) setView({ trouble: String(error) });
      },
    );
    return () => {
      open = false;
      menu.current?.close();
      menu.current = null;
    };
  }, []);

  const ways = view.ways ?? [];
  const offersQuietStart =
    (checks?.length ?? 0) >= 1 && ways.some((way) => way.current && way.saved);

  return {
    view,
    choose: async (id, readVoice) => (await menu.current?.choose(id, readVoice)) === true,
    offersQuietStart,
  };
}

/** Why the last choice failed, or why there is no list, and the canvas that repairs it. */
export function DictationPipelineTrouble(props: {
  readonly view: DictationWaysView;
  readonly onRepair?: ((place: NonNullable<DictationWaysView["repair"]>) => void) | undefined;
}) {
  const gt = useGT();
  const { onRepair } = props;
  const { trouble, repair } = props.view;
  if (trouble === undefined) return null;
  return repair && onRepair ? (
    <Pressable
      accessibilityLiveRegion="polite"
      accessibilityRole="button"
      accessibilityHint={gt`Open the canvas`}
      onPress={() => onRepair(repair)}
      className="border-t border-border-subtle px-3.5 py-2.5 active:opacity-60"
    >
      <Text className="text-xs text-danger-foreground underline" style={NATURAL_DIRECTION}>
        {trouble}
      </Text>
    </Pressable>
  ) : (
    <Text
      accessibilityLiveRegion="polite"
      accessibilityRole="alert"
      className="border-t border-border-subtle px-3.5 py-2.5 text-xs text-danger-foreground"
      style={NATURAL_DIRECTION}
    >
      {trouble}
    </Text>
  );
}

export function DictationPipelinesList(props: {
  readonly state: DictationPipelinesState;
  readonly onChosen: () => void;
}) {
  const gt = useGT();
  const { ways, choosing, trouble } = props.state.view;
  const [request, setRequest] = useState<VoiceRequest | null>(null);
  const pending = useRef<VoiceRequest | null>(null);
  const onPage = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel the pending IndexedDB request when the popup leaves.
  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
      pending.current?.reject(new Error("הבחירה בוטלה"));
    };
  }, []);

  const handleChoose = async (id: string) => {
    if (pending.current || choosing !== undefined) return;
    const chosen = await props.state.choose(
      id,
      () =>
        new Promise((resolve, reject) => {
          pending.current = { resolve, reject };
          setRequest(pending.current);
        }),
    );
    pending.current = null;
    // Saving goes on after Back or a dismissal, and must not close what is open by then.
    if (!onPage.current) return;
    setRequest(null);
    if (chosen) props.onChosen();
  };

  const renderWayRows = (saved: boolean) =>
    (ways ?? [])
      .filter((way) => way.saved === saved)
      .map((way) => (
        <PopupChoiceRow
          key={way.id}
          label={way.title}
          description={way.note}
          selected={choosing === undefined ? way.current : choosing === way.id}
          loading={choosing === way.id}
          disabled={choosing !== undefined}
          onPress={() => void handleChoose(way.id)}
        />
      ));

  const savedRows = ways ? renderWayRows(true) : [];
  const readyMadeRows = ways ? renderWayRows(false) : [];

  return (
    <>
      {request && <StudioVoiceReader request={request} />}
      {ways ? (
        <>
          {savedRows.length > 0 ? (
            <>
              <PopupSectionLabel>{gt`Saved`}</PopupSectionLabel>
              {savedRows}
            </>
          ) : null}
          {readyMadeRows.length > 0 ? (
            <>
              <PopupSectionLabel separated={savedRows.length > 0}>
                {gt`Ready-made`}
              </PopupSectionLabel>
              {readyMadeRows}
            </>
          ) : null}
        </>
      ) : trouble === undefined ? (
        <View className="items-center justify-center py-4">
          <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
        </View>
      ) : null}
    </>
  );
}
