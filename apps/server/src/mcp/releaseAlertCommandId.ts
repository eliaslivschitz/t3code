// oxlint-disable-next-line effecttsgo/node-builtin-import -- Bind cross-transport release receipts to the exact target and text.
import * as NodeCrypto from "node:crypto";

export function releaseAlertCommandId(episode: string, target: string, text: string) {
  if (
    !/^server:android-release-alert:build:[a-f0-9]{40}:[^\r\n]{1,200}:[a-f0-9]{12}-\d+-(?:terminal|advisory)-[a-f0-9]{8}\.json(?::attempt:\d+)?$/.test(
      episode,
    )
  )
    return undefined;
  return (
    "android-release-message:" +
    NodeCrypto.createHash("sha256")
      .update(JSON.stringify([episode, target, text]))
      .digest("hex")
  );
}
