import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DictationWays, DictationWaysView } from "@t3tools/sound-studio/ways";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useStudioOpener } from "../studio/StudioWorkspace";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";

// Keep import expressions outside hooks until React Compiler supports them.
const loadDictationWays = () =>
  Promise.all([import("@t3tools/sound-studio/ways"), import("../studio/studioHost")]);

interface StudioPlaceProps {
  readonly feature: string;
  /** Left out where no computer is known yet; the studio then picks one. */
  readonly environmentId?: EnvironmentId | undefined;
  /** One canvas of a feature that has many, such as the id of a scheduled task. */
  readonly at?: string | undefined;
}

export function OpenStudioButton({
  feature,
  environmentId,
  at,
  label,
}: StudioPlaceProps & { readonly label?: string }) {
  const gt = useGT();
  const navigate = useNavigate();
  const openInChat = useStudioOpener();
  return (
    <Button
      size="xs"
      variant="outline"
      onClick={() => {
        const search = {
          ...(environmentId ? { env: environmentId } : {}),
          ...(at ? { at } : {}),
        };
        if (openInChat({ feature, ...search })) return;
        void navigate({ to: "/studio/{-$feature}", params: { feature }, search });
      }}
    >
      {label ?? gt`Open studio`}
    </Button>
  );
}

/** The dictation canvas in use, by name. Its reader is large, so it loads after the page. */
export function DictationPipelineRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const router = useRouter();
  const [view, setView] = useState<DictationWaysView>({});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the studio's saved canvases while the row is shown
  useEffect(() => {
    let open = true;
    let ways: DictationWays | undefined;
    void loadDictationWays().then(
      ([{ openDictationWays }, { createStudioHost }]) => {
        if (open) ways = openDictationWays(createStudioHost(router), setView);
      },
      (error: unknown) => {
        if (open) setView({ trouble: String(error) });
      },
    );
    return () => {
      open = false;
      ways?.close();
    };
  }, [router]);
  const { ways, trouble } = view;
  const name = ways?.find((way) => way.current)?.title;
  return (
    <SettingsRow
      title={gt`Dictation pipeline`}
      description={
        <bdi aria-live="polite">
          {name ?? trouble ?? (ways ? gt`Custom pipeline` : gt`Checking…`)}
        </bdi>
      }
      control={
        <OpenStudioButton
          feature="dictation"
          environmentId={environmentId}
          label={gt`Open in Studio`}
        />
      }
    />
  );
}

/** Leads from the settings of a feature to its canvas. */
export function StudioSettingsRow(props: StudioPlaceProps) {
  const gt = useGT();
  const title = gt`Pipeline`;
  const description = gt`See every step on one canvas, change it there, and follow what ran.`;
  return (
    <SettingsRow
      title={title}
      description={description}
      control={<OpenStudioButton {...props} />}
    />
  );
}
