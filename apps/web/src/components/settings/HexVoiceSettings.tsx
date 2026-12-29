import { getEnvironmentHexStatus } from "@t3tools/client-runtime/voice-input";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentHexStatus } from "@t3tools/contracts/speech";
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
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function HexVoiceSettings(props: { readonly prepared: PreparedConnection }) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const environmentId = props.prepared.environmentId;
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const envSettings = useEnvironmentSettings(environmentId, (settings) => ({
    hexLanguage: settings.hexLanguage,
    hexModel: settings.hexModel,
    hexOtherModel: settings.hexOtherModel,
    hexOtherModelEnabled: settings.hexOtherModelEnabled,
    hexPath: settings.hexPath,
  }));

  const [hexStatus, setHexStatus] = useState<EnvironmentHexStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [hexPathDraft, setHexPathDraft] = useState(envSettings.hexPath);
  const [syncedPath, setSyncedPath] = useState(envSettings.hexPath);
  if (syncedPath !== envSettings.hexPath) {
    setSyncedPath(envSettings.hexPath);
    setHexPathDraft(envSettings.hexPath);
  }

  const probeEpoch = useRef(0);
  const refreshStatus = useStableCallback(async (prepared: PreparedConnection, _key?: string) => {
    const epoch = ++probeEpoch.current;
    setLoading(true);
    const next = await runEnvironmentSpeech(getEnvironmentHexStatus(prepared)).catch(() => null);
    if (epoch === probeEpoch.current) {
      setHexStatus(next);
      setLoading(false);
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
