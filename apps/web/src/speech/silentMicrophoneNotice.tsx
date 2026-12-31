import { MICROPHONE_PERMISSION_ERROR } from "@t3tools/client-runtime/voice-input";
import { getMessages, msg } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { Button } from "../components/ui/button";
import {
  listBrowserMicrophones,
  updateMicrophoneOrder,
  type BrowserMicrophone,
} from "./browserMicrophones";
import { isSystemDefaultDeviceId, preferMicrophone } from "./microphoneOrder";

/** Says that the microphone sends nothing or may not be used. Returns what takes the notice away. */
export function showSilentMicrophone(input: {
  /** The microphone that is silent now, which is not offered again. */
  readonly silent: { readonly deviceId?: string | undefined; readonly label?: string };
  readonly permissionRefused: boolean;
  readonly onReopen: (chosenId?: string) => void;
}): () => void {
  let hidden = false;
  let toastId: string | undefined;
  const show = async () => {
    const m = await getMessages();
    if (hidden) return;
    const { silent, permissionRefused } = input;
    const id = toastManager.add({
      type: "warning",
      timeout: 0,
      title: permissionRefused
        ? m(msg("The microphone is not allowed"))
        : m(msg("Your microphone sends no sound")),
      description: permissionRefused
        ? m(MICROPHONE_PERMISSION_ERROR)
        : m(msg("What you already said is kept. Check that the microphone is on and not muted.")),
      actionProps: { children: m(msg("Try again")), onClick: () => input.onReopen() },
    });
    toastId = id;
    // Without permission no microphone opens.
    if (permissionRefused) return;
    // The list can take long, or never come, when the sound system hangs.
    const microphones = await listBrowserMicrophones().catch((): BrowserMicrophone[] => []);
    // Chromium calls the system default "Default - Headset", and lists "Headset" too.
    const isSilent = ({ deviceId, label }: BrowserMicrophone) =>
      deviceId === silent.deviceId ||
      silent.label === label ||
      silent.label?.endsWith(` - ${label}`) === true;
    const others = microphones.filter(
      (one) => !isSystemDefaultDeviceId(one.deviceId) && !isSilent(one),
    );
    if (hidden || others.length === 0) return;
    toastManager.update(id, {
      data: {
        actionLayout: "stacked-end",
        expandableLabels: {
          expand: m(msg("Choose microphone")),
          collapse: m(msg("Hide microphones")),
        },
        expandableContent: (
          <div className="flex flex-col items-start gap-1">
            {others.map(({ deviceId, label }) => (
              <Button
                key={deviceId}
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  updateMicrophoneOrder((order) =>
                    preferMicrophone(order, { kind: "device", deviceId, label }),
                  );
                  // The saved order may not be loaded yet.
                  input.onReopen(deviceId);
                }}
              >
                {label}
              </Button>
            ))}
          </div>
        ),
      },
    });
  };
  void show();
  return () => {
    hidden = true;
    if (toastId !== undefined) toastManager.close(toastId);
  };
}
