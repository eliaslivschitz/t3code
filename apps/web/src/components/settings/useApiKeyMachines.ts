import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { createApiKeyMachinesAtom } from "@t3tools/client-runtime/api-keys";

import { environmentPresentations } from "../../state/presentation";
import { environmentSession } from "../../state/session";
import { useSettingsScope } from "./SettingsScopeContext";

/** The machines a page shows keys for, with the check that page makes. */
export const apiKeyMachinesAtom = (
  check: Parameters<typeof createApiKeyMachinesAtom>[0]["check"],
) =>
  createApiKeyMachinesAtom({
    presentationsAtom: environmentPresentations.presentationsAtom,
    sessionStateAtom: environmentSession.sessionStateAtom,
    check,
  });

/** Each machine the settings picker covers, checked on open and again only when asked. */
export function useApiKeyMachines(machinesAtom: ReturnType<typeof apiKeyMachinesAtom>) {
  const { environments } = useSettingsScope();
  const covered = machinesAtom(environments.map(({ environmentId }) => environmentId));
  return { machines: useAtomValue(covered), recheck: useAtomRefresh(covered) };
}
