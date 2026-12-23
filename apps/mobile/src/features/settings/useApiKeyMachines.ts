import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { createApiKeyMachinesAtom } from "@t3tools/client-runtime/api-keys";

import { useEnvironments } from "../../state/environments";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession } from "../../state/session";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { settingsTargetsForProject } from "./settings-environment-filter.logic";

/** The machines a page shows keys for, with the check that page makes. */
export const apiKeyMachinesAtom = (
  check: Parameters<typeof createApiKeyMachinesAtom>[0]["check"],
) =>
  createApiKeyMachinesAtom({
    presentationsAtom: environmentPresentations.presentationsAtom,
    sessionStateAtom: environmentSession.sessionStateAtom,
    check,
  });

/** Each machine the settings filter covers, checked on open and again only when asked. */
export function useApiKeyMachines(machinesAtom: ReturnType<typeof apiKeyMachinesAtom>) {
  const { environments } = useEnvironments();
  const { selectedIds, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const environmentsCovered = settingsTargetsForProject(
    environments.filter(
      ({ environmentId }) => selectedIds === null || selectedIds.has(environmentId),
    ),
    selectedProjectKey === null
      ? null
      : projectGroups.find(({ key }) => key === selectedProjectKey),
  );
  const covered = machinesAtom(environmentsCovered.map(({ environmentId }) => environmentId));
  return { machines: useAtomValue(covered), recheck: useAtomRefresh(covered) };
}
