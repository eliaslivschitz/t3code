import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";

import { m } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { showAlert } from "../../ui/uikit.ts";

/** Cancels a queued or running hook run. `canCancel` is the server's own permission for it. */
export function useCancelHookRun(environmentId: EnvironmentId, onCancelled?: () => void) {
  const canCancel = useAtomValue(
    serverEnvironment.lifecycleHooksCancelRun.permissionAtom(environmentId),
  );
  const [cancelling, setCancelling] = useState<ReadonlySet<string>>(new Set());
  const cancel = async (hookRunId: string) => {
    if (!canCancel || cancelling.has(hookRunId)) return;
    setCancelling((current) => new Set(current).add(hookRunId));
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.lifecycleHooksCancelRun,
      { environmentId, input: { hookRunId } },
      { reportFailure: false },
    );
    setCancelling((current) => {
      const next = new Set(current);
      next.delete(hookRunId);
      return next;
    });
    if (result._tag === "Success") onCancelled?.();
    else if (!isAtomCommandInterrupted(result)) {
      void showAlert(m(msg("Could not cancel hook run")), String(squashAtomCommandFailure(result)));
    }
  };
  return { canCancel, isCancelling: (hookRunId: string) => cancelling.has(hookRunId), cancel };
}
