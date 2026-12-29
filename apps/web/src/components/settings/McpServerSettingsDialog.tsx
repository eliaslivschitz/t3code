import {
  createMcpVariableDraft,
  draftFromMcpServer,
  emptyMcpServerDraft,
  mcpServerFromDraft,
  type McpServerDraft,
  type McpServerVariableDraft,
} from "@t3tools/client-runtime/mcp-servers";
import {
  mcpServerAvailabilityFields,
  resolveMcpServerAvailability,
  type McpServerAvailabilityMode,
  type McpServerConfig,
  type McpServerName,
} from "@t3tools/contracts/agentTools";
import * as Result from "effect/Result";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { T, useGT, useMessages, Var } from "gt-react";

import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

function VariableRowsEditor({
  idPrefix,
  label,
  addLabel,
  namePlaceholder,
  valuePlaceholder,
  rows,
  error,
  onChange,
}: {
  readonly idPrefix: string;
  readonly label: string;
  readonly addLabel: string;
  readonly namePlaceholder: string;
  readonly valuePlaceholder: string;
  readonly rows: ReadonlyArray<McpServerVariableDraft>;
  readonly error: string | undefined;
  readonly onChange: (next: ReadonlyArray<McpServerVariableDraft>) => void;
}) {
  const gt = useGT();
  const updateRow = (id: string, patch: Partial<McpServerVariableDraft>) => {
    onChange(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };
  const removeRow = (id: string) => {
    onChange(rows.filter((row) => row.id !== id));
  };
  const addRow = () => {
    onChange([...rows, createMcpVariableDraft()]);
  };

  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <Label>{label}</Label>
        <Button type="button" size="xs" variant="outline" onClick={addRow}>
          <PlusIcon className="size-3" aria-hidden />
          {addLabel}
        </Button>
      </div>
      {rows.length > 0 ? (
        <div className="grid gap-2">
          {rows.map((row, index) => {
            const keepStoredSecret = row.sensitive && row.valueRedacted && row.value.length === 0;
            const secretId = `${idPrefix}-secret-${index}`;
            return (
              <div key={row.id} className="grid gap-1.5 rounded-lg border border-border/70 p-2.5">
                <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_auto] sm:items-center">
                  <Input
                    aria-label={gt`Variable name`}
                    placeholder={namePlaceholder}
                    value={row.name}
                    onChange={(event) => updateRow(row.id, { name: event.target.value })}
                    spellCheck={false}
                  />
                  <Input
                    aria-label={gt`Variable value`}
                    type={row.sensitive ? "password" : "text"}
                    placeholder={
                      keepStoredSecret ? gt`Stored secret (leave blank to keep)` : valuePlaceholder
                    }
                    value={row.value}
                    onChange={(event) => updateRow(row.id, { value: event.target.value })}
                    spellCheck={false}
                  />
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Remove row`}
                    onClick={() => removeRow(row.id)}
                  >
                    <Trash2Icon className="size-3.5" aria-hidden />
                  </Button>
                </div>
                <div className="flex items-center gap-2">
                  <Checkbox
                    id={secretId}
                    checked={row.sensitive}
                    onCheckedChange={(checked) => {
                      const sensitive = checked === true;
                      updateRow(row.id, {
                        sensitive,
                        valueRedacted: sensitive ? row.valueRedacted : false,
                      });
                    }}
                  />
                  <Label htmlFor={secretId}>
                    <T>Store as secret</T>
                  </Label>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
      {error !== undefined ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Mounted per open, so each open starts from a fresh draft. */
export function McpServerSettingsDialog({
  onClose,
  onSave,
  scopeLabel,
  existingNames,
  existing,
  lockName = false,
}: {
  readonly onClose: () => void;
  readonly onSave: (
    entry: { readonly name: McpServerName; readonly config: McpServerConfig },
    originalName?: McpServerName,
  ) => void;
  readonly scopeLabel: string;
  readonly existingNames: ReadonlySet<string>;
  readonly existing?:
    | { readonly name: McpServerName; readonly config: McpServerConfig }
    | undefined;
  /** Inherited servers overridden at project scope keep their name so the override targets them. */
  readonly lockName?: boolean;
}) {
  const messages = useMessages();
  const gt = useGT();
  const [draft, setDraft] = useState<McpServerDraft>(
    existing ? draftFromMcpServer(existing.name, existing.config) : emptyMcpServerDraft("http"),
  );
  const [submitted, setSubmitted] = useState(false);

  const result = mcpServerFromDraft(
    draft,
    existingNames,
    existing ? { mode: "edit", name: existing.name } : { mode: "add" },
    messages,
  );
  const issues = Result.isFailure(result) ? result.failure : {};
  const nameError = submitted ? issues.name : undefined;
  const settingsUrlError = submitted ? issues.settingsUrl : undefined;
  const urlError = submitted ? issues.url : undefined;
  const commandError = submitted ? issues.command : undefined;
  const headersError = submitted ? issues.headers : undefined;
  const envError = submitted ? issues.env : undefined;
  const oauthClientIdError = submitted ? issues.oauthClientId : undefined;

  const update = (patch: Partial<McpServerDraft>) => setDraft({ ...draft, ...patch });

  const save = () => {
    setSubmitted(true);
    if (Result.isFailure(result)) return;
    onSave(result.success, existing?.name);
    onClose();
  };

  const keepStoredOAuthSecret =
    draft.oauthClientSecretSensitive &&
    draft.oauthClientSecretRedacted &&
    draft.oauthClientSecret.length === 0;

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {existing ? gt`Edit ${{ name: existing.name }}` : gt`Add MCP server`}
          </DialogTitle>
          <DialogDescription>
            <T>
              Configure an MCP server for <Var>{scopeLabel}</Var>. Changes apply to new or restarted
              agent sessions.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id="mcp-server-form"
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="mcp-server-name">
                <T>Name</T>
              </Label>
              <Input
                id="mcp-server-name"
                placeholder="lovable"
                value={draft.name}
                disabled={lockName}
                onChange={(event) => update({ name: event.target.value })}
                maxLength={48}
                spellCheck={false}
                aria-invalid={nameError !== undefined}
                aria-describedby={nameError !== undefined ? "mcp-server-name-error" : undefined}
                autoFocus={!lockName}
              />
              {nameError !== undefined ? (
                <p id="mcp-server-name-error" role="alert" className="text-xs text-destructive">
                  {nameError}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  <T>Lowercase letters, digits, hyphens, and underscores.</T>
                </p>
              )}
            </div>

            <div className="grid gap-1.5">
              <Label>
                <T>Connection type</T>
              </Label>
              <ToggleGroup
                value={[draft.transportType]}
                onValueChange={(values) => {
                  const next = values[0];
                  if (next === "http" || next === "stdio") {
                    update({ transportType: next });
                  }
                }}
              >
                <ToggleGroupItem value="http">HTTP</ToggleGroupItem>
                <ToggleGroupItem value="stdio">stdio</ToggleGroupItem>
              </ToggleGroup>
            </div>

            {draft.transportType === "http" ? (
              <>
                <div className="grid gap-1.5">
                  <Label htmlFor="mcp-server-url">URL</Label>
                  <Input
                    id="mcp-server-url"
                    placeholder="https://mcp.example.com/"
                    value={draft.url}
                    onChange={(event) => update({ url: event.target.value })}
                    spellCheck={false}
                    aria-invalid={urlError !== undefined}
                    aria-describedby={urlError !== undefined ? "mcp-server-url-error" : undefined}
                  />
                  {urlError !== undefined ? (
                    <p id="mcp-server-url-error" role="alert" className="text-xs text-destructive">
                      {urlError}
                    </p>
                  ) : null}
                </div>

                <VariableRowsEditor
                  idPrefix="mcp-header"
                  label={gt`Headers`}
                  addLabel={gt`Add header`}
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- HTTP header name example
                  namePlaceholder="Authorization"
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- HTTP Authorization header value example
                  valuePlaceholder="Bearer ..."
                  rows={draft.headers}
                  error={headersError}
                  onChange={(headers) => update({ headers })}
                />

                <div className="grid gap-3 rounded-lg border border-border/70 p-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">
                        <T>Custom OAuth client</T>
                      </p>
                      <p className="text-xs text-muted-foreground">
                        <T>
                          Optional. Only needed for servers that require a pre-registered OAuth
                          client ID.
                        </T>
                      </p>
                    </div>
                    <Switch
                      aria-label={gt`Custom OAuth client`}
                      checked={draft.oauthEnabled}
                      onCheckedChange={(oauthEnabled) => update({ oauthEnabled })}
                    />
                  </div>
                  {draft.oauthEnabled ? (
                    <div className="grid gap-3 pt-1">
                      <div className="grid gap-1.5">
                        <Label htmlFor="mcp-oauth-client-id">
                          <T>Client ID</T>
                        </Label>
                        <Input
                          id="mcp-oauth-client-id"
                          value={draft.oauthClientId}
                          onChange={(event) => update({ oauthClientId: event.target.value })}
                          spellCheck={false}
                          aria-invalid={oauthClientIdError !== undefined}
                          aria-describedby={
                            oauthClientIdError !== undefined
                              ? "mcp-oauth-client-id-error"
                              : undefined
                          }
                        />
                        {oauthClientIdError !== undefined ? (
                          <p
                            id="mcp-oauth-client-id-error"
                            role="alert"
                            className="text-xs text-destructive"
                          >
                            {oauthClientIdError}
                          </p>
                        ) : null}
                      </div>
                      <div className="grid gap-1.5">
                        <Label htmlFor="mcp-oauth-client-secret">
                          <T>Client secret (optional)</T>
                        </Label>
                        <Input
                          id="mcp-oauth-client-secret"
                          type={draft.oauthClientSecretSensitive ? "password" : "text"}
                          placeholder={
                            keepStoredOAuthSecret
                              ? gt`Stored secret (leave blank to keep)`
                              : gt`Optional`
                          }
                          value={draft.oauthClientSecret}
                          onChange={(event) => update({ oauthClientSecret: event.target.value })}
                          spellCheck={false}
                        />
                        <div className="flex items-center gap-2">
                          <Checkbox
                            id="mcp-oauth-secret-sensitive"
                            checked={draft.oauthClientSecretSensitive}
                            onCheckedChange={(checked) => {
                              const sensitive = checked === true;
                              update({
                                oauthClientSecretSensitive: sensitive,
                                oauthClientSecretRedacted: sensitive
                                  ? draft.oauthClientSecretRedacted
                                  : false,
                              });
                            }}
                          />
                          <Label htmlFor="mcp-oauth-secret-sensitive">
                            <T>Store as secret</T>
                          </Label>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>
              </>
            ) : (
              <>
                <div className="grid gap-1.5">
                  <Label htmlFor="mcp-server-command">
                    <T>Command</T>
                  </Label>
                  <Input
                    id="mcp-server-command"
                    placeholder="npx"
                    value={draft.command}
                    onChange={(event) => update({ command: event.target.value })}
                    spellCheck={false}
                    aria-invalid={commandError !== undefined}
                    aria-describedby={
                      commandError !== undefined ? "mcp-server-command-error" : undefined
                    }
                  />
                  {commandError !== undefined ? (
                    <p
                      id="mcp-server-command-error"
                      role="alert"
                      className="text-xs text-destructive"
                    >
                      {commandError}
                    </p>
                  ) : null}
                </div>

                <div className="grid gap-1.5">
                  <Label htmlFor="mcp-server-args">
                    <T>Arguments (one per line)</T>
                  </Label>
                  <Textarea
                    id="mcp-server-args"
                    rows={3}
                    placeholder={"-y\n@modelcontextprotocol/server-filesystem"}
                    value={draft.argsText}
                    onChange={(event) => update({ argsText: event.target.value })}
                    spellCheck={false}
                  />
                </div>

                <VariableRowsEditor
                  idPrefix="mcp-env"
                  label={gt`Environment variables`}
                  addLabel={gt`Add variable`}
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- environment variable name example
                  namePlaceholder="API_KEY"
                  valuePlaceholder={gt`Value`}
                  rows={draft.env}
                  error={envError}
                  onChange={(env) => update({ env })}
                />
              </>
            )}

            <div className="grid gap-1.5">
              <Label htmlFor="mcp-server-settings-url">
                <T>Settings URL (optional)</T>
              </Label>
              <Input
                id="mcp-server-settings-url"
                inputMode="url"
                placeholder="https://example.com/settings"
                value={draft.settingsUrl}
                onChange={(event) => update({ settingsUrl: event.target.value })}
                spellCheck={false}
                aria-invalid={settingsUrlError !== undefined}
                aria-describedby={
                  settingsUrlError !== undefined ? "mcp-server-settings-url-error" : undefined
                }
              />
              {settingsUrlError !== undefined ? (
                <p
                  id="mcp-server-settings-url-error"
                  role="alert"
                  className="text-xs text-destructive"
                >
                  {settingsUrlError}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  <T>Optional link to this server's web dashboard or settings page.</T>
                </p>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <Label>
                <T>Availability</T>
              </Label>
              <ToggleGroup
                variant="outline"
                size="sm"
                value={[resolveMcpServerAvailability(draft)]}
                onValueChange={(values) => {
                  const next = values[0] as McpServerAvailabilityMode | undefined;
                  if (next === "always" || next === "on-demand" || next === "off") {
                    const fields = mcpServerAvailabilityFields(next);
                    update({
                      enabled: fields.enabled,
                      onDemand: !fields.enabled && fields.onDemand === true,
                    });
                  }
                }}
              >
                <ToggleGroupItem value="always">
                  <T>Always</T>
                </ToggleGroupItem>
                <ToggleGroupItem value="on-demand">
                  <T>On demand</T>
                </ToggleGroupItem>
                <ToggleGroupItem value="off">
                  <T>Off</T>
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            type="submit"
            form="mcp-server-form"
            disabled={submitted && Result.isFailure(result)}
          >
            {existing ? <T>Save</T> : <T>Add server</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
