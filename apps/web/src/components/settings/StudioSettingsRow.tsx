import type { EnvironmentId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";

interface StudioPlaceProps {
  readonly feature: string;
  readonly environmentId: EnvironmentId;
  /** One canvas of a feature that has many, such as the id of a scheduled task. */
  readonly at?: string | undefined;
}

export function OpenStudioButton({ feature, environmentId, at }: StudioPlaceProps) {
  const gt = useGT();
  return (
    <Button
      size="xs"
      variant="outline"
      render={
        <Link
          to="/studio/{-$feature}"
          params={{ feature }}
          search={{ env: environmentId, ...(at ? { at } : {}) }}
        />
      }
    >
      {gt`Open studio`}
    </Button>
  );
}

/** Leads from the settings of a feature to its canvas. */
export function StudioSettingsRow(props: StudioPlaceProps) {
  const gt = useGT();
  return (
    <SettingsRow
      title={gt`Pipeline`}
      description={gt`See every step on one canvas, change it there, and follow what ran.`}
      control={<OpenStudioButton {...props} />}
    />
  );
}
