import { RegistryContext } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { beadsIsSetUp, type BeadsProjectSummary } from "@t3tools/contracts/beads";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { use } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { openSettings } from "../settings/settings-navigation";
import { useBeadsStateLabel } from "./useBeadsStateLabel";

const statusAtom = (environmentId: EnvironmentId) =>
  serverEnvironment.beadsStatus({ environmentId, input: {} });
const projectAtom = (environmentId: EnvironmentId, project: BeadsProjectSummary) =>
  serverEnvironment.beadsProjectStatus({ environmentId, input: { projectId: project.projectId } });

function Notice(props: { readonly title: string; readonly error?: string | null }) {
  return (
    <View className="gap-1 px-4 py-3">
      <Text className="text-sm text-foreground-muted">{props.title}</Text>
      {props.error ? <Text className="text-xs text-danger-foreground">{props.error}</Text> : null}
    </View>
  );
}

/** Each project asks on its own: the first ask starts that project's `bd serve`, which can be slow. */
function ProjectBeadsSection(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | null;
  readonly project: BeadsProjectSummary;
}) {
  const { environmentId, project } = props;
  const gt = useGT();
  const navigation = useNavigation();
  const stateLabel = useBeadsStateLabel();
  const query = useEnvironmentQuery(projectAtom(environmentId, project));
  const status = query.data;
  const counts = status?.counts;
  return (
    <SettingsSection
      title={
        props.environmentLabel === null
          ? project.name
          : `${project.name} · ${props.environmentLabel}`
      }
    >
      <ListActionRow
        icon="folder"
        label={gt`Open project`}
        description={
          counts
            ? gt`${{ ready: counts.ready }} ready · ${{ inProgress: counts.inProgress }} in progress`
            : undefined
        }
        detail={stateLabel(status?.state ?? project.state)}
        onPress={() =>
          navigation.navigate("ProjectDashboard", {
            environmentId,
            projectId: project.projectId,
          })
        }
      />
      {query.error ? (
        <Notice title={gt`Could not load beads`} error={query.error} />
      ) : status === null ? (
        <Notice title={gt`Loading beads…`} />
      ) : status.state !== "running" ? (
        <Notice
          title={gt`Beads is not running for this project`}
          error={status.error ?? project.error}
        />
      ) : status.ready.length === 0 ? (
        <Notice title={gt`No ready beads`} />
      ) : (
        status.ready.map((issue) => (
          <ListActionRow
            key={issue.id}
            label={issue.title}
            description={`P${issue.priority} · ${issue.id}`}
            accessibilityLabel={gt`Copy ${{ id: issue.id }}: ${{ title: issue.title }}`}
            onPress={() => copyTextWithHaptic(issue.id, { target: "bead id" })}
          />
        ))
      )}
    </SettingsSection>
  );
}

function EnvironmentBeads(props: {
  readonly environmentId: EnvironmentId;
  /** Set when more than one environment is connected. */
  readonly environmentLabel: string | null;
}) {
  const { environmentId, environmentLabel } = props;
  const gt = useGT();
  const navigation = useNavigation();
  const status = useEnvironmentQuery(statusAtom(environmentId));
  const data = status.data;
  const settingsRow = (
    <ListActionRow
      icon="gearshape"
      label={gt`Beads settings`}
      onPress={() => openSettings(navigation, "SettingsBeads")}
    />
  );
  const notice = (title: string, error?: string | null, settings = true) => (
    <SettingsSection title={environmentLabel ?? undefined}>
      <Notice title={title} error={error} />
      {settings ? settingsRow : null}
    </SettingsSection>
  );

  if (status.error) return notice(gt`Could not load Beads`, status.error, false);
  if (data === null) return notice(gt`Loading Beads…`, null, false);
  if (!data.enabled) return notice(gt`Beads is off`);
  if (data.binary.path === null) return notice(gt`bd not found`);
  const projects = data.projects.filter((project) => beadsIsSetUp(project.state));
  if (projects.length === 0) return notice(gt`No project has a Beads database yet`);
  return (
    <>
      {projects.map((project) => (
        <ProjectBeadsSection
          key={project.projectId}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          project={project}
        />
      ))}
    </>
  );
}

/** Ready beads across every connected environment's projects. */
export function BeadsScreen(props: { readonly workspace?: boolean }) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const registry = use(RegistryContext);
  const connected = useWorkspaceEnvironments().filter(
    (environment) => environment.isEnabled && environment.connectionState === "connected",
  );
  const refresh = () => {
    for (const { environmentId } of connected) {
      const status = registry.get(statusAtom(environmentId));
      registry.refresh(statusAtom(environmentId));
      if (!AsyncResult.isSuccess(status)) continue;
      for (const project of status.value.projects) {
        if (beadsIsSetUp(project.state)) registry.refresh(projectAtom(environmentId, project));
      }
    }
  };
  return (
    <SettingsScreen
      title={gt`Beads`}
      workspaceRoot={props.workspace}
      refresh={{ accessibilityLabel: gt`Refresh`, onPress: refresh }}
    >
      <ScreenScrollView
        className="flex-1"
        refreshControl={<RefreshControl refreshing={false} onRefresh={refresh} />}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 24 }}
      >
        {connected.length === 0 ? (
          <Text className="text-foreground-muted">{gt`Connect an environment to use Beads.`}</Text>
        ) : (
          connected.map((environment) => (
            <EnvironmentBeads
              key={environment.environmentId}
              environmentId={environment.environmentId}
              environmentLabel={connected.length > 1 ? environment.environmentLabel : null}
            />
          ))
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
