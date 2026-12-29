import { useAtomValue } from "@effect/atom-react";
import { magicRotationNote } from "@t3tools/client-runtime/state/magic-composer";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { InfoIcon, WandIcon } from "lucide-react";
import { createContext, use, type KeyboardEvent, type SyntheticEvent } from "react";

import { primaryServerSettingsAtom, serverEnvironment } from "../../state/server";
import { Button, InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { composerFloatingLayerProps } from "./composerEventScope";

/** What a model row's info popover needs from its picker, kept off the memoized rows. */
export const ModelPickerInfoContext = createContext<{
  readonly environmentId: EnvironmentId | null;
  /** With the rules of the chat, where the picker belongs to one. */
  readonly magicSettings: ServerSettings | undefined;
  readonly onRequestClose: (() => void) | undefined;
}>({ environmentId: null, magicSettings: undefined, onRequestClose: undefined });

function MagicComposerNote(props: { instanceId: ProviderInstanceId; slug: string }) {
  const { environmentId, magicSettings, onRequestClose } = use(ModelPickerInfoContext);
  const navigate = useNavigate();
  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : primaryServerSettingsAtom,
  );
  const note = magicRotationNote(magicSettings ?? settings, props.instanceId, props.slug);
  if (note === null) {
    return (
      <p className="text-muted-foreground">
        <T>
          Magic Composer has no recommendation for this model. Add one in{" "}
          <InlineButton
            onClick={() => {
              onRequestClose?.();
              void navigate({ to: "/settings/magic-composer" });
            }}
          >
            Magic Composer settings
          </InlineButton>
          .
        </T>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <span className="flex items-center gap-1.5 font-medium text-foreground">
        <WandIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
        <T>Magic Composer</T>
      </span>
      <p className="break-words whitespace-pre-wrap text-muted-foreground">{note}</p>
    </div>
  );
}

const stopRowEvent = (event: SyntheticEvent) => event.stopPropagation();
const stopRowKeyDown = (event: KeyboardEvent) => {
  if (event.key !== "Escape") event.stopPropagation();
};

/** Opens Magic Composer's note on when to use a model, without picking the model. */
export function ModelInfoButton(props: {
  instanceId: ProviderInstanceId;
  slug: string;
  modelName: string;
}) {
  const gt = useGT();
  const label = gt`Magic Composer recommendation for ${{ model: props.modelName }}`;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={label}
            onClick={stopRowEvent}
            onKeyDown={stopRowKeyDown}
          />
        }
      >
        <InfoIcon className="size-3.5 opacity-0 group-hover:opacity-100 group-data-highlighted:opacity-100 in-focus-visible:opacity-100 in-data-popup-open:opacity-100 pointer-coarse:opacity-100 sm:size-3" />
      </PopoverTrigger>
      {/* The portal still bubbles through the model row, whose click picks the model and
          whose mousedown blocks focus and text selection. The marker lets the picker's scroll lock pass. */}
      <PopoverPopup
        side="right"
        align="center"
        width="sm"
        padding="compact"
        aria-label={label}
        data-model-picker-option-menu
        onClick={stopRowEvent}
        onMouseDown={stopRowEvent}
        onMouseUp={stopRowEvent}
        onKeyDown={stopRowKeyDown}
        {...composerFloatingLayerProps}
      >
        <div className="text-xs leading-snug">
          <MagicComposerNote instanceId={props.instanceId} slug={props.slug} />
        </div>
      </PopoverPopup>
    </Popover>
  );
}
