// @effect-diagnostics nodeBuiltinImport:off - synchronous local git and json record store.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Schema from "effect/Schema";

import { git, gitOptional } from "./git.ts";
import type { TopGitRequestRecord, TopGitUpdateRecord } from "./records.ts";

export function topGitRepoId(repositoryPath: string): string {
  return NodeCrypto.createHash("sha256")
    .update(NodePath.resolve(repositoryPath))
    .digest("hex")
    .slice(0, 20);
}

function ensureTopGitRepository(root: string): void {
  NodeFS.mkdirSync(root, { recursive: true });
  if (!NodeFS.existsSync(NodePath.join(root, ".git"))) {
    git(root, ["init", "-q"]);
  }
}

const requestPath = (requestId: string) => `requests/${requestId}.json`;
const updatePath = (updateId: string) => `updates/${updateId}.json`;

const writeJson = (root: string, relativePath: string, value: unknown) => {
  const absolute = NodePath.join(root, relativePath);
  NodeFS.mkdirSync(NodePath.dirname(absolute), { recursive: true });
  NodeFS.writeFileSync(absolute, `${JSON.stringify(value, null, 2)}\n`);
};

const commitAll = (root: string, message: string) => {
  git(root, ["add", "-A"]);
  git(root, [
    "-c",
    "user.name=Top Git",
    "-c",
    "user.email=top-git@localhost",
    "commit",
    "-qm",
    message,
  ]);
  return git(root, ["rev-parse", "HEAD"]).trim();
};

export function writeTopGitRecords(input: {
  readonly root: string;
  readonly requests: readonly TopGitRequestRecord[];
  readonly update: TopGitUpdateRecord;
  readonly message?: string;
}): { readonly revisionSha: string } {
  ensureTopGitRepository(input.root);
  for (const request of input.requests) {
    writeJson(input.root, requestPath(request.id), request);
  }
  writeJson(input.root, updatePath(input.update.id), input.update);
  return { revisionSha: commitAll(input.root, input.message ?? `Record ${input.update.id}`) };
}

const parseJson = <T>(root: string, relativePath: string, revision: string): T => {
  const text = git(root, ["show", `${revision}:${relativePath}`]);
  return JSON.parse(text) as T;
};

export interface TopGitHead {
  readonly revisionSha: string;
  readonly requests: readonly TopGitRequestRecord[];
  readonly updates: readonly TopGitUpdateRecord[];
}

export function readTopGitHead(root: string): TopGitHead {
  const revisionSha = gitOptional(root, ["rev-parse", "HEAD"])?.trim();
  if (revisionSha === undefined || revisionSha.length === 0) {
    return { revisionSha: "", requests: [], updates: [] };
  }
  const files = git(root, ["ls-tree", "-r", "--name-only", revisionSha])
    .split(/\r?\n/)
    .filter((name) => name.length > 0);
  const requests = files
    .filter((name) => name.startsWith("requests/") && name.endsWith(".json"))
    .map((name) => parseJson<TopGitRequestRecord>(root, name, revisionSha));
  const updates = files
    .filter((name) => name.startsWith("updates/") && name.endsWith(".json"))
    .map((name) => parseJson<TopGitUpdateRecord>(root, name, revisionSha));
  return { revisionSha, requests, updates };
}

export class TopGitRevisionError extends Schema.TaggedError<TopGitRevisionError>()(
  "TopGitRevisionError",
  {
    message: Schema.String,
  },
) {}

/** Compare-and-write of the update record. Does not merge branches. */
export function writeTopGitUpdate(input: {
  readonly root: string;
  readonly expectedHeadSha: string;
  readonly update: TopGitUpdateRecord;
  readonly message: string;
}): { readonly revisionSha: string } {
  const head = git(input.root, ["rev-parse", "HEAD"]).trim();
  if (head !== input.expectedHeadSha) {
    throw new TopGitRevisionError({ message: "The Top Git record changed." });
  }
  writeJson(input.root, updatePath(input.update.id), input.update);
  return { revisionSha: commitAll(input.root, input.message) };
}
