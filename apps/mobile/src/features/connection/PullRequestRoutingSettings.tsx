import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import * as Dialog from "../../components/ui/Dialog";
import { useAtomValue } from "@effect/atom-react";
import {
  connectionCatalogDisplayUrl,
  pullRequestRoutingConnectionKey,
  pullRequestRoutingPermissionFor,
  type PullRequestRoutingPermission,
} from "@t3tools/client-runtime/connection";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { environmentCatalog } from "../../connection/catalog";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";

const options: ReadonlyArray<{
  value: PullRequestRoutingPermission;
  label: string | Msg;
  description: string;
}> = [
  {
    value: "off",
    label: msg({ context: "pull request routing permission" })`Off`,
    description: msg("Keep source control requests on this environment."),
  },
  {
    value: "read",
    label: msg("Read PRs"),
    description: msg("Share PR data with other enabled environments."),
  },
  {
    value: "read-write",
    label: msg("Read and act"),
    description: msg(
      "Actions may use broader source control permissions than the original environment.",
    ),
  },
];

export function PullRequestRoutingSettings() {
  const gt = useGT();
  const m = useMessages();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const permissions = useAtomValue(environmentCatalog.pullRequestRoutingPermissionsValueAtom);
  const update = useAtomCommand(environmentCatalog.setPullRequestRoutingPermission);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  if (catalog.entries.size === 0) return null;

  const entries = [...catalog.entries.values()];
  const enabled = entries.filter(
    (entry) => pullRequestRoutingPermissionFor(entry, permissions) !== "off",
  ).length;
  return (
    <View className="mt-3 gap-3">
      <SettingsSection>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(!open)}
          className="flex-row items-center gap-3 p-4 active:opacity-70"
        >
          <Text className="flex-1 text-base font-t3-medium text-foreground">{gt`Pull request routing`}</Text>
          <Text className="text-sm text-foreground-muted">
            {enabled === 0 ? m(options[0]!.label) : `${enabled}/${entries.length}`}
          </Text>
          <SymbolView
            name={open ? "chevron.up" : "chevron.down"}
            size={14}
            tintColorClassName="accent-icon-muted"
          />
        </Pressable>
        {open &&
          entries.map((entry) => {
            const environmentId = entry.target.environmentId;
            const selected = pullRequestRoutingPermissionFor(entry, permissions);
            const disabled =
              !catalog.isReady || saving || pullRequestRoutingConnectionKey(entry) === null;
            return (
              <View key={environmentId}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`${{ environment: entry.target.label }} pull request routing`}
                  accessibilityState={{ expanded: expanded === environmentId }}
                  className="flex-row items-center gap-3 p-4"
                  onPress={() => setExpanded(expanded === environmentId ? null : environmentId)}
                >
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Text className="text-base font-t3-bold text-foreground">
                      {entry.target.label}
                    </Text>
                    <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                      {connectionCatalogDisplayUrl(entry) ?? "T3 Connect"}
                    </Text>
                  </View>
                  <Text className="text-sm text-foreground-muted">
                    {m(options.find((option) => option.value === selected)?.label ?? "")}
                  </Text>
                  <SymbolView
                    name={expanded === environmentId ? "chevron.up" : "chevron.down"}
                    size={12}
                    tintColorClassName="accent-icon-muted"
                  />
                </Pressable>
                {expanded === environmentId
                  ? options.map((option) => (
                      <ListChoiceRow
                        key={option.value}
                        label={m(option.label)}
                        description={m(option.description)}
                        selected={selected === option.value}
                        disabled={disabled}
                        onPress={() => {
                          setSaving(true);
                          void update({ environmentId, permission: option.value }).then(
                            (result) => {
                              setSaving(false);
                              if (result._tag === "Failure")
                                Dialog.alert(
                                  gt`Could not save pull request routing permission`,
                                  gt`Try again before leaving this screen.`,
                                );
                            },
                          );
                        }}
                      />
                    ))
                  : null}
              </View>
            );
          })}
      </SettingsSection>
      {open ? (
        <Text className="px-2 text-sm text-foreground-muted">
          {gt`Choose environments you trust to share PR data and use each other's source control access. Enable both environments. This applies only to this client.`}
        </Text>
      ) : null}
    </View>
  );
}
