import { useStudioOpener } from "../studio/StudioWorkspace";
import { dictationPipelineLabel } from "@t3tools/client-runtime/voice-input/voice-menu";
import type { DictationWays, DictationWaysView } from "@t3tools/sound-studio/ways";
import { useRouter } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { AudioWaveformIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { VoiceMenuValue } from "./VoiceMenu";

const loadDictationWays = () =>
  Promise.all([import("@t3tools/sound-studio/ways"), import("../studio/studioHost")]);

/**
 * The dictation pipeline of now, and the saved and ready-made ones to choose from. The one that is
 * chosen works everywhere. Mount it with the menu: it follows the computers while it is there.
 */
export function DictationWaysMenu({ onChosen }: { onChosen(): void }) {
  const gt = useGT();
  const m = useMessages();
  const router = useRouter();
  const openInChat = useStudioOpener();
  const menu = useRef<DictationWays | null>(null);
  const [view, setView] = useState<DictationWaysView>({});
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The list follows the computers while it is open. Its code is large, so it is loaded with the first list.
  useEffect(() => {
    let open = true;
    void loadDictationWays().then(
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

  const { ways, choosing, trouble, repair } = view;
  const choose = async (id: string) => {
    const ways = menu.current;
    // A choice that lands after this menu closed must not close the next one.
    if ((await ways?.choose(id)) && menu.current === ways) onChosen();
  };
  const openRepair = (place: NonNullable<typeof repair>) => {
    onChosen();
    const { feature, ...search } = place;
    if (!openInChat(place))
      void router.navigate({ to: "/studio/{-$feature}", params: { feature }, search });
  };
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
            <span className="flex w-72 max-w-full items-center justify-between gap-3">
              <span className="min-w-0 flex-1" dir="auto">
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
    <MenuSub>
      <MenuSubTrigger>
        <AudioWaveformIcon />
        <MenuItemLabel>
          <T>Dictation pipeline</T>
        </MenuItemLabel>
        <VoiceMenuValue>{dictationPipelineLabel(view, m)}</VoiceMenuValue>
      </MenuSubTrigger>
      <MenuSubPopup aria-label={gt`Dictation pipeline`}>
        {ways ? (
          <div className="max-h-72 overflow-y-auto">
            <MenuRadioGroup
              value={choosing ?? ways.find((way) => way.current)?.id ?? ""}
              onValueChange={(id) => void choose(String(id))}
            >
              {group(gt`Saved`, true)}
              {group(gt`Ready-made`, false)}
            </MenuRadioGroup>
          </div>
        ) : trouble === undefined ? (
          <div className="flex justify-center py-3">
            <Spinner aria-label={gt`Loading…`} size="sm" />
          </div>
        ) : null}
        {trouble === undefined ? null : repair ? (
          <MenuItem onClick={() => openRepair(repair)} className="max-w-80 whitespace-normal">
            <span dir="auto" className="text-xs text-destructive underline">
              {trouble}
            </span>
          </MenuItem>
        ) : (
          <p role="alert" dir="auto" className="max-w-80 px-2 py-1 text-xs text-destructive">
            {trouble}
          </p>
        )}
      </MenuSubPopup>
    </MenuSub>
  );
}
