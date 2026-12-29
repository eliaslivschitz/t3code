import { useAtomValue } from "@effect/atom-react";
import {
  serviceHealthFile,
  serviceHealthSnapshot,
} from "@t3tools/client-runtime/state/serviceHealth";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useGT } from "gt-react";
import { Button } from "../ui/button";
import { useSettingsScope } from "./SettingsScopeContext";

export function ServiceHealthSettings() {
  const { environment } = useSettingsScope();
  const gt = useGT();
  return environment ? (
    <Report key={environment.environmentId} environmentId={environment.environmentId} />
  ) : (
    <p>{gt`Connect an environment to view service health.`}</p>
  );
}

function Report({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const home = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.homeDirectory;
  const allowed = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const query = useEnvironmentQuery(
    allowed && home
      ? projectEnvironment.readFile({ environmentId, input: serviceHealthFile(home) })
      : null,
  );
  const snapshot = allowed && home && !query.error ? serviceHealthSnapshot(query.data) : null;
  const labels = {
    ok: gt`Healthy`,
    warn: gt`Warning`,
    busy: gt`Busy`,
    off: gt`Disabled`,
    failed: gt`Check failed`,
    unknown: gt`Unknown`,
  };
  const message = !allowed
    ? gt`File read access required.`
    : query.isPending
      ? gt`Loading…`
      : gt`No readable service report on this machine.`;

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {snapshot ? gt`Last scan · ${{ time: snapshot.at }} · Not live` : message}
        </p>
        {allowed && home ? (
          <Button disabled={query.isPending} onClick={query.refresh}>{gt`Reload report`}</Button>
        ) : null}
      </div>
      {snapshot?.machines.map((machine) => (
        <section key={machine.name}>
          <h2 className="mb-2 font-semibold">
            {machine.name} {gt`Needs review: ${{ count: machine.attention }}`}
          </h2>
          <div className="divide-y rounded-xl border">
            {machine.rows.map((row) => (
              <details className="p-3 text-sm" key={row.id}>
                <summary
                  className={row.attention ? "cursor-pointer font-semibold" : "cursor-pointer"}
                >
                  {row.name} · {labels[row.level]}
                  {row.ms === null ? null : gt` · ${{ time: row.ms }} ms`}
                </summary>
                <p className="text-muted-foreground">
                  {row.owner}{" "}
                  {row.dependencies.length
                    ? gt`Depends on ${{ names: row.dependencies.join(", ") }}`
                    : null}
                </p>
              </details>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
