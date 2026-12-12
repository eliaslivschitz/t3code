// oxlint-disable effecttsgo/node-builtin-import -- test reads temporary git fixture files.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";

import { evaluateTopGitUpdate } from "./evaluateTopGitUpdate.ts";
import { git } from "./git.ts";
import {
  evidenceFor,
  makeTopGitGateFixture,
  requestWithState,
  updateRecord,
  type TopGitGateFixture,
} from "./topGitFixture.ts";

const writeRecords = (fixture: TopGitGateFixture, requestsJson: string, updateJson: string) => {
  const requestsDir = NodePath.join(fixture.top, "requests");
  NodeFS.mkdirSync(requestsDir, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(requestsDir, "records.json"), requestsJson);
  NodeFS.writeFileSync(NodePath.join(fixture.top, "update.json"), updateJson);
};

describe("evaluateTopGitUpdate", () => {
  it("blocks a linked request that is neither required nor excluded, even when it is closed or merged", () => {
    const fixture = makeTopGitGateFixture();
    try {
      for (const state of ["closed", "merged"] as const) {
        const requests = requestWithState(fixture.requests, "REQ-2", state);
        const update = updateRecord(fixture, {
          testedSha: fixture.c2,
          requiredRequestIds: ["REQ-1"],
          exclusions: [],
          evidence: [evidenceFor(fixture, "REQ-1", fixture.c2)],
        });
        writeRecords(fixture, JSON.stringify(requests), JSON.stringify(update));
        const names = git(fixture.top, ["ls-files", "--others", "--exclude-standard"])
          .split(/\r?\n/)
          .filter((name) => name.length > 0);
        assert.deepStrictEqual(names.toSorted(), ["requests/records.json", "update.json"]);
        assert.strictEqual(
          git(fixture.bottom, ["merge-base", "--is-ancestor", fixture.c1, fixture.c2]).length >= 0,
          true,
        );
        const result = evaluateTopGitUpdate({
          bottomGitRoot: fixture.bottom,
          update: JSON.parse(
            NodeFS.readFileSync(NodePath.join(fixture.top, "update.json"), "utf8"),
          ),
          requests: JSON.parse(
            NodeFS.readFileSync(NodePath.join(fixture.top, "requests", "records.json"), "utf8"),
          ),
        });
        assert.deepStrictEqual(result, {
          status: "blocked",
          requestId: "REQ-2",
          reason: "missing",
        });
      }
    } finally {
      fixture.dispose();
    }
  });

  it("blocks when evidence is stamped on an older SHA even though both files are in the tested commit", () => {
    const fixture = makeTopGitGateFixture();
    try {
      assert.strictEqual(git(fixture.bottom, ["show", `${fixture.c2}:fix-1.txt`]), fixture.fix1);
      assert.strictEqual(git(fixture.bottom, ["show", `${fixture.c2}:fix-2.txt`]), fixture.fix2);
      const update = updateRecord(fixture, {
        testedSha: fixture.c2,
        evidence: [
          evidenceFor(fixture, "REQ-1", fixture.c1),
          evidenceFor(fixture, "REQ-2", fixture.c2),
        ],
      });
      const result = evaluateTopGitUpdate({
        bottomGitRoot: fixture.bottom,
        update,
        requests: fixture.requests,
      });
      assert.deepStrictEqual(result, {
        status: "blocked",
        requestId: "REQ-1",
        reason: "evidence-mismatch",
      });
    } finally {
      fixture.dispose();
    }
  });

  it("blocks when a revert removes the file even though the fix commit is still an ancestor", () => {
    const fixture = makeTopGitGateFixture();
    try {
      assert.strictEqual(
        git(fixture.bottom, ["merge-base", "--is-ancestor", fixture.c2, fixture.c3]),
        "",
      );
      let missing = false;
      try {
        git(fixture.bottom, ["show", `${fixture.c3}:fix-2.txt`]);
      } catch {
        missing = true;
      }
      assert.strictEqual(missing, true);
      const update = updateRecord(fixture, {
        testedSha: fixture.c3,
        evidence: [
          evidenceFor(fixture, "REQ-1", fixture.c3),
          evidenceFor(fixture, "REQ-2", fixture.c3),
        ],
      });
      const result = evaluateTopGitUpdate({
        bottomGitRoot: fixture.bottom,
        update,
        requests: fixture.requests,
      });
      assert.deepStrictEqual(result, {
        status: "blocked",
        requestId: "REQ-2",
        reason: "content-mismatch",
      });
    } finally {
      fixture.dispose();
    }
  });

  it("passes when both evidence rows match the tested SHA and its tree, and when an exclusion has a reason", () => {
    const fixture = makeTopGitGateFixture();
    try {
      const ready = evaluateTopGitUpdate({
        bottomGitRoot: fixture.bottom,
        update: updateRecord(fixture, {
          testedSha: fixture.c2,
          evidence: [
            evidenceFor(fixture, "REQ-1", fixture.c2),
            evidenceFor(fixture, "REQ-2", fixture.c2),
          ],
        }),
        requests: fixture.requests,
      });
      assert.deepStrictEqual(ready, { status: "ready" });

      const excluded = evaluateTopGitUpdate({
        bottomGitRoot: fixture.bottom,
        update: updateRecord(fixture, {
          testedSha: fixture.c3,
          requiredRequestIds: ["REQ-1"],
          exclusions: [{ requestId: "REQ-2", reason: "reverted on purpose" }],
          evidence: [evidenceFor(fixture, "REQ-1", fixture.c3)],
        }),
        requests: fixture.requests,
      });
      assert.deepStrictEqual(excluded, { status: "ready" });

      const emptyReason = evaluateTopGitUpdate({
        bottomGitRoot: fixture.bottom,
        update: updateRecord(fixture, {
          testedSha: fixture.c3,
          requiredRequestIds: ["REQ-1"],
          exclusions: [{ requestId: "REQ-2", reason: "" }],
          evidence: [evidenceFor(fixture, "REQ-1", fixture.c3)],
        }),
        requests: fixture.requests,
      });
      assert.deepStrictEqual(emptyReason, {
        status: "blocked",
        requestId: "REQ-2",
        reason: "empty-exclusion",
      });

      const emptyRequests = evaluateTopGitUpdate({
        bottomGitRoot: fixture.bottom,
        update: updateRecord(fixture, {
          testedSha: fixture.c2,
          linkedRequestIds: [],
          requiredRequestIds: [],
          evidence: [],
        }),
        requests: fixture.requests,
      });
      assert.deepStrictEqual(emptyRequests, {
        status: "blocked",
        requestId: "update-1",
        reason: "missing",
      });

      const unverified = evaluateTopGitUpdate({
        bottomGitRoot: fixture.bottom,
        update: updateRecord(fixture, {
          testedSha: fixture.c2,
          evidence: [],
        }),
        requests: fixture.requests,
      });
      assert.deepStrictEqual(unverified, {
        status: "blocked",
        requestId: "REQ-1",
        reason: "unverified",
      });

      const observedFailure = evaluateTopGitUpdate({
        bottomGitRoot: fixture.bottom,
        update: updateRecord(fixture, {
          testedSha: fixture.c2,
          evidence: [
            { requestId: "REQ-1", sha: fixture.c2, result: "fail" },
            evidenceFor(fixture, "REQ-2", fixture.c2),
          ],
        }),
        requests: fixture.requests,
      });
      assert.deepStrictEqual(observedFailure, {
        status: "blocked",
        requestId: "REQ-1",
        reason: "evidence-failed",
      });
    } finally {
      fixture.dispose();
    }
  });
});
