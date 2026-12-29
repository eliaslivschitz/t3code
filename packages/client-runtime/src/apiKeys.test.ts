import { type ApiKeyTarget, savedApiKey } from "@t3tools/contracts/apiKeys";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { describe, expect, it } from "vite-plus/test";

import {
  API_KEY_SERVICES,
  apiKeyForm,
  type ApiKeyMachine,
  apiKeyPatch,
  apiKeyReadiness,
  apiKeyRecipients,
  apiKeySummary,
} from "./apiKeys.ts";

const GEMINI: ApiKeyTarget = { service: "gemini" };

const machine = (
  label: string,
  settings: Partial<ServerSettings>,
  rest: Partial<ApiKeyMachine> = {},
  server: Partial<NonNullable<ApiKeyMachine["config"]>> = { apiKeys: true },
): ApiKeyMachine => ({
  environmentId: EnvironmentId.make(label),
  label,
  config: { settings: { ...DEFAULT_SERVER_SETTINGS, ...settings }, ...server },
  unavailable: null,
  canChange: true,
  check: "checking",
  ...rest,
});

const withGemini = (geminiKey: ServerSettings["decisionEngine"]["geminiKey"]) => ({
  decisionEngine: { ...DEFAULT_SERVER_SETTINGS.decisionEngine, geminiKey },
});

const targets: ReadonlyArray<ApiKeyTarget> = [
  ...API_KEY_SERVICES.map((service) => ({ service })),
  { name: "Suno" },
];

describe("apiKeyPatch", () => {
  it("saves each key where only its own service reads it", () => {
    for (const target of targets) {
      const saved = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, apiKeyPatch(target, " key "));
      expect(targets.filter((other) => savedApiKey(saved, other) !== "")).toEqual([target]);
      expect(savedApiKey(saved, target)).toBe("key");
      const removed = applyServerSettingsPatch(saved, apiKeyPatch(target, null));
      expect(savedApiKey(removed, target)).toBe("");
      expect(removed.otherApiKeys).toEqual({});
    }
  });
});

it("offers setup only when no machine can start a call", () => {
  const works = machine("works", {}, { check: { gemini: "ready" } });
  const partly = machine("partly", {}, { check: { gemini: "ready-no-search" } });
  const waiting = machine("waiting", withGemini("••••••"));
  const empty = machine("empty", {}, { check: null });
  const rejected = machine("rejected", withGemini("••••••"), { check: { gemini: "rejected-key" } });
  expect(apiKeyReadiness([empty, works], GEMINI)).toBe("ready");
  expect(apiKeyReadiness([partly], GEMINI)).toBe("ready");
  expect(apiKeyReadiness([empty, waiting], GEMINI)).toBe("checking");
  expect(apiKeyReadiness([empty, rejected], GEMINI)).toBe("setup");
  expect(apiKeyReadiness([], GEMINI)).toBe("setup");
});

describe("apiKeyRecipients", () => {
  it("leaves a secret provider's key and a machine that can't be changed alone", () => {
    const saved = machine("saved", withGemini("••••••"));
    const empty = machine("empty", {});
    const vault = machine(
      "vault",
      withGemini({ provider: SecretProviderId.make("personal"), reference: "op://Private/key" }),
    );
    const viewer = machine("viewer", withGemini("••••••"), { canChange: false });
    expect(apiKeyRecipients([saved, empty, vault, viewer], GEMINI)).toEqual({
      writable: [saved, empty],
      holding: [saved],
      kept: [vault],
      locked: [viewer],
    });
  });

  it("leaves a key alone when an administrator locks the setting it is saved in", () => {
    for (const target of targets) {
      const [[group, field]] = Object.entries(apiKeyPatch(target, "key")) as [[string, object]];
      const managed = machine(
        "managed",
        {},
        {},
        {
          apiKeys: true,
          managedPolicy: {
            organization: "Example Corp",
            lockedSettings: [`${group}.${Object.keys(field)[0]}`],
          },
        },
      );
      expect(
        targets.filter((other) => apiKeyRecipients([managed], other).locked.length > 0),
      ).toEqual([target]);
    }
  });

  it("saves only the keys T3 Code uses to a server that predates the page", () => {
    const old = machine("old", {}, {}, {});
    expect(targets.filter((target) => apiKeyRecipients([old], target).locked.length > 0)).toEqual([
      { name: "Suno" },
    ]);
  });
});

describe("apiKeyForm", () => {
  it("adds a named key only where a feature or a saved key doesn't already have that name", () => {
    const machines = [machine("Laptop", { otherApiKeys: { Suno: "••••••" } })];
    const form = (name: string, key = "sk-1") => apiKeyForm(machines, { target: null, name, key });
    expect(form(" suno ")).toMatchObject({ target: { name: "Suno" }, canSave: true });
    expect(form("openai")).toMatchObject({ target: null, canSave: false });
    expect(form("Runway")).toMatchObject({ target: { name: "Runway" }, problem: null });
    expect(form("")).toMatchObject({ canSave: false, problem: expect.any(String) });
    expect(form("", "")).toMatchObject({ canSave: false, problem: null });
  });
});

describe("apiKeySummary", () => {
  it("names the machines only when they differ", () => {
    const ready = machine("Laptop", withGemini("••••••"), { check: { gemini: "ready" } });
    const checking = machine("Server", withGemini("••••••"));
    const offline = machine("Desk", {}, { config: null, unavailable: "offline" });
    expect(apiKeySummary([ready, { ...ready, label: "Server" }], GEMINI)).toBe("Ready");
    expect(apiKeySummary([ready, checking, offline], GEMINI)).toBe(
      "\u2068Laptop\u2069: Ready\n\u2068Server\u2069: Checking…\n\u2068Desk\u2069: Offline",
    );
    // A server leaves out a service it doesn't know, or whose answer didn't settle it.
    expect(apiKeySummary([{ ...ready, check: {} }], GEMINI)).toBe("Couldn't check");
  });

  it("says where a working key comes from when it isn't saved here", () => {
    const summary = (check: ApiKeyMachine["check"]) =>
      apiKeySummary([machine("Laptop", {}, { check })], GEMINI);
    expect(summary("checking")).toBe("No key");
    expect(summary({ gemini: "missing-key" })).toBe("No key");
    expect(summary({ gemini: "ready" })).toBe("Ready · Key from the server's environment");
  });
});
