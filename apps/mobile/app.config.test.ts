import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow("Unknown APP_VARIANT.");
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["development", "com.t3tools.t3code.dev"],
  ["preview", "com.t3tools.t3code.preview"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});

it("ships the working T3 Connect configuration in a clean personal Plus build", async () => {
  const config = await loadConfig("plus");
  expect(config.extra?.relay).toEqual({ url: "https://relay.t3.codes" });
  expect(config.extra?.clerk).toEqual({
    publishableKey: "pk_live_Y2xlcmsudDMuY29kZXMk",
    jwtTemplate: "t3-relay",
  });
});

it("routes Plus updates to its own channel and requires a matching native runtime", async () => {
  const config = await loadConfig("plus");
  expect(config.updates?.url).toBe("https://updates.t3plus.invalid/manifest");
  expect(config.updates?.checkAutomatically).toBe("NEVER");
  expect(config.updates?.codeSigningCertificate).toBeTruthy();
  expect(config.updates?.enabled).toBe(true);
  expect(config.updates?.requestHeaders).toEqual({ "expo-channel-name": "plus" });
  expect(config.runtimeVersion).toEqual({ policy: "fingerprint" });
});

it("imports signed Lite updates explicitly using the Lite channel and key", async () => {
  const config = await loadConfig("lite");
  expect(config.updates).toMatchObject({
    enabled: true,
    url: "https://updates.t3lite.invalid/manifest",
    codeSigningCertificate: "./native/update-archive/lite-certificate.pem",
    checkAutomatically: "NEVER",
    fallbackToCacheTimeout: 0,
    requestHeaders: { "expo-channel-name": "lite" },
  });
  expect(config.runtimeVersion).toEqual({ policy: "fingerprint" });
});
