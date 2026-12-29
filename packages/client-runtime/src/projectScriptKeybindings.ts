import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type KeybindingCommand,
  type KeybindingRule,
  type ResolvedKeybindingsConfig,
  SCRIPT_RUN_COMMAND_PATTERN,
} from "@t3tools/contracts/keybindings";
import type { ProjectScript } from "@t3tools/contracts/project";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import * as Schema from "effect/Schema";

const isScriptRunCommand = Schema.is(SCRIPT_RUN_COMMAND_PATTERN);

export function commandForProjectScript(scriptId: string): KeybindingCommand | null {
  const command = `script.${scriptId}.run`;
  return isScriptRunCommand(command) ? command : null;
}

/** The shortcuts of a command that apply everywhere, in the order they are saved: the last one wins. */
export function keybindingRulesForCommand(
  keybindings: ResolvedKeybindingsConfig,
  command: KeybindingCommand | null,
): readonly KeybindingRule[] {
  if (command === null) return [];
  return keybindings.flatMap((binding) => {
    if (binding.command !== command || binding.whenAst) return [];
    const { modKey, ctrlKey, metaKey, altKey, shiftKey, key } = binding.shortcut;
    const parts = [
      ...(modKey ? ["mod"] : []),
      ...(ctrlKey ? ["ctrl"] : []),
      ...(metaKey ? ["meta"] : []),
      ...(altKey ? ["alt"] : []),
      ...(shiftKey ? ["shift"] : []),
      key === " " ? "space" : key === "escape" ? "esc" : key,
    ];
    return [{ key: parts.join("+"), command }];
  });
}

export function keybindingValueForCommand(
  keybindings: ResolvedKeybindingsConfig,
  command: KeybindingCommand | null,
): string | null {
  return keybindingRulesForCommand(keybindings, command).at(-1)?.key ?? null;
}

/**
 * Shortcuts belong to an action's id in the whole environment. This tells whether a list other than
 * the one of `projectId` (`null` is the environment's own) still has the action, so that deleting it
 * there has to leave its shortcut.
 */
export function isProjectScriptElsewhere(input: {
  readonly scriptId: string;
  readonly projectId: ProjectId | null;
  readonly settings: ServerSettings;
  /** The projects of that environment. */
  readonly projects: readonly {
    readonly id: ProjectId;
    readonly scripts: readonly ProjectScript[];
  }[];
}): boolean {
  const { scriptId, projectId, settings, projects } = input;
  const has = (scripts: readonly ProjectScript[] | undefined) =>
    scripts?.some((script) => script.id === scriptId) === true;
  return (
    (projectId !== null && has(settings.defaultProjectScripts)) ||
    Object.entries(settings.projectSettingsOverrides).some(
      ([id, entry]) => id !== projectId && has(entry.defaultProjectScripts),
    ) ||
    projects.some((other) => other.id !== projectId && has(resolveProjectScripts(settings, other)))
  );
}
