import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { IDLE_VOICE_STATE } from "../../speech/voiceInputSession";
import { ComposerDictationLevelPill, ComposerSpeechNotice } from "./ComposerSpeechButton";

it("draws the Hex level pill from the level it is given", async () => {
  await using screen = await render(
    <ComposerDictationLevelPill ownerKey="draft" live level={0.4} />,
  );
  const canvas = screen.container.querySelector("canvas");
  expect(canvas).not.toBeNull();
  // The line is sized by its host, so a collapsed canvas would draw nothing.
  expect(canvas?.getBoundingClientRect().width).toBeGreaterThan(0);
  expect(canvas?.getBoundingClientRect().height).toBeGreaterThan(0);
});

it("shows Hex's own status note while it finishes", async () => {
  await using screen = await render(
    <ComposerSpeechNotice
      state={{ ...IDLE_VOICE_STATE, phase: "transcribing" }}
      download={null}
      statusMessage="Finishing…"
      onStart={() => {}}
      onCancel={() => {}}
      onCancelDownload={() => {}}
      onSkipPostProcessing={() => {}}
    />,
  );
  await expect.element(screen.getByRole("status")).toHaveTextContent("Finishing…");
});
