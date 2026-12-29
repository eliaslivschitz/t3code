import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";

import { ListRow } from "../../../components/ui/ListRow";
import { openStudioAt } from "../../studio/openStudio";

/** Leads from the settings of a feature to its canvas. */
export function StudioSettingsRow(props: {
  readonly feature: string;
  readonly environmentId: EnvironmentId | undefined;
  /** One canvas of a feature that has many, such as the general Magic Composer rules. */
  readonly at?: string;
  readonly label?: string;
  readonly description?: string;
  readonly tone?: "danger";
}) {
  const gt = useGT();
  return (
    <ListRow
      label={props.label ?? gt`Open studio`}
      description={
        props.description ?? gt`See every step on one canvas, change it there, and follow what ran.`
      }
      {...(props.tone ? { tone: props.tone } : {})}
      onPress={() =>
        openStudioAt({
          feature: props.feature,
          ...(props.environmentId ? { env: props.environmentId } : {}),
          ...(props.at ? { at: props.at } : {}),
        })
      }
    />
  );
}
