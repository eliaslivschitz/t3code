// oxlint-disable effecttsgo/node-builtin-import -- test fixture creates temporary git repos.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { git } from "./git.ts";
import type { TopGitRequestRecord, TopGitUpdateRecord } from "./records.ts";

const FIX_1 = "fix-1\n";
const FIX_2 = "fix-2\n";

export interface TopGitGateFixture {
  readonly root: string;
  readonly bottom: string;
  readonly top: string;
  readonly project: string;
  readonly base: string;
  readonly c1: string;
  readonly c2: string;
  readonly c3: string;
  readonly fix1: string;
  readonly fix2: string;
  readonly requests: readonly TopGitRequestRecord[];
  dispose: () => void;
}

const commit = (cwd: string, message: string) => {
  git(cwd, ["add", "-A"]);
  git(cwd, [
    "-c",
    "user.name=Top Git",
    "-c",
    "user.email=top-git@localhost",
    "commit",
    "-qm",
    message,
  ]);
  return git(cwd, ["rev-parse", "HEAD"]).trim();
};

/** Bottom Git is the code history. Top Git starts empty and stores only JSON records. */
export function makeTopGitGateFixture(): TopGitGateFixture {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-top-git-"));
  const bottom = NodePath.join(root, "bottom");
  const top = NodePath.join(root, "top");
  const project = NodePath.join(root, "project");
  NodeFS.mkdirSync(bottom);
  NodeFS.mkdirSync(top);
  NodeFS.mkdirSync(project);
  for (const cwd of [bottom, top, project]) {
    git(cwd, ["init", "-q"]);
  }
  NodeFS.writeFileSync(NodePath.join(bottom, "base.txt"), "base\n");
  const base = commit(bottom, "base");
  NodeFS.writeFileSync(NodePath.join(bottom, "fix-1.txt"), FIX_1);
  const c1 = commit(bottom, "REQ-1");
  NodeFS.writeFileSync(NodePath.join(bottom, "fix-2.txt"), FIX_2);
  const c2 = commit(bottom, "REQ-2");
  git(bottom, [
    "-c",
    "user.name=Top Git",
    "-c",
    "user.email=top-git@localhost",
    "revert",
    "--no-edit",
    c2,
  ]);
  const c3 = git(bottom, ["rev-parse", "HEAD"]).trim();
  const requests: readonly TopGitRequestRecord[] = [
    {
      id: "REQ-1",
      title: "REQ-1",
      sourceMessageLink: "t3-thread://req-1",
      owner: "elias",
      executingThreadIds: ["thread-req-1"],
      state: "open",
      resultId: "result-shared",
    },
    {
      id: "REQ-2",
      title: "REQ-2",
      sourceMessageLink: "t3-thread://req-2",
      owner: "elias",
      executingThreadIds: ["thread-req-2"],
      state: "open",
      resultId: "result-shared",
    },
  ];
  return {
    root,
    bottom,
    top,
    project,
    base,
    c1,
    c2,
    c3,
    fix1: FIX_1,
    fix2: FIX_2,
    requests,
    dispose: () => NodeFS.rmSync(root, { recursive: true, force: true }),
  };
}

export function requestWithState(
  requests: readonly TopGitRequestRecord[],
  id: string,
  state: TopGitRequestRecord["state"],
): readonly TopGitRequestRecord[] {
  return requests.map((request) => (request.id === id ? { ...request, state } : request));
}

export function updateRecord(
  fixture: TopGitGateFixture,
  patch: Partial<TopGitUpdateRecord> & Pick<TopGitUpdateRecord, "testedSha">,
): TopGitUpdateRecord {
  return {
    id: "update-1",
    number: 7,
    title: "Update",
    linkedRequestIds: ["REQ-1", "REQ-2"],
    requiredRequestIds: ["REQ-1", "REQ-2"],
    exclusions: [],
    evidence: [],
    state: "open",
    bottomGitRoot: fixture.bottom,
    ...patch,
  };
}

export function evidenceFor(
  fixture: TopGitGateFixture,
  requestId: "REQ-1" | "REQ-2",
  sha: string,
): TopGitUpdateRecord["evidence"][number] {
  const path = requestId === "REQ-1" ? "fix-1.txt" : "fix-2.txt";
  const content = requestId === "REQ-1" ? fixture.fix1 : fixture.fix2;
  return { requestId, sha, result: "pass", contentCheck: { path, content } };
}
