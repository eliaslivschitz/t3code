const { execFileSync } = require("node:child_process");
const { decide, readWorkspace } = require("./ci-changes.cjs");

function changedFiles(before) {
  if (!/^[0-9a-f]{40}$/.test(before)) return null;
  try {
    return execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", before, "HEAD"], {
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);
  } catch {
    // A shallow checkout may not contain the previous tip after a multi-commit push.
    return null;
  }
}

function plan(files) {
  const workspace = readWorkspace();
  const { affected, outputs } = decide(files, workspace, false);
  const mobile = affected.includes("@t3tools/mobile");
  const batches = [[], [], []];
  const direct = ["infra/status", "packages/project-dashboard-dom", "packages/sound-studio"];
  for (const { name, dir, hasTest } of workspace) {
    if (!affected.includes(name) || (!hasTest && !direct.includes(dir))) continue;
    if (dir.startsWith("apps/") && !["apps/desktop", "apps/marketing"].includes(dir)) continue;
    if (!/^[\w./-]+$/.test(dir)) throw new Error("Invalid workspace directory");
    // Keep the two longest package suites off the same machine.
    const index =
      dir === "packages/client-runtime" ? 0 : batches[1].length <= batches[2].length ? 1 : 2;
    batches[index].push({ dir, direct: !hasTest });
  }
  return {
    packages: batches
      .filter((items) => items.length)
      .map((items) => ({ label: items[0].dir, items })),
    mobile,
    web: outputs.test_web,
    server: outputs.test_server,
    scripts: outputs.rust || files?.some((file) => file.startsWith(".github/")) || false,
  };
}

if (require.main === module) {
  const result = plan(changedFiles(process.env.BEFORE));
  for (const [key, value] of Object.entries(result)) console.log(`${key}=${JSON.stringify(value)}`);
}

module.exports = { plan };
