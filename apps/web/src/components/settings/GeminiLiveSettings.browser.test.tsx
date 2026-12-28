import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import "~/index.css";
import { webLiveNotebook } from "../../speech/geminiLiveNotebook";
import { GeminiLiveSettings } from "./GeminiLiveSettings";
import { SettingsScopeProvider } from "./SettingsScopeContext";
import { SettingsPageContainer } from "./settingsLayout";

const PIPELINE_KEY = "t3.assistant.pipeline.v1";

/** Live voice settings live in this browser's storage, so each test ends without any. */
async function withLiveVoice(
  body: (screen: Awaited<ReturnType<typeof render>>) => Promise<void>,
  targetId = "gemini-live",
) {
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    localStorage.clear();
    webLiveNotebook().invalidateCalls();
  });
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <SettingsPageContainer>
        <GeminiLiveSettings />
      </SettingsPageContainer>
    </SettingsScopeProvider>,
    { router: `/settings/gemini-live#${targetId}` },
  );
  await body(screen);
}

it("offers the missing key beside the provider, and only what the provider supports", async () => {
  await withLiveVoice(async (screen) => {
    expect(
      screen
        .getByRole("heading", { level: 2 })
        .elements()
        .map((heading) => heading.textContent),
    ).toEqual(["Live voice", "Pipeline", "Conversation", "Advanced", "Call history"]);
    await expect.element(screen.getByRole("group", { name: "Keys" })).toBeVisible();
    const proactive = screen.getByRole("switch", { name: "Proactive vision" });
    await expect.element(proactive).toBeVisible();

    const provider = screen.getByRole("combobox", { name: "Voice provider" });
    await provider.click();
    await page.getByRole("option", { name: "ChatGPT Live" }).click();
    await expect.element(proactive).not.toBeInTheDocument();
    await provider.click();
    await page.getByRole("option", { name: "Gemini Live" }).click();
    await expect.element(proactive).toBeVisible();
  });
});

it("opens Advanced for the custom instructions inside it", async () => {
  await withLiveVoice(async (screen) => {
    await expect
      .element(screen.getByRole("button", { name: "Advanced", exact: true }))
      .toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("Custom instructions")).toBeVisible();
  }, "live-voice-instructions");
});

it("names the applied pipeline, says when it picks the provider, and returns to the default", async () => {
  localStorage.setItem(
    PIPELINE_KEY,
    JSON.stringify({
      id: "one",
      name: "Quiet room",
      steps: { nodes: [], wires: [] },
      mode: "text",
      instructions: "",
      speak: true,
      provider: "openai",
    }),
  );
  await withLiveVoice(async (screen) => {
    await expect.element(screen.getByText("Quiet room")).toBeVisible();
    await expect
      .element(screen.getByText(/Assistant calls use the provider selected in this pipeline/))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Open in Studio" })).toBeVisible();
    await screen.getByRole("button", { name: "Use default" }).click();
    await expect.element(screen.getByText("Default", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Use default" }))
      .not.toBeInTheDocument();
    expect(localStorage.getItem(PIPELINE_KEY)).toBeNull();
  });
});

it("lets the user remove a saved pipeline that can't be read", async () => {
  localStorage.setItem(PIPELINE_KEY, "{broken");
  await withLiveVoice(async (screen) => {
    await expect.element(screen.getByText(/The saved pipeline can't be read/)).toBeVisible();
    await screen.getByRole("button", { name: "Use default" }).click();
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
    expect(localStorage.getItem(PIPELINE_KEY)).toBeNull();
  });
});

it("keeps call history to one line until it is opened or searched for", async () => {
  const saveCall = () =>
    webLiveNotebook().saveCall({
      started: Date.UTC(2026, 0, 2),
      ended: Date.UTC(2026, 0, 2, 0, 1),
      thread: "Fix the build",
      failed: false,
      usage: [],
      transcript: [{ speaker: "user", text: "Hello there" }],
    });
  saveCall();
  await withLiveVoice(async (screen) => {
    const summary = screen.getByRole("button", {
      name: /1 call on this device.*Estimated paid-tier cost/,
    });
    await expect.element(summary).toHaveAttribute("aria-expanded", "false");
    const call = screen.getByRole("button", { name: /2026.*Gemini Live/ });
    await expect.element(call).not.toBeInTheDocument();
    await summary.click();
    await call.click();
    await expect.element(page.getByRole("dialog").getByText(/Hello there/)).toBeVisible();
  });
  saveCall();
  await withLiveVoice(async (screen) => {
    await expect
      .element(screen.getByRole("button", { name: /1 call on this device/ }))
      .toHaveAttribute("aria-expanded", "true");
  }, "live-call-history");
});
