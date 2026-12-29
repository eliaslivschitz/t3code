import {
  ADAPTIVE_DEVELOPMENT_PUBLICATIONS as PUBLISHED,
  AdaptiveDevelopmentPipeline,
  AdaptiveDevelopmentPublication,
  DEFAULT_ADAPTIVE_DEVELOPMENT_PIPELINE,
} from "@t3tools/contracts/adaptiveDevelopment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { StudioCanvas } from "@t3tools/contracts/studioCanvases";
import { magicComposerProjectKey } from "@t3tools/shared/magicComposer";
import { canvasesBeyond, joinCanvases, type Canvases } from "@t3tools/shared/studioCanvases";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";

import { pipelinesFromOutside } from "../camera/pipelines.ts";
import { environmentDisplayLabel } from "../connection/routes.ts";
import type { EnvironmentProject } from "../state/models.ts";
import type { StudioCanvasOps, StudioCanvasTopics } from "./canvasesProtocol.ts";
import {
  extrasOf,
  namedOf,
  newWriter,
  pipelinesOf,
  withExtras,
  withNamed,
  withPipelines,
  type CanvasNames,
} from "./canvases.ts";
import { applyChanges, isItems } from "./changes.ts";
import type { StudioChange, StudioValues } from "./coreProtocol.ts";
import { Changes, command, first, follow, JsonValue, Paths, valueOf } from "./coreHandlers.ts";
import {
  StudioError,
  type OpHandlers,
  type StudioCall,
  type StudioHost,
  type TopicHandlers,
} from "./host.ts";

type Projects = readonly EnvironmentProject[];

const PIPELINES = "camera.pipelines";
const DRAFTS = "development.drafts";
const isDraft = Schema.is(AdaptiveDevelopmentPipeline);
const isPublication = Schema.is(AdaptiveDevelopmentPublication);
/** `extras.threads` as `["extras", "threads"]`. The second part can hold more dots. */
const partsOf = (path: string) => {
  const dot = path.indexOf(".");
  return [path.slice(0, dot), path.slice(dot + 1)] as const;
};
const offered = (host: StudioHost) => host.canvases !== undefined;
const canvasesOf = ({ host, environmentId }: StudioCall) =>
  host.canvases!.canvases({ environmentId, input: {} });
/**
 * What a canvas goes by. One of a project goes by the name that the project has on every computer.
 * Two projects with one repository each keep the cards that are added to them.
 */
function namesOf(canvas: string, { environmentId }: StudioCall, projects: Projects): CanvasNames {
  const slash = canvas.indexOf("/"),
    here = projects.filter((project) => project.environmentId === environmentId),
    project = here.find(({ id }) => slash > 0 && id === canvas.slice(slash + 1));
  if (!project) return [canvas];
  const name = magicComposerProjectKey(project),
    shared = `${canvas.slice(0, slash)}/${name}`,
    isOnly = here.filter((other) => magicComposerProjectKey(other) === name).length === 1;
  return isOnly ? [shared, canvas] : [canvas, shared];
}
function valueAt(all: Canvases, path: string, call: StudioCall, projects: Projects): unknown {
  if (path === PIPELINES) return pipelinesOf(all);
  if (path === "development.template") return DEFAULT_ADAPTIVE_DEVELOPMENT_PIPELINE;
  if (path === DRAFTS) return namedOf(all, DRAFTS).canvases.filter(isDraft);
  if (path === PUBLISHED) return namedOf(all, PUBLISHED).canvases.filter(isPublication);
  const [part, name] = partsOf(path);
  if (part === "named") return namedOf(all, name).canvases;
  if (part === "gone") return namedOf(all, name).deleted;
  return part === "extras" ? extrasOf(all, namesOf(name, call, projects)) : null;
}
const values = (
  all: Canvases,
  paths: readonly string[],
  call: StudioCall,
  projects: Projects,
): StudioValues =>
  JSON.parse(
    JSON.stringify(
      Object.fromEntries(paths.map((path) => [path, valueAt(all, path, call, projects)])),
    ),
  ) as StudioValues;

/** One for each computer. Its saves wait for each other, and each knows what the last one made. */
interface Writer {
  who: string;
  saved: readonly StudioCanvas[];
  last: Promise<unknown>;
}
const writers = new Map<EnvironmentId, Writer>();

