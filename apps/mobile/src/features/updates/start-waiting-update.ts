import * as Updates from "expo-updates";

/** Plus and Lite get signed updates from their owner's server; native code imports them. */
export const PRIVATE_UPDATES = Updates.channel === "plus" || Updates.channel === "lite";

const RESTART_MS = 5_000;

/**
 * Android can import an update into a process that has not opened the app yet, after the version to
 * start was chosen. Restart before drawing the old version, or it stays until the next launch.
 */
export async function startWaitingUpdate(): Promise<void> {
  const { isUpdatePending, restartCount } = Updates.latestContext;
  if (!PRIVATE_UPDATES || !isUpdatePending || restartCount > 0) return;
  try {
    await Updates.reloadAsync();
  } catch {
    return;
  }
  // The promise settles before the restart itself.
  await new Promise((resolve) => setTimeout(resolve, RESTART_MS));
}
