import type { DictationWays, DictationWaysView } from "@t3tools/sound-studio/ways";
import { useAtomValue } from "@effect/atom-react";
import { drawnStepsAtom } from "./phoneSteps";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { ScrollView, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import { hasStudio, openStudioAt } from "../studio/openStudio";

/** The canvases of dictation, saved and ready-made. The one that is chosen works everywhere. */
export function DictationWaysSheet(props: {
  readonly onClose: () => void;
  readonly onQuietStart?: (() => void) | undefined;
}) {
  const gt = useGT();
  const drawn = useAtomValue(drawnStepsAtom);
  const checks = drawn?.nodes.filter(
    (n) => n.type === "voiceprint" && n.params.verify === true && n.params.learn === true,
  );
  const menu = useRef<DictationWays | null>(null);
  const [view, setView] = useState<DictationWaysView>({});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The list follows the computers while it is open. Its code is large, so it is loaded with the first list.
  useEffect(() => {
    let open = true;
    void import("./dictationWays").then(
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

  const choose = async (id: string) => {
    if (await menu.current?.choose(id)) props.onClose();
  };
  const { ways = [], choosing, trouble } = view;
  const rows = (saved: boolean) =>
    ways
      .filter((way) => way.saved === saved)
      .map((way, index) => (
        <ListChoiceRow
          key={way.id}
          label={way.title}
          description={way.note}
          separated={index > 0}
          selected={choosing === undefined ? way.current : choosing === way.id}
          disabled={choosing !== undefined}
          onPress={() => void choose(way.id)}
        />
      ));
  const mine = rows(true);

  return (
    <Sheet title={gt`Dictation pipeline`} onClose={props.onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 px-5 pt-2 pb-8"
      >
        {trouble === undefined ? null : (
          <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
            {trouble}
          </Text>
        )}
        {view.ways ? (
          <>
            {props.onQuietStart &&
            checks?.length === 2 &&
            ways.some((w) => w.current && w.id === "made:אירוע · בידוד ואימות כפול") ? (
              <ListSection>
                <ListRow
                  icon="waveform"
                  label={gt`Dictate once and send after 2 seconds of silence`}
                  onPress={() => {
                    if (choosing !== undefined) return;
                    props.onClose();
                    props.onQuietStart?.();
                  }}
                />
              </ListSection>
            ) : null}
            {mine.length > 0 ? <ListSection title={gt`Saved`}>{mine}</ListSection> : null}
            <ListSection
              title={gt`Ready-made`}
              footer={gt`Your choice works on all your devices. A pipeline that you drew and did not save is saved first, so it stays in this list.`}
            >
              {rows(false)}
            </ListSection>
          </>
        ) : trouble === undefined ? (
          <View className="items-center py-8">
            <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
          </View>
        ) : null}
        {hasStudio() ? (
          <ListSection>
            <ListRow
              icon="waveform"
              label={gt`Open the canvas`}
              onPress={() => {
                props.onClose();
                openStudioAt({ feature: "dictation" });
              }}
            />
          </ListSection>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}
