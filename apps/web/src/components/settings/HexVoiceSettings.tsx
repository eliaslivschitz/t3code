import { getEnvironmentHexStatus } from "@t3tools/client-runtime/voice-input";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  DEFAULT_HEX_MODEL,
  DEFAULT_HEX_OTHER_MODEL,
  HEX_LANGUAGES,
  type EnvironmentHexStatus,
  type HexLanguage,
  type SpeechEngine,
} from "@t3tools/contracts";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { T, useGT } from "gt-react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { runEnvironmentSpeech } from "~/speech/runEnvironmentSpeech";
import { useEnvironmentScope } from "~/state/session";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const HEX_LANGUAGE_LABELS: Record<HexLanguage, string> = {
  auto: "Any language (Auto)",
  he: "Hebrew",
  en: "English",
  ar: "Arabic",
  ru: "Russian",
  fr: "French",
  de: "German",
  es: "Spanish",
  it: "Italian",
  pt: "Portuguese",
  uk: "Ukrainian",
};

const FALLBACK_HEX_MODELS = [
  DEFAULT_HEX_MODEL,
  DEFAULT_HEX_OTHER_MODEL,
  "parakeet_unified_en",
] as const;

export function SpeechEngineRow(props: {
  readonly prepared: PreparedConnection;
  readonly speechEngine: SpeechEngine;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const canWriteSettings = useEnvironmentScope(
    props.prepared.environmentId,
    AuthSettingsWriteScope,
  );
  const updateSettings = useUpdateEnvironmentSettings(props.prepared.environmentId);

  return (
    <SettingsRow
      {...setting("speech-engine")}
      title={gt`Speech engine`}
      description={
        props.speechEngine === "hex"
          ? gt`Hex runs locally on this environment with live dictation and automatic Hebrew/English model routing.`
          : gt`Choose between T3’s built-in local transcription and Hex.`
      }
      control={
        <Select
          value={props.speechEngine}
          disabled={!canWriteSettings}
          onValueChange={(value) => {
            if (value === "builtin" || value === "hex") {
              updateSettings({ speechEngine: value });
            }
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Speech engine`} className="max-w-56">
            <SelectValue>
              {props.speechEngine === "hex" ? gt`Hex (local)` : gt`Built-in`}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            <SelectItem value="builtin">
              <T>Built-in</T>
            </SelectItem>
            <SelectItem value="hex">
              <T>Hex (local)</T>
            </SelectItem>
          </SelectPopup>
        </Select>
      }
    />
  );
}

export function HexVoiceSettings(props: { readonly prepared: PreparedConnection }) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const environmentId = props.prepared.environmentId;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const envSettings = useEnvironmentSettings(environmentId, (settings) => ({
    speechEngine: settings.speechEngine,
    hexLive: settings.hexLive,
    hexLanguage: settings.hexLanguage,
    hexModel: settings.hexModel,
    hexOtherModel: settings.hexOtherModel,
    hexOtherModelEnabled: settings.hexOtherModelEnabled,
    hexPath: settings.hexPath,
  }));

  const [hexStatus, setHexStatus] = useState<EnvironmentHexStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [hexPathDraft, setHexPathDraft] = useState(envSettings.hexPath);
  const [modelDraft, setModelDraft] = useState(envSettings.hexModel);
  const [otherModelDraft, setOtherModelDraft] = useState(envSettings.hexOtherModel);
  const [syncedSettings, setSyncedSettings] = useState({
    hexPath: envSettings.hexPath,
    hexModel: envSettings.hexModel,
    hexOtherModel: envSettings.hexOtherModel,
  });
  if (
    syncedSettings.hexPath !== envSettings.hexPath ||
    syncedSettings.hexModel !== envSettings.hexModel ||
    syncedSettings.hexOtherModel !== envSettings.hexOtherModel
  ) {
    setSyncedSettings({
      hexPath: envSettings.hexPath,
      hexModel: envSettings.hexModel,
      hexOtherModel: envSettings.hexOtherModel,
    });
    if (syncedSettings.hexPath !== envSettings.hexPath) setHexPathDraft(envSettings.hexPath);
    if (syncedSettings.hexModel !== envSettings.hexModel) setModelDraft(envSettings.hexModel);
    if (syncedSettings.hexOtherModel !== envSettings.hexOtherModel) {
      setOtherModelDraft(envSettings.hexOtherModel);
    }
  }

  const probeEpoch = useRef(0);
  const refreshStatus = useStableCallback(async (prepared: PreparedConnection, _key?: string) => {
    const epoch = ++probeEpoch.current;
    setLoading(true);
    try {
      const next = await runEnvironmentSpeech(getEnvironmentHexStatus(prepared));
      if (epoch === probeEpoch.current) setHexStatus(next);
    } catch {
      if (epoch === probeEpoch.current) setHexStatus(null);
    } finally {
      if (epoch === probeEpoch.current) setLoading(false);
    }
  });

  const statusTriggerKey = JSON.stringify([
    envSettings.hexPath,
    envSettings.hexModel,
    envSettings.hexOtherModel,
    envSettings.hexOtherModelEnabled,
    envSettings.hexLanguage,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes Hex status and catalog when the connection or Hex settings change
  useEffect(() => {
    void refreshStatus(props.prepared, statusTriggerKey);
  }, [refreshStatus, props.prepared, statusTriggerKey]);

  const isTransitionalPhase =
    hexStatus?.phase === "starting" ||
    hexStatus?.phase === "downloading" ||
    hexStatus?.phase === "loading";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls transitional Hex startup/download phases until settled
  useEffect(() => {
    if (!isTransitionalPhase) return;
    const timer = window.setInterval(() => {
      void refreshStatus(props.prepared, statusTriggerKey);
    }, 1_500);
    return () => window.clearInterval(timer);
  }, [isTransitionalPhase, refreshStatus, props.prepared, statusTriggerKey]);

  const catalogModelIds = [
    ...new Set([
      ...(hexStatus?.models.map((entry) => entry.id) ?? []),
      ...FALLBACK_HEX_MODELS,
      envSettings.hexModel,
      envSettings.hexOtherModel,
    ]),
  ].filter(Boolean);

  const phaseBadgeVariant =
    hexStatus?.phase === "ready"
      ? "secondary"
      : hexStatus?.phase === "failed" || hexStatus?.phase === "unavailable"
        ? "destructive"
        : "outline";

  return (
    <>
      <SettingsRow
        {...setting("hex-status")}
        title={gt`Hex status`}
        description={
          loading
            ? gt`Checking Hex on this environment…`
            : hexStatus
              ? `${hexStatus.message}${hexStatus.version ? ` (Hex ${hexStatus.version})` : ""}${hexStatus.resolvedPath ? ` · ${hexStatus.resolvedPath}` : ""}`
              : gt`Could not reach Hex status on this environment.`
        }
        control={
          <div className="flex items-center gap-2">
            {hexStatus ? <Badge variant={phaseBadgeVariant}>{hexStatus.phase}</Badge> : null}
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              aria-label={gt`Refresh Hex status`}
              onClick={() => void refreshStatus(props.prepared)}
            >
              <RefreshCwIcon />
            </Button>
          </div>
        }
      />

      <SettingsRow
        {...setting("hex-live")}
        title={gt`Live dictation`}
        description={gt`Show words in the message box as you speak. When off, the microphone records and Hex transcribes after you stop.`}
        control={
          <Switch
            aria-label={gt`Live dictation`}
            disabled={!canWriteSettings}
            checked={envSettings.hexLive}
            onCheckedChange={(checked) => updateSettings({ hexLive: checked })}
          />
        }
      />

      <SettingsRow
        {...setting("hex-language")}
        title={gt`Language`}
        description={gt`Auto detects the language phrase by phrase using both models. Picking a specific language locks Hex to that language.`}
        control={
          <Select
            value={envSettings.hexLanguage}
            disabled={!canWriteSettings}
            onValueChange={(value) => {
              if (HEX_LANGUAGES.includes(value as HexLanguage)) {
                updateSettings({ hexLanguage: value as HexLanguage });
              }
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Hex language`} className="max-w-56">
              <SelectValue>{HEX_LANGUAGE_LABELS[envSettings.hexLanguage]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {HEX_LANGUAGES.map((code) => (
                <SelectItem key={code} value={code}>
                  {HEX_LANGUAGE_LABELS[code]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />

      <SettingsRow
        {...setting("hex-model")}
        title={gt`Primary model`}
        description={gt`Hex catalog model id. Default is ivrit_whisper_large_v3_turbo (Hebrew).`}
        control={
          <div className="flex w-full min-w-0 flex-wrap items-center justify-end gap-1.5 @min-[32rem]/settings-row:w-auto">
            <Select
              value={envSettings.hexModel}
              disabled={!canWriteSettings}
              onValueChange={(value) => {
                if (value) updateSettings({ hexModel: value });
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Hex primary model`} className="max-w-64">
                <SelectValue>{envSettings.hexModel}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {catalogModelIds.map((id) => (
                  <SelectItem key={id} value={id}>
                    {id}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Input
              size="compact"
              aria-label={gt`Custom primary model id`}
              value={modelDraft}
              disabled={!canWriteSettings}
              className="w-44"
              onChange={(event) => setModelDraft(event.target.value)}
              onBlur={() => {
                const trimmed = modelDraft.trim();
                if (trimmed && trimmed !== envSettings.hexModel) {
                  updateSettings({ hexModel: trimmed });
                } else {
                  setModelDraft(envSettings.hexModel);
                }
              }}
            />
          </div>
        }
      />

      <SettingsRow
        {...setting("hex-other-model")}
        title={gt`Model for other languages`}
        description={gt`Loaded alongside a single-language primary model (such as ivrit) when Language is Auto so English and other languages are transcribed accurately.`}
        control={
          <div className="flex w-full min-w-0 flex-wrap items-center justify-end gap-2 @min-[32rem]/settings-row:w-auto">
            {envSettings.hexOtherModelEnabled ? (
              <Input
                size="compact"
                aria-label={gt`Model for other languages id`}
                value={otherModelDraft}
                disabled={!canWriteSettings}
                className="w-48"
                onChange={(event) => setOtherModelDraft(event.target.value)}
                onBlur={() => {
                  const trimmed = otherModelDraft.trim();
                  if (trimmed && trimmed !== envSettings.hexOtherModel) {
                    updateSettings({ hexOtherModel: trimmed });
                  } else {
                    setOtherModelDraft(envSettings.hexOtherModel);
                  }
                }}
              />
            ) : null}
            <Switch
              aria-label={gt`Enable model for other languages`}
              disabled={!canWriteSettings}
              checked={envSettings.hexOtherModelEnabled}
              onCheckedChange={(checked) => updateSettings({ hexOtherModelEnabled: checked })}
            />
          </div>
        }
      />

      <SettingsRow
        {...setting("hex-path")}
        title={gt`Hex program`}
        description={
          canManageProviders
            ? gt`Optional full path to hex.exe (or hex on macOS/Linux). Leave empty to auto-detect official and portable installs.`
            : gt`Changing the Hex executable path requires provider management permission on this environment.`
        }
        control={
          <form
            className="flex w-full min-w-0 items-center gap-1.5 @min-[32rem]/settings-row:w-auto"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canManageProviders) return;
              updateSettings({ hexPath: hexPathDraft.trim() });
            }}
          >
            <Input
              size="compact"
              aria-label={gt`Hex executable path`}
              placeholder={gt`Auto-detect`}
              value={hexPathDraft}
              disabled={!canManageProviders}
              className="min-w-0 flex-1 @min-[32rem]/settings-row:w-64"
              onChange={(event) => setHexPathDraft(event.target.value)}
            />
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={!canManageProviders || hexPathDraft.trim() === envSettings.hexPath}
            >
              <T>Save</T>
            </Button>
          </form>
        }
      />
    </>
  );
}
