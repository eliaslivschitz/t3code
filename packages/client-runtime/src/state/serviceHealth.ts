import type { ProjectReadFileResult } from "@t3tools/contracts/project";
import * as Schema from "effect/Schema";

const Snapshot = Schema.Struct({
  at: Schema.String,
  services: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      machine: Schema.String,
      level: Schema.Literals(["ok", "off", "busy", "warn", "unknown", "failed"]),
      ms: Schema.NullOr(Schema.Number),
      owner: Schema.String,
      dependencies: Schema.Array(Schema.String),
    }),
  ),
});

const decode = Schema.decodeSync(Schema.fromJsonString(Snapshot));

export function serviceHealthFile(home: string) {
  return { cwd: home, relativePath: ".t3/tools/service-monitor/status.json", allowMissing: true };
}

export function serviceHealthSnapshot(file: ProjectReadFileResult | null) {
  if (!file || file.exists === false || file.truncated) return null;
  try {
    const result = decode(file.contents);
    if (
      !Number.isFinite(Date.parse(result.at)) ||
      result.services.length === 0 ||
      result.services.length > 200
    )
      return null;
    const names = new Map(result.services.map((row) => [row.id, row.name]));
    const rows = result.services
      .map((row) => ({
        ...row,
        attention: row.level === "failed" || row.level === "unknown" || row.level === "warn",
        dependencies: row.dependencies.map((id) => names.get(id) ?? id),
      }))
      .sort((a, b) => Number(b.attention) - Number(a.attention));
    return {
      at: new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "medium" }).format(
        Date.parse(result.at),
      ),
      machines: Array.from(new Set(result.services.map((row) => row.machine)), (name) => ({
        name,
        rows: rows.filter((row) => row.machine === name),
        attention: rows.filter((row) => row.machine === name && row.attention).length,
      })),
    };
  } catch {
    return null;
  }
}
