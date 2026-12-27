import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";

import { ListRow } from "../../../components/ui/ListRow";
import { openStudioAt } from "../../studio/openStudio";

/** Leads from the settings of a feature to its canvas. */
export function StudioSettingsRow(props: {
  readonly feature: string;
  readonly environmentId: EnvironmentId;
  /** One canvas of a feature that has many, such as the general Magic Composer rules. */
  readonly at?: string;
}) {
  const gt = useGT();
  return (
    <ListRow
      label={gt`Open studio`}
      description={gt`See every step on one canvas, change it there, and follow what ran.`}
      onPress={() =>
        openStudioAt({
          feature: props.feature,
          env: props.environmentId,
          ...(props.at ? { at: props.at } : {}),
        })
      }
    />
  );
}
