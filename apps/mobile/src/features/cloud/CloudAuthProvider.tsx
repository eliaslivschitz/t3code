import { ClerkProvider, getClerkInstance } from "@clerk/expo";
import { resourceCache } from "@clerk/expo/resource-cache";
import { tokenCache } from "@clerk/expo/token-cache";
import type { ReactNode } from "react";

import { cloudAccountService, deactivateCloudRelayAccount } from "./cloudAccountService";
import { resolveCloudPublicConfig } from "./publicConfig";

const cloudConfig = resolveCloudPublicConfig();
// Build-time constant: null when this build has no cloud config.
const publishableKey = cloudConfig.relay.url ? cloudConfig.clerk.publishableKey : null;

const clerk = publishableKey
  ? getClerkInstance({ publishableKey, tokenCache, __experimental_resourceCache: resourceCache })
  : null;
if (clerk) {
  // The same native singleton ClerkProvider renders with, so the service
  // observes it for the app's lifetime without a React subscription. Clerk
  // reads the resource cache only when this creates the singleton; without
  // it, a launch load that fails offline is never retried.
  cloudAccountService.attach(clerk);
  // ClerkProvider can mount while loadCloudAccount still loads, and Clerk would set itself up twice.
  const load = clerk.load;
  let loading: ReturnType<typeof load> | null = null;
  clerk.load = (options) =>
    (loading ??= load(options).finally(() => {
      loading = null;
    }));
} else {
  // Without cloud config no account can ever activate, so drop anything a
  // previous build with cloud enabled left registered.
  deactivateCloudRelayAccount();
}

/**
 * Loads the saved account for a window that opens without App. Not with a ClerkProvider of its own:
 * each one wraps the singleton and replaces its token cache, and closing it does not give them back.
 */
export function loadCloudAccount(): void {
  if (!clerk || clerk.loaded) return;
  // The options of ClerkProvider, which does not load again once this is done.
  void clerk
    .load({
      standardBrowser: false,
      experimental: { rethrowOfflineNetworkErrors: true, runtimeEnvironment: "headless" },
    })
    .catch(() => {});
}

export function CloudAuthProvider(props: { readonly children: ReactNode }) {
  if (!publishableKey) {
    return props.children;
  }

  return (
    <ClerkProvider
      publishableKey={publishableKey}
      tokenCache={tokenCache}
      __experimental_resourceCache={resourceCache}
    >
      {props.children}
    </ClerkProvider>
  );
}
