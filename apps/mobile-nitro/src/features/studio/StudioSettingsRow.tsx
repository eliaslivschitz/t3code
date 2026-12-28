import type { EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { openStudio } from "../../navigation/rootNavigation.ts";
import { GroupedRow } from "../../ui/Grouped.tsx";

/** Leads from the settings of a feature to its canvas. */
export function StudioSettingsRow(props: {
  readonly feature: string;
  readonly environmentId: EnvironmentId | undefined;
  readonly title?: string;
}) {
  const m = useMessages();
  return (
    <GroupedRow
      icon="waveform"
      title={props.title ?? m(msg("Open studio"))}
      subtitle={m(msg("See every step on one canvas, change it there, and follow what ran."))}
      chevron
      onPress={() => 
        openStudio({
          feature: props.feature,
          ...(props.environmentId ? { env: props.environmentId } : {}),
        })
      }
    />
  );
}
