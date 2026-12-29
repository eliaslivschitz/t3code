import type { BeadsBranchLink, BeadsBranchState, BeadsTask } from "@t3tools/contracts/beads";
import { describe, expect, it } from "vite-plus/test";
import { projectTaskBoard } from "./tasks.ts";

const task = (id: string, status: string): BeadsTask => ({
  id,
  title: id,
  status,
  priority: 2,
  issueType: "task",
  assignee: null,
  ownerCloses: false,
  waitingOwner: false,
});

const link = (issueId: string, branch: string, state: BeadsBranchState): BeadsBranchLink => ({
  issueId,
  branch,
  state,
  abandonReason: state === "abandoned" ? "superseded" : null,
  linkedAt: "2026-12-14T00:00:00.000Z",
  linkedByThreadId: null,
});

const ids = (rows: ReadonlyArray<{ readonly task: BeadsTask }>) => rows.map((row) => row.task.id);

describe("projectTaskBoard", () => {
  it("is done only when closed and every linked branch is merged, gone or abandoned", () => {
    const board = projectTaskBoard(
      [
        task("working", "in_progress"),
        task("merged-not-closed", "open"),
        task("closed-unmerged", "closed"),
        task("closed-settled", "closed"),
        task("closed-no-branch", "closed"),
      ],
      [
        link("merged-not-closed", "feat/a", "merged"),
        link("closed-unmerged", "feat/b", "merged"),
        link("closed-unmerged", "feat/c", "open"),
        link("closed-settled", "feat/d", "merged"),
        link("closed-settled", "feat/e", "gone"),
        link("closed-settled", "feat/f", "abandoned"),
      ],
      true,
    );
    expect(ids(board.open)).toEqual(["working", "merged-not-closed"]);
    expect(ids(board.waiting)).toEqual(["closed-unmerged"]);
    expect(ids(board.done)).toEqual(["closed-settled", "closed-no-branch"]);
    expect(board.done[0]?.counts).toEqual({
      linked: 3,
      merged: 1,
      open: 0,
      gone: 1,
      abandoned: 1,
    });
    expect(board.waiting[0]?.counts).toMatchObject({ linked: 2, merged: 1, open: 1 });
  });

  it("marks a shared branch and names only the other tasks whose link to it is still open", () => {
    const board = projectTaskBoard(
      [task("a", "closed"), task("b", "in_progress"), task("c", "closed")],
      [
        link("a", "feat/shared", "open"),
        link("b", "feat/shared", "open"),
        link("c", "feat/shared", "abandoned"),
        // A task the server did not list still shares the branch.
        link("unlisted", "feat/shared", "open"),
        link("b", "feat/own", "open"),
      ],
      true,
    );
    const shared = board.waiting.find((row) => row.task.id === "a")?.branches[0];
    expect(shared?.sharedWith).toEqual(["b", "c", "unlisted"]);
    expect(shared?.alsoWaiting).toEqual(["b", "unlisted"]);
    // An abandoned link settles its own task even while the branch holds the others.
    expect(ids(board.done)).toEqual(["c"]);
    const own = board.open[0]?.branches.find((branch) => branch.branch === "feat/own");
    expect(own?.sharedWith).toEqual([]);
  });

  it("keeps a closed task out of Recently done while its branches are unread", () => {
    const board = projectTaskBoard(
      [task("working", "in_progress"), task("held", "closed")],
      [],
      false,
    );
    expect(ids(board.open)).toEqual(["working"]);
    expect([...ids(board.waiting), ...ids(board.done)]).toEqual([]);
  });
});
