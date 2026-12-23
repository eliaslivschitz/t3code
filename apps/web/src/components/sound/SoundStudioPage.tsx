import { T, useGT } from "gt-react";
import { AudioLinesIcon } from "lucide-react";
import studioHtml from "../../../../../packages/shared/assets/sound-studio.html?raw";
import { isElectron } from "../../env";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

export function SoundStudioPage({ visible }: { visible: boolean }) {
  const gt = useGT();
  return (
    <main className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <WorkspacePageHeader electron={isElectron} className="border-b border-border">
        <AudioLinesIcon className="size-4" />
        <h1 className="text-sm font-semibold">
          <T>Sound studio</T>
        </h1>
      </WorkspacePageHeader>
      {/* oxlint-disable-next-line react/iframe-missing-sandbox -- our own bundled page needs its saved recordings and the microphone. */}
      <iframe
        inert={!visible}
        title={gt`Sound studio`}
        allow="microphone; screen-wake-lock"
        srcDoc={studioHtml}
        className="min-h-0 w-full flex-1 border-0"
      />
    </main>
  );
}
