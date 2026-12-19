import { foldSearchQuery, rankSearchItems, scoreSearchTerms } from "@t3tools/shared/paletteSearch";
import { msg, type Msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";

import type { SettingsPageTarget } from "./components/settings-page-targets";

/** What each page holds besides its row's label, so search finds a setting by its own name. */
const SETTINGS_SEARCH_TERMS = {
  account: [
    msg({ context: "settings search keyword" })`sign in`,
    msg({ context: "settings search keyword" })`sign out`,
    msg({ context: "settings search keyword" })`login`,
    "clerk",
    msg({ context: "settings search keyword" })`connect`,
  ],
  SettingsEnvironments: [
    msg({ context: "settings search keyword" })`servers`,
    msg({ context: "settings search keyword" })`connections`,
    msg({ context: "settings search keyword" })`pair`,
    msg({ context: "settings search keyword" })`add environment`,
    msg({ context: "settings search keyword" })`remote`,
    msg({ context: "settings search keyword" })`linked environments`,
    msg({ context: "settings search keyword" })`link machine`,
    "tailscale",
  ],
  SettingsNotifications: [
    msg({ context: "settings search keyword" })`push`,
    msg({ context: "settings search keyword" })`alerts`,
    msg({ context: "settings search keyword" })`live activity`,
    msg({ context: "settings search keyword" })`agent activity`,
  ],
  SettingsAppearance: [
    msg({ context: "settings search keyword" })`show usage consumed`,
    msg({ context: "settings search keyword" })`usage limits`,
    msg({ context: "settings search keyword" })`usage bars`,
    msg({ context: "settings search keyword" })`bar direction`,
    msg({ context: "settings search keyword" })`used`,
    msg({ context: "settings search keyword" })`remaining`,
    msg({ context: "settings search keyword" })`quota`,
    msg({ context: "settings search keyword" })`percent`,
    msg({ context: "settings search keyword" })`theme`,
    msg({ context: "settings search keyword" })`dark mode`,
    msg({ context: "settings search keyword" })`light mode`,
    msg({ context: "settings search keyword" })`colors`,
    msg({ context: "settings search keyword" })`font size`,
    msg({ context: "settings search keyword" })`text size`,
    msg({ context: "settings search keyword" })`code`,
    msg({ context: "settings search keyword" })`diffs`,
    msg({ context: "settings search keyword" })`terminal`,
    msg({ context: "settings search keyword" })`word break`,
    msg({ context: "settings search keyword" })`math`,
    msg({ context: "settings search keyword" })`tool calls in chat`,
    msg({ context: "settings search keyword" })`hide tool calls`,
    msg({ context: "settings search keyword" })`commands edits searches`,
    msg({ context: "settings search keyword" })`work log`,
    msg({ context: "settings search keyword" })`zen`,
    msg({ context: "settings search keyword" })`final answers only`,
  ],
  SettingsThreadRows: [
    msg({ context: "settings search keyword" })`thread list`,
    msg({ context: "settings search keyword" })`customize`,
    msg({ context: "settings search keyword" })`layout`,
    msg({ context: "settings search keyword" })`sidebar`,
    msg({ context: "settings search keyword" })`card`,
    msg({ context: "settings search keyword" })`branch`,
    msg({ context: "settings search keyword" })`worktree`,
    msg({ context: "settings search keyword" })`project name`,
    msg({ context: "settings search keyword" })`environment`,
    msg({ context: "settings search keyword" })`machine`,
    msg({ context: "settings search keyword" })`pull request`,
    msg({ context: "settings search keyword" })`issues`,
    msg({ context: "settings search keyword" })`provider`,
    msg({ context: "settings search keyword" })`agents`,
    msg({ context: "settings search keyword" })`subagents`,
    msg({ context: "settings search keyword" })`spacer`,
    msg({ context: "settings search keyword" })`hide`,
    msg({ context: "settings search keyword" })`row height`,
  ],
  SettingsNavigation: [
    msg({ context: "settings search keyword" })`tabs`,
    msg({ context: "settings search keyword" })`tab order`,
    msg({ context: "settings search keyword" })`reorder`,
    msg({ context: "settings search keyword" })`hide tabs`,
  ],
  SettingsKeyboard: [
    msg({ context: "settings search keyword" })`return key`,
    msg({ context: "settings search keyword" })`send message`,
    msg({ context: "settings search keyword" })`new line`,
    msg({ context: "settings search keyword" })`hardware keyboard`,
  ],
  SettingsGeminiLive: [
    msg("Live voice"),
    msg("Gemini Live"),
    msg("ChatGPT Live"),
    msg("Voice"),
    msg("Proactive vision"),
    msg("Call history on this device"),
    msg("Call startup context"),
  ],
  SettingsDecisionEngine: [
    msg({ context: "settings search keyword" })`decision engine`,
    msg({ context: "settings search keyword" })`api key`,
    "jev",
    "gemini",
    "decision 2",
  ],
  SettingsMagicComposer: [
    msg({ context: "settings search keyword" })`magic composer`,
    msg({ context: "settings search keyword" })`decision engine`,
    msg({ context: "settings search keyword" })`multi-topic split`,
    msg({ context: "settings search keyword" })`confidence`,
    msg({ context: "settings search keyword" })`instructions`,
    "jev",
    "gemini",
  ],
  SettingsVoice: [
    msg({ context: "settings search keyword" })`microphone`,
    msg({ context: "settings search keyword" })`dictation`,
    msg({ context: "settings search keyword" })`transcription`,
    msg({ context: "settings search keyword" })`transcribe on`,
    msg({ context: "settings search keyword" })`transcription model`,
    msg({ context: "settings search keyword" })`this device`,
    msg({ context: "settings search keyword" })`environment`,
    msg({ context: "settings search keyword" })`on-device`,
    msg({ context: "settings search keyword" })`audio input`,
    msg({ context: "settings search keyword" })`preferred microphone`,
    msg({ context: "settings search keyword" })`microphone order`,
    msg({ context: "settings search keyword" })`bluetooth`,
    "hex",
    msg({ context: "settings search keyword" })`live dictation`,
    msg({ context: "settings search keyword" })`speech engine`,
    msg({ context: "settings search keyword" })`read aloud`,
    msg({ context: "settings search keyword" })`text to speech`,
    msg({ context: "settings search keyword" })`speech provider`,
  ],
  SettingsScheduledTasks: [
    msg({ context: "settings search keyword" })`automations`,
    msg({ context: "settings search keyword" })`schedule`,
    "cron",
    msg({ context: "settings search keyword" })`recurring`,
    msg({ context: "settings search keyword" })`webhook`,
  ],
  SettingsMemory: [
    msg({ context: "settings search keyword" })`memory`,
    msg({ context: "settings search keyword" })`continuity`,
    msg({ context: "settings search keyword" })`automatic continuity memory`,
    msg({ context: "settings search keyword" })`extraction model`,
    msg({ context: "settings search keyword" })`recent activity`,
    msg({ context: "settings search keyword" })`diagnostics`,
    "honcho",
    "lobu",
    "dream",
  ],
  SettingsBeads: [
    "beads",
    "bd",
    "dolt",
    msg({ context: "settings search keyword" })`issues`,
    msg({ context: "settings search keyword" })`ready work`,
    msg({ context: "settings search keyword" })`project database`,
  ],
  SettingsOpenWa: [
    "openwa",
    "whatsapp",
    msg({ context: "settings search keyword" })`linked devices`,
    msg({ context: "settings search keyword" })`pairing code`,
    msg({ context: "settings search keyword" })`qr`,
    msg({ context: "settings search keyword" })`dashboard`,
  ],
  SettingsStallWatchdog: [
    msg({ context: "settings search keyword" })`watchdog`,
    msg({ context: "settings search keyword" })`nudge stalled threads`,
    msg({ context: "settings search keyword" })`stalled`,
    msg({ context: "settings search keyword" })`nudge`,
    msg({ context: "settings search keyword" })`judge`,
    msg({ context: "settings search keyword" })`history`,
  ],
  SettingsHooks: [
    msg({ context: "settings search keyword" })`hooks`,
    msg({ context: "settings search keyword" })`lifecycle`,
    msg({ context: "settings search keyword" })`after a run`,
    msg({ context: "settings search keyword" })`reviewers`,
    msg({ context: "settings search keyword" })`review panel`,
    msg({ context: "settings search keyword" })`script`,
    msg({ context: "settings search keyword" })`workflow`,
    msg({ context: "settings search keyword" })`wake`,
  ],
  SettingsMcpServers: [
    "mcp",
    msg({ context: "settings search keyword" })`tools`,
    msg({ context: "settings search keyword" })`servers`,
    "http",
    "stdio",
    "oauth",
    "openwa",
    "whatsapp",
    "honcho",
    "lobu",
  ],
  SettingsSkills: [
    msg({ context: "settings search keyword" })`skills`,
    msg({ context: "settings search keyword" })`send skills to agents`,
    msg({ context: "settings search keyword" })`delete skill`,
    "skill.md",
  ],
  SettingsProjectOverview: [
    msg({ context: "settings search keyword" })`project`,
    msg({ context: "settings search keyword" })`overview`,
    msg({ context: "settings search keyword" })`checkouts`,
    msg({ context: "settings search keyword" })`delete project`,
    msg({ context: "settings search keyword" })`pin`,
    msg({ context: "settings search keyword" })`pinned projects`,
  ],
  SettingsOrganization: [
    msg({ context: "settings search keyword" })`language`,
    msg({ context: "settings search keyword" })`locale`,
    msg({ context: "settings search keyword" })`translation`,
    msg({ context: "settings search keyword" })`english`,
    msg({ context: "settings search keyword" })`project grouping`,
    msg({ context: "settings search keyword" })`group projects`,
    msg({ context: "settings search keyword" })`organization`,
    msg({ context: "settings search keyword" })`sidebar`,
    msg({ context: "settings search keyword" })`working section`,
    msg({ context: "settings search keyword" })`new threads`,
    msg({ context: "settings search keyword" })`last project`,
  ],
  SettingsThreads: [
    msg({ context: "settings search keyword" })`new threads`,
    msg({ context: "settings search keyword" })`default workspace`,
    msg({ context: "settings search keyword" })`default permissions`,
    msg({ context: "settings search keyword" })`access`,
    msg({ context: "settings search keyword" })`response streaming`,
    msg({ context: "settings search keyword" })`preview browser`,
    msg({ context: "settings search keyword" })`browser access`,
    msg({ context: "settings search keyword" })`auto-settle`,
    msg({ context: "settings search keyword" })`settle`,
    msg({ context: "settings search keyword" })`snooze`,
    msg({ context: "settings search keyword" })`usage limits`,
    msg({ context: "settings search keyword" })`auto-resume`,
    msg({ context: "settings search keyword" })`thread behavior`,
  ],
  SettingsFollowUp: [
    msg({ context: "settings search keyword" })`follow-ups`,
    msg({ context: "settings search keyword" })`queue`,
    msg({ context: "settings search keyword" })`steer`,
    msg({ context: "settings search keyword" })`while the agent is running`,
    msg({ context: "settings search keyword" })`attachments`,
    msg({ context: "settings search keyword" })`resize image attachments`,
    msg({ context: "settings search keyword" })`image resizing`,
    msg({ context: "settings search keyword" })`downscale`,
    msg({ context: "settings search keyword" })`2000px`,
    msg({ context: "settings search keyword" })`full resolution`,
    msg({ context: "settings search keyword" })`original size`,
    msg({ context: "settings search keyword" })`haptics`,
    msg({ context: "settings search keyword" })`streaming haptics`,
    msg({ context: "settings search keyword" })`vibration`,
    msg({ context: "settings search keyword" })`vibrate`,
  ],
  SettingsArchive: [
    msg({ context: "settings search keyword" })`archive`,
    msg({ context: "settings search keyword" })`archived`,
    msg({ context: "settings search keyword" })`restore`,
    msg({ context: "settings search keyword" })`unarchive`,
  ],
  SettingsProviderAccounts: [
    msg({ context: "settings search keyword" })`provider accounts`,
    "codex",
    "claude",
    "cursor",
    "opencode",
    msg({ context: "settings search keyword" })`sign in`,
    msg({ context: "settings search keyword" })`login`,
    msg({ context: "settings search keyword" })`auth`,
  ],
  SettingsEnvironmentSourceControl: [
    "git",
    msg({ context: "settings search keyword" })`pull requests`,
    msg({ context: "settings search keyword" })`co-authors`,
    msg({ context: "settings search keyword" })`agent credits`,
    msg({ context: "settings search keyword" })`default branch`,
    msg({ context: "settings search keyword" })`automatically pull`,
    msg({ context: "settings search keyword" })`clone into host folders`,
    "ghq",
  ],
  SettingsWorktrees: [
    msg({ context: "settings search keyword" })`worktree`,
    msg({ context: "settings search keyword" })`branch naming`,
    msg({ context: "settings search keyword" })`branch prefix`,
    msg({ context: "settings search keyword" })`submodules`,
    msg({ context: "settings search keyword" })`start from remote`,
  ],
  SettingsLabs: [
    msg({ context: "settings search keyword" })`beta`,
    msg({ context: "settings search keyword" })`boring sidebar`,
    msg({ context: "settings search keyword" })`group by project`,
    msg({ context: "settings search keyword" })`project folders`,
    msg({ context: "settings search keyword" })`fast worktree checkout`,
    msg({ context: "settings search keyword" })`clone cache`,
    msg({ context: "settings search keyword" })`background compaction`,
    msg({ context: "settings search keyword" })`agent feedback`,
  ],
  SettingsEnvironmentMaintenance: [
    msg({ context: "settings search keyword" })`updates`,
    msg({ context: "settings search keyword" })`provider updates`,
    msg({ context: "settings search keyword" })`restart`,
    msg({ context: "settings search keyword" })`manage environments`,
  ],
  SettingsAbout: [
    msg({ context: "settings search keyword" })`version`,
    msg({ context: "settings search keyword" })`diagnostics`,
    msg({ context: "settings search keyword" })`client storage`,
    msg({ context: "settings search keyword" })`cache`,
    msg({ context: "settings search keyword" })`legal`,
    msg({ context: "settings search keyword" })`privacy`,
    msg({ context: "settings search keyword" })`terms`,
    msg({ context: "settings search keyword" })`open source licenses`,
  ],
  SettingsAndroid: [
    "android",
    "t3code+",
    "bridge",
    "t3 connect bridge",
    "accessibility",
    "permissions",
    "special access",
    "home role",
    "launcher",
    "app drawer",
    "web apps",
  ],
} satisfies Partial<Record<SettingsPageTarget | "account", readonly (string | Msg)[]>>;
const termsById: ReadonlyMap<string, readonly (string | Msg)[]> = new Map(
  Object.entries(SETTINGS_SEARCH_TERMS),
);

export interface SettingsSearchRow {
  readonly id: string;
  readonly label: string;
}

export interface SettingsSearchSection<Row extends SettingsSearchRow> {
  readonly title?: string;
  readonly rows: readonly Row[];
}

/**
 * Keeps the rows whose label, section, or page contents match `query`, in list order, and drops
 * sections left empty. Matching is the command palette's, so both searches agree.
 */
export function filterSettingsSections<
  Row extends SettingsSearchRow,
  Section extends SettingsSearchSection<Row>,
>(sections: readonly Section[], query: string, resolve: MessageResolver = m): Section[] {
  const normalizedQuery = foldSearchQuery(query);
  const rows = sections.flatMap((section) =>
    section.rows.map((row) => ({ row, section: section.title })),
  );
  const matched = normalizedQuery
    ? new Set(
        rankSearchItems(rows, ({ row, section }, options) =>
          scoreSearchTerms(
            normalizedQuery,
            [
              row.label,
              ...(section ? [section] : []),
              ...(termsById.get(row.id) ?? []).map((term) => resolve(term)),
            ],
            options,
          ),
        ).map(({ item }) => item.row),
      )
    : null;
  return sections.flatMap((section) => {
    const kept = matched ? section.rows.filter((row) => matched.has(row)) : section.rows;
    return kept.length ? [{ ...section, rows: kept }] : [];
  });
}
