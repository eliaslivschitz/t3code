import { isStudioThread } from "@t3tools/contracts/studioCanvases";
import { useGT } from "gt-react-native";

import type { AppSymbolName } from "../../components/ui/AppSymbol";

/**
 * What a thread's canvas is called and looks like. Only the Studio's own thread, and its draft,
 * which has no id yet, call it Studio.
 */
export function useThreadCanvasLook(threadId: string | undefined): {
  readonly title: string;
  readonly actionsTitle: string;
  readonly icon: Extract<AppSymbolName, string>;
} {
  const gt = useGT();
  return threadId === undefined || isStudioThread(threadId)
    ? { title: gt`Studio`, actionsTitle: gt`Studio actions`, icon: "waveform" }
    : { title: gt`Canvas`, actionsTitle: gt`Canvas actions`, icon: "flowchart" };
}
