// oxlint-disable effecttsgo/node-builtin-import -- Exercise snapshot cleanup against real files.
// oxlint-disable t3code/no-mock-soup-in-tests -- A failing file-handle close cannot be produced against the real filesystem.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeCrypto from "node:crypto";
import { expect, it, vi } from "@effect/vitest";

it("removes a snapshot when closing the output fails", async () => {
  vi.doMock("node:fs/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs/promises")>();
    return {
      ...actual,
      open: async (...args: Parameters<typeof actual.open>) => {
        const handle = await actual.open(...args);
        if (args[1] !== "wx") return handle;
        return {
          writeFile: handle.writeFile.bind(handle),
          close: async () => {
            await handle.close().catch(() => undefined);
            throw new Error("snapshot close failed");
          },
        };
      },
    };
  });

  const { snapshot, releases } = await import("./androidReleaseArtifact.ts");
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "release-snapshot-"));
  const artifacts = NodePath.join(root, "artifacts");
  const snapshots = NodePath.join(root, "snapshots");
  await NodeFSP.mkdir(artifacts);
  await NodeFSP.mkdir(snapshots);
  const artifactPath = NodePath.join(artifacts, "release.apk");
  const bytes = Buffer.from("test release");
  await NodeFSP.writeFile(artifactPath, bytes);
  try {
    await expect(
      snapshot(artifacts, snapshots, {
        sourceSha: "a".repeat(40),
        artifactPath,
        artifactSha256: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
        variant: "plus",
        package: releases.plus.package,
        kind: "apk",
        runtimeVersion: "runtime",
        updateCertificate: "b".repeat(64),
      }),
    ).rejects.toThrow("snapshot close failed");
    expect(await NodeFSP.readdir(snapshots)).toEqual([]);
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
