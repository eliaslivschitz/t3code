// oxlint-disable-next-line effecttsgo/node-builtin-import -- A synchronous digest of rows already in memory.
import * as NodeCrypto from "node:crypto";

import type { VcsStatusLocalResult } from "@t3tools/contracts/git";

/** Tells subscribers without the working-tree rows that a row changed. */
export function workingTreeFilesDigest(
  files: VcsStatusLocalResult["workingTree"]["files"],
): string {
  return NodeCrypto.createHash("sha256")
    .update(JSON.stringify(files.map((file) => [file.path, file.insertions, file.deletions])))
    .digest("hex")
    .slice(0, 32);
}
