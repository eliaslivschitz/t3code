import type { DictationWays, DictationWaysView } from "@t3tools/sound-studio/ways";
import { useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import {
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
} from "../ui/menu";
import { Spinner } from "../ui/spinner";

/** The canvases of dictation, saved and ready-made. The one that is chosen works everywhere. */
export function DictationWaysMenu(props: { onChosen(): void }) {
  const gt = useGT();
  const router = useRouter();
  const menu = useRef<DictationWays | null>(null);
  const [view, setView] = useState<DictationWaysView>({});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The list follows the computers while it is open. Its code is large, so it is loaded with the first list.
  useEffect(() => {
    let open = true;
    void Promise.all([import("@t3tools/sound-studio/ways"), import("../studio/studioHost")]).then(
      ([{ openDictationWays }, { createStudioHost }]) => {
        if (open) menu.current = openDictationWays(createStudioHost(router), setView);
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
  }, [router]);

  const choose = async (id: string) => {
    if (await menu.current?.choose(id)) props.onChosen();
  };
  const { ways, choosing, trouble } = view;
  const group = (label: string, saved: boolean) => {
    const list = (ways ?? []).filter((way) => way.saved === saved);
    return list.length === 0 ? null : (
      <MenuGroup>
        <MenuGroupLabel>{label}</MenuGroupLabel>
        {list.map((way) => (
          <MenuRadioItem
            key={way.id}
            value={way.id}
            closeOnClick={false}
            disabled={choosing !== undefined}
          >
            <span className="flex w-72 items-center justify-between gap-3">
              <span className="w-64 shrink-0" dir="auto">
                {way.title}
                <span className="block text-xs text-muted-foreground">{way.note}</span>
              </span>
              <MenuRadioItemIndicator />
            </span>
          </MenuRadioItem>
        ))}
      </MenuGroup>
    );
  };

  return (
    <>
      {trouble === undefined ? null : (
        <p role="alert" dir="auto" className="max-w-80 px-2 py-1 text-xs text-destructive">
          {trouble}
        </p>
      )}
      {ways ? (
        <MenuRadioGroup
          value={choosing ?? ways.find((way) => way.current)?.id ?? ""}
          onValueChange={(id) => void choose(String(id))}
        >
          {group(gt`Saved`, true)}
          {group(gt`Ready-made`, false)}
        </MenuRadioGroup>
      ) : trouble === undefined ? (
        <div className="flex justify-center py-3">
          <Spinner aria-label={gt`Loading…`} size="sm" />
        </div>
      ) : null}
      <MenuSeparator />
      <MenuItem
        onClick={() =>
          void router.navigate({ to: "/studio/{-$feature}", params: { feature: "dictation" } })
        }
      >
        <T>Open the canvas</T>
      </MenuItem>
    </>
  );
}
