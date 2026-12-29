import { createFileRoute } from "@tanstack/react-router";
import { SkillsSettingsPanel } from "../components/settings/SkillsSettingsPanel";

export const Route = createFileRoute("/_chat/settings/skills")({
  validateSearch: (raw: Record<string, unknown>): { skill?: string | undefined } => ({
    skill:
      typeof raw.skill === "string" && raw.skill.trim().length > 0 ? raw.skill.trim() : undefined,
  }),
  component: SkillsSettingsPanel,
});
