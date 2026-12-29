import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WhatsAppAccount } from "@t3tools/contracts/whatsapp";
import { useEffect, useRef } from "react";
import { checkpointBinding, chatCheckpointStorage } from "./chat-checkpoint-storage";

export function useCheckpointBinding(
  environmentId: EnvironmentId | null,
  account: WhatsAppAccount | null,
) {
  const binding = environmentId && account ? checkpointBinding(environmentId, account) : null;
  const last = useRef(binding);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Discard encrypted summaries when the live environment revokes or replaces the account.
  useEffect(() => {
    const previous = last.current;
    last.current = binding;
    if (previous && previous !== binding)
      void chatCheckpointStorage(previous)
        .clear()
        .catch(() => undefined);
  }, [binding]);
}
