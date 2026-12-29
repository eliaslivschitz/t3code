// oxlint-disable effecttsgo/global-timers -- Runs beside a message handler, outside any Effect fiber.
import { CameraTakeListInput, type CameraTakeRun } from "@t3tools/contracts/cameraTakes";
import * as Schema from "effect/Schema";

import type { StudioCameraOps, StudioCameraTopics } from "./cameraProtocol.ts";
import { Changes, follow, JsonValue, Paths, valueOf } from "./coreHandlers.ts";
import {
  StudioError,
  type Emit,
  type OpHandlers,
  type StudioCall,
  type StudioHost,
  type TopicHandlers,
} from "./host.ts";

const hasPhone = (host: StudioHost) => host.phone !== undefined;
const hasCamera = (host: StudioHost) => host.phone?.camera !== undefined;

/** Reads again after every change on the phone, and drops an answer that a newer one overtook. */
function followPhone<Data>(host: StudioHost, read: () => Promise<Data>, emit: Emit<Data>) {
  let latest = 0,
    answered = false;
  const again = () => {
    const mine = (latest += 1);
    void read().then(
      (data) => {
        if (mine !== latest) return;
        answered = true;
        emit(data);
      },
      // What came before is still the last thing that is known.
      (error: unknown) => {
        if (mine === latest && !answered) emit.lose(error);
      },
    );
  };
  const stop = host.phone!.onChanged(again);
  again();
  return () => {
    latest = -1;
    stop();
  };
}

/** With nothing in work only a new video changes the list, and each answer holds all the prompts. */
const WORKING_MS = 5_000,
  QUIET_MS = 20_000;
/** Steps of a post that go on without the owner. The others wait for them, or are over. */
const POSTING: readonly string[] = ["writing", "approved", "uploading"];
const inWork = ({ status, workerPending, instagram }: CameraTakeRun) =>
  workerPending === true ||
  (status !== "transcribed" && status !== "ready" && status !== "failed") ||
  (instagram !== null && POSTING.includes(instagram.status));

/** Reads the list again and again, for as long as somebody looks at it. */
function followTakes(
  { host, environmentId }: StudioCall,
  input: CameraTakeListInput,
  emit: Emit<readonly CameraTakeRun[]>,
) {
  const takes = host.cameraTakes.takes({ environmentId, input });
  let next: ReturnType<typeof setTimeout> | undefined;
  const stop = follow(host, takes, emit, (answer) => {
    const list = valueOf(answer);
    clearTimeout(next);
    if (!answer.waiting)
      next = setTimeout(
        () => host.registry.refresh(takes),
        list?.some(inWork) ? WORKING_MS : QUIET_MS,
      );
    // An older server does not know the filter and answers with another video.
    if (input.takeId !== undefined && list?.some((take) => take.takeId !== input.takeId)) {
      emit.lose(new StudioError("outdated", "That computer cannot show one video"));
      return null;
    }
    return list;
  });
  return () => {
    clearTimeout(next);
    stop();
  };
}

export const cameraOps: OpHandlers<StudioCameraOps> = {
  "phone.save": {
    local: true,
    offered: hasPhone,
    input: Changes,
    run: ({ host }, { changes }) => host.phone!.save(changes),
  },
  "camera.frames": {
    local: true,
    offered: hasCamera,
    input: Schema.Struct({
      views: Schema.Array(
        Schema.Struct({ id: Schema.String, effect: Schema.Boolean, width: Schema.Int }),
      ),
    }),
    run: ({ host }, { views }) => host.phone!.camera!.frames(views),
  },
};

export const cameraTopics: TopicHandlers<StudioCameraTopics> = {
  "camera.takes": {
    input: CameraTakeListInput,
    watch: followTakes,
  },
  phone: {
    local: true,
    offered: hasPhone,
    input: Paths,
    watch: ({ host }, { paths }, emit) => followPhone(host, () => host.phone!.read(paths), emit),
  },
  "camera.live": {
    local: true,
    offered: hasCamera,
    input: Schema.Struct({ pipeline: JsonValue }),
    watch: ({ host }, { pipeline }, emit) => host.phone!.camera!.follow(pipeline, emit),
  },
  "phone.models": {
    local: true,
    offered: hasPhone,
    input: Schema.Null,
    watch: ({ host }, _input, emit) => followPhone(host, () => host.phone!.models(), emit),
  },
};
