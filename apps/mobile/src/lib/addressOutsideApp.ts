import type { Discovery } from "@t3tools/client-runtime/relay";
import { isSharedAddressSpaceHost, isTailnetHost } from "@t3tools/shared/hostClassification";

import { isEmbeddedTailscaleAvailable } from "./native/tailnet";

/**
 * A server address for something outside this app, such as the phone's browser. That cannot use the
 * Tailscale in here, so it gets the T3 Connect address when that one works.
 */
export function addressOutsideApp(
  { environments }: Discovery.RelayEnvironmentDiscoveryState,
  environmentId: string,
  address: string,
): string {
  const { hostname, pathname, search, hash } = new URL(address);
  const onTailscale = isTailnetHost(hostname) || isSharedAddressSpaceHost(hostname);
  if (!onTailscale || !isEmbeddedTailscaleAvailable()) return address;
  const connect = environments.get(environmentId);
  if (!connect || connect.availability === "offline" || connect.availability === "error") {
    return address;
  }
  return new URL(pathname + search + hash, connect.environment.endpoint.httpBaseUrl).href;
}
