import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  DEFAULT_HEX_MODEL,
  DEFAULT_HEX_OTHER_MODEL,
  HEX_LANGUAGES,
  isManagedSettingPath,
  type HexLanguage,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Menu } from "../../components/ui/Menu";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentPresentation } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { voiceHexStatusAtom, voiceSpeechStatusAtom } from "../voice-input/voiceDestination";
import { SettingsSection } from "./components/SettingsSection";

const HEX_LANGUAGE_LABELS: Record<HexLanguage, string> = {
  auto: "Auto",
  he: "Hebrew (he)",
  en: "English (en)",
  ar: "Arabic (ar)",
  ru: "Russian (ru)",
  fr: "French (fr)",
  de: "German (de)",
  es: "Spanish (es)",
  it: "Italian (it)",
  pt: "Portuguese (pt)",
  uk: "Ukrainian (uk)",
};

const FALLBACK_HEX_MODELS = [DEFAULT_HEX_MODEL, DEFAULT_HEX_OTHER_MODEL] as const;

/** Per-environment Hex speech engine & live dictation settings on mobile. */
export function HexVoiceSection(props: { readonly environment: EnvironmentPresentation }) {
  const { environment } = props;
  const gt = useGT();
  const id = environment.environmentId;
  const settings = environment.serverConfig?.settings;
  const managedPolicy = environment.serverConfig?.managedPolicy;
  const canWrite = useEnvironmentScope(id, AuthSettingsWriteScope);
  const canManageProviders = useEnvironmentScope(id, AuthProvidersManageScope);
  const hexStatusAtom = voiceHexStatusAtom(id);
  const speechStatusAtom = voiceSpeechStatusAtom(id);
  const hexStatusResult = useAtomValue(hexStatusAtom);
  const refreshHexStatus = useAtomRefresh(hexStatusAtom);
  const refreshSpeechStatus = useAtomRefresh(speechStatusAtom);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "hex voice settings update",
    reportFailure: false,
  });
  const [saving, setSaving] = useState(false);

  const hexStatus = AsyncResult.getOrElse(hexStatusResult, () => null);
  const loading = hexStatusResult._tag === "Initial";
  const speechEngine = settings?.speechEngine ?? "builtin";
  const hexLive = settings?.hexLive ?? true;
  const hexLanguage = settings?.hexLanguage ?? "auto";
  const hexModel = settings?.hexModel ?? DEFAULT_HEX_MODEL;
  const hexOtherModel = settings?.hexOtherModel ?? DEFAULT_HEX_OTHER_MODEL;
  const hexOtherModelEnabled = settings?.hexOtherModelEnabled ?? true;

  const isTransitional =
    hexStatus?.phase === "starting" ||
    hexStatus?.phase === "downloading" ||
    hexStatus?.phase === "loading";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls transitional Hex startup/download phases until settled
  useEffect(() => {
    if (!isTransitional) return;
    const timer = setInterval(refreshHexStatus, 1_500);
    return () => clearInterval(timer);
  }, [isTransitional, refreshHexStatus]);

  const isManaged = (key: string) =>
    managedPolicy !== undefined && isManagedSettingPath(managedPolicy, key);

  const patch = async (next: ServerSettingsPatch) => {
    if (!canWrite || saving) return;
    setSaving(true);
    const result = await updateSettings({ environmentId: id, input: { patch: next } }).finally(() =>
      setSaving(false),
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Could not save settings`,
        error instanceof Error ? error.message : String(error),
      );
    } else {
      refreshHexStatus();
      refreshSpeechStatus();
    }
  };

  const catalogModelIds = [
    ...new Set([
      ...(hexStatus?.models.map((entry) => entry.id) ?? []),
      ...FALLBACK_HEX_MODELS,
      hexModel,
      hexOtherModel,
    ]),
  ].filter(Boolean);

  const engineDisabled = !canWrite || saving || isManaged("speechEngine");
  const statusText = loading
    ? gt`Checking Hex on ${{ environment: environment.label }}…`
    : hexStatus
      ? `${hexStatus.message}${hexStatus.version ? ` (Hex ${hexStatus.version})` : ""}`
      : gt`Could not reach Hex status on ${{ environment: environment.label }}.`;

  return (
    <SettingsSection
      title={gt`Speech engine on ${{ environment: environment.label }}`}
      footer={
        !canWrite
          ? gt`This connection is read-only and cannot change settings on ${{ environment: environment.label }}.`
          : speechEngine === "hex"
            ? gt`Changes apply to ${{ environment: environment.label }}. Turning live dictation off records locally until Stop and still transcribes with Hex.`
            : undefined
      }
    >
      <ListChoiceRow
        label={gt`Built-in`}
        description={gt`Use the environment's built-in transcription model`}
        selected={speechEngine === "builtin"}
        disabled={engineDisabled}
        onPress={() => {
          if (speechEngine !== "builtin") void patch({ speechEngine: "builtin" });
        }}
      />
      <ListChoiceRow
        label={gt`Hex (local)`}
        description={gt`Stream live dictation through local Hex on ${{ environment: environment.label }}`}
        selected={speechEngine === "hex"}
        disabled={engineDisabled}
        separated
        onPress={() => {
          if (speechEngine !== "hex") void patch({ speechEngine: "hex" });
        }}
      />

      {speechEngine === "hex" ? (
        <>
          <View className="border-t border-border-subtle">
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`Hex status`}
              description={statusText}
              meta={hexStatus?.phase ?? undefined}
              disabled={loading}
              onPress={() => {
                refreshHexStatus();
                refreshSpeechStatus();
              }}
            />
          </View>

          <View className="border-t border-border-subtle">
            <ListToggleRow
              label={gt`Live dictation`}
              description={gt`Stream words into the composer while you speak`}
              value={hexLive}
              disabled={!canWrite || saving || isManaged("hexLive")}
              onValueChange={(value) => void patch({ hexLive: value })}
            />
          </View>

          <View className="border-t border-border-subtle">
            <Menu
              title={gt`Hex language`}
              actions={HEX_LANGUAGES.map((code) => ({
                id: code,
                title: HEX_LANGUAGE_LABELS[code],
                state: code === hexLanguage ? ("on" as const) : ("off" as const),
              }))}
              onPressAction={({ nativeEvent }) => {
                const next = nativeEvent.event as HexLanguage;
                if (next !== hexLanguage) void patch({ hexLanguage: next });
              }}
            >
              <ListRowLayout
                label={gt`Language`}
                description={gt`Auto switches between your primary model and secondary multilingual model`}
                disabled={!canWrite || saving || isManaged("hexLanguage")}
                accessory={
                  <View className="flex-row items-center gap-1">
                    <Text className="text-sm text-foreground-muted">
                      {HEX_LANGUAGE_LABELS[hexLanguage]}
                    </Text>
                    <SymbolView name="chevron.down" size={14} />
                  </View>
                }
              />
            </Menu>
          </View>

          <View className="border-t border-border-subtle">
            <Menu
              title={gt`Primary Hex model`}
              actions={catalogModelIds.map((modelId) => ({
                id: modelId,
                title: modelId,
                state: modelId === hexModel ? ("on" as const) : ("off" as const),
              }))}
              onPressAction={({ nativeEvent }) => {
                const next = nativeEvent.event;
                if (next && next !== hexModel) void patch({ hexModel: next });
              }}
            >
              <ListRowLayout
                label={gt`Model`}
                description={hexModel}
                disabled={!canWrite || saving || isManaged("hexModel")}
                accessory={<SymbolView name="chevron.down" size={14} />}
              />
            </Menu>
          </View>

          <View className="border-t border-border-subtle">
            <ListToggleRow
              label={gt`Model for other languages`}
              description={gt`Used automatically in Auto mode when another language is spoken`}
              value={hexOtherModelEnabled}
              disabled={!canWrite || saving || isManaged("hexOtherModelEnabled")}
              onValueChange={(value) => void patch({ hexOtherModelEnabled: value })}
            />
          </View>

          {hexOtherModelEnabled ? (
            <View className="border-t border-border-subtle">
              <Menu
                title={gt`Secondary Hex model`}
                actions={catalogModelIds.map((modelId) => ({
                  id: modelId,
                  title: modelId,
                  state: modelId === hexOtherModel ? ("on" as const) : ("off" as const),
                }))}
                onPressAction={({ nativeEvent }) => {
                  const next = nativeEvent.event;
                  if (next && next !== hexOtherModel) void patch({ hexOtherModel: next });
                }}
              >
                <ListRowLayout
                  label={gt`Secondary model`}
                  description={hexOtherModel}
                  disabled={!canWrite || saving || isManaged("hexOtherModel")}
                  accessory={<SymbolView name="chevron.down" size={14} />}
                />
              </Menu>
            </View>
          ) : null}
          {(
            [
              ["hexModel", gt`Custom primary model id`, hexModel],
              ...(hexOtherModelEnabled
                ? [["hexOtherModel", gt`Custom secondary model id`, hexOtherModel] as const]
                : []),
              ["hexPath", gt`Hex executable path`, settings?.hexPath ?? ""],
            ] as const
          ).map(([key, label, value]) => (
            <ListActionRow
              key={key}
              label={label}
              description={value || gt`Auto-detect`}
              disabled={
                !canWrite || saving || isManaged(key) || (key === "hexPath" && !canManageProviders)
              }
              onPress={() =>
                Dialog.prompt({
                  title: label,
                  initialValue: value,
                  confirmText: gt`Save`,
                  onConfirm: (input) => {
                    const next = input.trim();
                    if (next !== value && (next || key === "hexPath")) void patch({ [key]: next });
                  },
                })
              }
            />
          ))}
        </>
      ) : null}
    </SettingsSection>
  );
}