async function save(call: StudioCall, writer: Writer, changes: readonly StudioChange[]) {
  const { host, environmentId } = call,
    paths = changes.map(({ path }) => path),
    projects = host.registry.get(host.projects.projectsAtom);
  const computer = host.registry.get(host.presentations.presentationsAtom).get(environmentId);
  if (!computer?.serverConfig?.environment.capabilities.studioCanvases)
    throw new StudioError("outdated", "That computer cannot keep canvases yet");

  const all = joinCanvases(await first(call, canvasesOf(call), valueOf), writer.saved),
    current = values(all, paths, call, projects),
    merged = applyChanges(current, changes);
  if (merged.conflicts)
    throw new StudioError("conflict", "Someone changed this meanwhile", current);
  const { label } = computer.serverConfig.environment,
    by = environmentDisplayLabel(computer.entry.target.label, label),
    // oxlint-disable-next-line effecttsgo/global-date -- The studio's handlers run outside Effect.
    made = { who: writer.who, by, now: Date.now() };
  let next = all;
  for (const path of paths) {
    const value = merged.values[path] ?? [],
      [part, name] = partsOf(path);
    if (path === PIPELINES) {
      const pipelines = pipelinesFromOutside(value);
      if (!pipelines)
        throw new StudioError("unsupported", "The camera cannot run one of these pipelines");
      next = withPipelines(next, pipelinesOf(all), pipelines, made);
    } else if (path === DRAFTS || path === PUBLISHED) {
      const valid = path === DRAFTS ? isDraft : isPublication;
      if (!isItems(value) || !value.every(valid))
        throw new StudioError("unsupported", "Invalid development pipeline");
      // A newer client may have saved a definition this version cannot open.
      const unknown = namedOf(all, path).canvases.filter((item) => !valid(item));
      if (unknown.some((item) => value.some((v) => v.id === item.id)))
        throw new StudioError("outdated", "This pipeline needs a newer client");
      next = withNamed(next, path, [...value, ...unknown], made);
    } else if (part === "named" && isItems(value)) next = withNamed(next, name, value, made);
    else if (part === "extras" && isItems(value))
      next = withExtras(next, namesOf(name, call, projects), value, made);
    else throw new StudioError("unsupported", `The studio cannot save this in ${path}`);
  }
  const canvases = canvasesBeyond(next, all);
  if (canvases.length === 0) return current;
  writer.saved = (await command(call, host.canvases!.put, { canvases })).canvases;
  return values(joinCanvases(all, writer.saved), paths, call, projects);
}

const hasLocalCanvases = (host: StudioHost) => host.localCanvases !== undefined;
const FeatureInput = Schema.Struct({ feature: Schema.String });
const LocalShelfUpdateInput = Schema.Struct({
  feature: Schema.String,
  put: Schema.optionalKey(Schema.Array(JsonValue)),
  remove: Schema.optionalKey(Schema.Array(Schema.String)),
  drop: Schema.optionalKey(Schema.Array(Schema.String)),
  undrop: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const canvasOps: OpHandlers<StudioCanvasOps> = {
  "canvases.local.read": {
    local: true,
    offered: hasLocalCanvases,
    input: FeatureInput,
    run: ({ host }, { feature }) => host.localCanvases!.read(feature),
  },
  "canvases.local.update": {
    local: true,
    offered: hasLocalCanvases,
    input: LocalShelfUpdateInput,
    run: ({ host }, patch) => host.localCanvases!.update(patch),
  },
  "canvases.save": {
    offered,
    input: Changes,
    run: (call, { changes }) => {
      const writer = writers.get(call.environmentId) ?? {
        who: newWriter(),
        saved: [],
        last: Promise.resolve(),
      };
      writers.set(call.environmentId, writer);
      const saved = writer.last.then(() => save(call, writer, changes));
      writer.last = saved.catch(() => {
        // It may have arrived all the same, and then the next edit is not one that has seen it.
        writer.who = newWriter();
      });
      return saved;
    },
  },
};

export const canvasTopics: TopicHandlers<StudioCanvasTopics> = {
  canvases: {
    offered,
    input: Paths,
    watch: (call, { paths }, emit) => {
      const { host, environmentId } = call;
      const known = Atom.make((get) => {
        const config = get(host.presentations.presentationsAtom).get(environmentId)?.serverConfig;
        if (!config) return null;
        if (!config.environment.capabilities.studioCanvases) return AsyncResult.success({});
        const projects = get(host.projects.projectsAtom);
        return AsyncResult.map(get(canvasesOf(call)), (all) => values(all, paths, call, projects));
      });
      return follow(host, known, emit, (result) => result && valueOf(result));
    },
  },
};
