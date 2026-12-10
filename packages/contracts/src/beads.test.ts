import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { BeadsProjectStatus } from "./beads.ts";

const decodeStatus = Schema.decodeSync(BeadsProjectStatus);

it("decodes a project status without thread as an empty thread list", () => {
  const status = decodeStatus({
    projectId: "project:alpha",
    state: "running",
    error: null,
    beadsDir: "/repo/alpha/.beads",
    counts: { ready: 0, inProgress: 0 },
    ready: [],
  });
  expect(status.thread).toEqual([]);
});
