import type { DictationWays, DictationWaysView } from "@t3tools/sound-studio/ways";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { drawnStepsAtom } from "./phoneSteps";
import { PopupChoiceRow, PopupSectionLabel } from "./VoiceButtonPopup";

const NATURAL_DIRECTION = { writingDirection: "auto" } as const;
const EVENT_DUAL_CHECK_WAY_ID = "made:אירוע · בידוד ואימות כפול";
const NPU_DEFAULT_WAY_ID = "made:רק הקול שלי · 100% NPU";
const loadDictationWays = () => import("./dictationWays");

export type DictationPipelinesState = {
  readonly view: DictationWaysView;
  readonly choose: (id: string) => Promise<boolean>;
  readonly offersQuietStart: boolean;
};

/** Keeps the studio pipelines subscription alive across popup sub-menu transitions. */
export function useDictationPipelines(enabled = true): DictationPipelinesState {
  const drawn = useAtomValue(drawnStepsAtom);
  const checks = drawn?.nodes.filter(
    (node) =>
      node.type === "voiceprint" && node.params.verify === true && node.params.learn === true,
  );
  const menu = useRef<DictationWays | null>(null);
  const [view, setView] = useState<DictationWaysView>({});

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dynamically loads and subscribes to studio dictation pipelines while the popup is open
  useEffect(() => {
    if (!enabled) return;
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
  }, [enabled]);

  const ways = view.ways ?? [];
  const offersQuietStart =
    (checks?.length ?? 0) >= 1 &&
    ways.some(
      (way) => way.current && (way.id === EVENT_DUAL_CHECK_WAY_ID || way.id === NPU_DEFAULT_WAY_ID),
    );

  return {
    view,
    choose: async (id: string) => (await menu.current?.choose(id)) === true,
    offersQuietStart,
  };
}

export function DictationPipelinesList(props: {
  readonly state?: DictationPipelinesState | undefined;
  readonly separated?: boolean | undefined;
  readonly onChosen?: (() => void) | undefined;
}) {
  const gt = useGT();
  const internalState = useDictationPipelines(props.state === undefined);
  const activeState = props.state ?? internalState;
  const { ways, choosing, trouble } = activeState.view;

  const handleChoose = async (id: string) => {
    if (await activeState.choose(id)) props.onChosen?.();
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
      {trouble === undefined ? null : (
        <Text
          accessibilityRole="alert"
          className="px-2.5 py-2 text-xs text-danger-foreground"
          style={NATURAL_DIRECTION}
        >
          {trouble}
        </Text>
      )}
      {ways ? (
        <>
          {savedRows.length > 0 ? (
            <>
              <PopupSectionLabel separated={props.separated}>{gt`Saved`}</PopupSectionLabel>
              {savedRows}
            </>
          ) : null}
          {readyMadeRows.length > 0 ? (
            <>
              <PopupSectionLabel separated={savedRows.length > 0 || props.separated}>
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
