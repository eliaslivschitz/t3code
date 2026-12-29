import { useState } from "react";
import { TextInput } from "react-native";
import { AppText } from "../../components/ui/AppText";
import type { ThreadStudioControls } from "@t3tools/client-runtime/studio/session";
import { useGT } from "gt-react-native";

import type { AppSymbolName } from "../../components/ui/AppSymbol";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";

function symbolForTool(icon: string | undefined): AppSymbolName {
  switch (icon) {
    case "words":
    case "text":
      return "text.alignleft";
    case "time":
    case "clock":
      return "clock";
    case "test":
    case "compare":
      return "chart.bar.xaxis";
    case "takes":
    case "mic":
      return "waveform";
    case "launch":
      return "play";
    default:
      return "doc.text";
  }
}

/** Native bottom sheet for Studio actions and run tools, matching ThreadActionsPane. */
export function StudioActionsSheet(props: {
  readonly studio: ThreadStudioControls;
  readonly onClose: () => void;
  readonly onSwitchToChat?: (() => void) | undefined;
  readonly onOpenThreadPage?: (() => void) | undefined;
  readonly onOpenThreadActions?: (() => void) | undefined;
  /** Set for the Studio's own conversation, which no thread list offers to archive. */
  readonly onArchive?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { studio } = props;
  const runAndClose = (action: () => void) => {
    props.onClose();
    action();
  };
  const tools = studio.tools ?? [];

  return (
    <Sheet title={gt`Studio actions`} onClose={props.onClose}>
      <SheetScrollView
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingTop: 12,
          paddingBottom: 24,
          gap: 18,
        }}
      >
        <ListSection title={gt`Canvas`}>
          {studio.pipelines?.length === 0 ? null : (
            <>
              <ListActionRow
                icon="arrow.triangle.branch"
                label={gt`Switch pipeline`}
                description={`${studio.picker} · ${studio.title}`}
                onPress={() => runAndClose(studio.choose)}
              />
              <ListActionRow
                icon="square.grid.2x2"
                label={gt`Templates and saved`}
                onPress={() => runAndClose(studio.boards)}
              />
            </>
          )}
          <ListActionRow
            icon="arrow.up.left.and.arrow.down.right"
            label={gt`Fit to screen`}
            onPress={() => runAndClose(studio.fit)}
          />
          <ListActionRow
            icon="flowchart"
            label={gt`Tidy cards`}
            onPress={() => runAndClose(studio.tidy)}
          />
        </ListSection>

        {tools.length > 0 ? (
          <ListSection title={gt`Run results and tools`}>
            {tools.map((tool) => (
              <ListActionRow
                key={tool.id}
                icon={symbolForTool(tool.icon)}
                label={tool.title}
                description={tool.note}
                onPress={() => runAndClose(() => studio.openTool(tool.id))}
              />
            ))}
          </ListSection>
        ) : null}

        {props.onSwitchToChat ||
        props.onOpenThreadPage ||
        props.onOpenThreadActions ||
        props.onArchive ? (
          <ListSection title={gt`Thread`}>
            {props.onSwitchToChat ? (
              <ListActionRow
                icon="bubble.left.and.bubble.right"
                label={gt`Show chat`}
                onPress={() => runAndClose(props.onSwitchToChat!)}
              />
            ) : null}
            {props.onOpenThreadPage ? (
              <ListActionRow
                icon="doc.text"
                label={gt`Thread page`}
                onPress={() => runAndClose(props.onOpenThreadPage!)}
              />
            ) : null}
            {props.onOpenThreadActions ? (
              <ListActionRow
                icon="sidebar.right"
                label={gt`Thread actions`}
                onPress={() => runAndClose(props.onOpenThreadActions!)}
              />
            ) : null}
            {props.onArchive ? (
              <ListActionRow
                icon="archivebox"
                label={gt`Archive Studio chat`}
                tone="danger"
                onPress={() => runAndClose(props.onArchive!)}
              />
            ) : null}
          </ListSection>
        ) : null}
      </SheetScrollView>
    </Sheet>
  );
}

export function StudioPipelineSheet(props: {
  readonly studio: ThreadStudioControls;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const match = query.trim().toLowerCase();
  const groups = new Map<string, NonNullable<ThreadStudioControls["pipelines"]>[number][]>();
  for (const row of props.studio.pipelines ?? []) {
    if (![row.group, row.title, row.note].some((value) => value.toLowerCase().includes(match)))
      continue;
    const group = groups.get(row.group) ?? [];
    group.push(row);
    groups.set(row.group, group);
  }
  return (
    <Sheet title={gt`Switch pipeline`} onClose={props.onClose}>
      <SheetScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingTop: 12,
          paddingBottom: 24,
          gap: 16,
        }}
      >
        <TextInput
          accessibilityLabel={gt`Search pipelines`}
          placeholder={gt`Search pipelines`}
          value={query}
          onChangeText={setQuery}
          className="min-h-12 rounded-xl bg-grouped-card px-4 text-base text-foreground"
          clearButtonMode="while-editing"
        />
        {groups.size === 0 ? (
          <AppText className="text-foreground-muted">{gt`No results`}</AppText>
        ) : null}
        {Array.from(groups, ([name, items]) => (
          <ListSection key={name} title={name}>
            {items.map((row) => (
              <ListActionRow
                key={row.key}
                icon={row.active ? "checkmark" : "arrow.triangle.branch"}
                label={row.title}
                description={row.note}
                accessibilityLabel={row.active ? gt`Selected: ${{ name: row.title }}` : row.title}
                onPress={() => {
                  props.onClose();
                  props.studio.selectPipeline?.(row.key);
                }}
              />
            ))}
          </ListSection>
        ))}
      </SheetScrollView>
    </Sheet>
  );
}
