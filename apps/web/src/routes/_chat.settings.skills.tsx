import { createFileRoute } from "@tanstack/react-router";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { SkillsSettingsPanel } from "../components/settings/SkillsSettingsPanel";

export const Route = createFileRoute("/_chat/settings/skills")({
  validateSearch: (
    raw: Record<string, unknown>,
  ): {
    skill?: string | undefined;
    /** The settings thread the skill was opened from. */
    thread?: ThreadId | undefined;
  } => ({
    skill:
      typeof raw.skill === "string" && raw.skill.trim().length > 0 ? raw.skill.trim() : undefined,
    thread:
      typeof raw.thread === "string" && raw.thread.length > 0
        ? (raw.thread as ThreadId)
        : undefined,
  }),
  component: SkillsSettingsPanel,
});
