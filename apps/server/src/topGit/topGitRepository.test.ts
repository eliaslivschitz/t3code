// oxlint-disable effecttsgo/node-builtin-import -- test reads temporary git fixture files.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";

import { git } from "./git.ts";
import { makeTopGitGateFixture, updateRecord } from "./topGitFixture.ts";
import { readTopGitHead, writeTopGitRecords } from "./topGitRepository.ts";

describe("topGitRepository", () => {
  it("commits two requests and one update into the Top Git repo and reads them from HEAD", () => {
    const fixture = makeTopGitGateFixture();
    const product = NodePath.resolve(import.meta.dirname, "../../../..");
    const productHead = git(product, ["rev-parse", "HEAD"]).trim();
    try {
      const update = updateRecord(fixture, {
        testedSha: fixture.c2,
        evidence: [],
      });
      const written = writeTopGitRecords({
        root: fixture.top,
        requests: fixture.requests,
        update,
      });
      NodeFS.mkdirSync(NodePath.join(fixture.top, "requests"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(fixture.top, "requests", "REQ-1.json"), "dirty\n");
      const head = readTopGitHead(fixture.top);
      assert.strictEqual(head.revisionSha, written.revisionSha);
      assert.deepStrictEqual(head.requests.map((request) => request.id).toSorted(), [
        "REQ-1",
        "REQ-2",
      ]);
      assert.strictEqual(head.updates.length, 1);
      assert.strictEqual(head.updates[0]?.id, "update-1");
      assert.strictEqual(head.updates[0]?.testedSha, fixture.c2);
      assert.strictEqual(head.requests[0]?.resultId, "result-shared");
      const files = git(fixture.top, ["ls-tree", "-r", "--name-only", "HEAD"]);
      assert.equal(files.includes("fix-1.txt"), false);
      assert.equal(files.includes("fix-2.txt"), false);
      assert.strictEqual(git(product, ["rev-parse", "HEAD"]).trim(), productHead);
    } finally {
      fixture.dispose();
    }
  });
});
