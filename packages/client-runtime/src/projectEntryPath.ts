import { resolveMarkdownFileLink } from "@t3tools/shared/markdownLinks";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";

// The server reads a leading `~/` (or `~\`) as the home directory, so a workspace entry inside a
// folder literally named `~` is opened as `./~/...` and listed as `~/...`.
export function projectPanelPath(path: string): string {
  return path.startsWith("~/") || path.startsWith("~\\") ? `./${path}` : path;
}

export function projectEntryPath(path: string): string {
  return path.startsWith("./~/") || path.startsWith("./~\\") ? path.slice(2) : path;
}

/** Where a `file:` link opens in the file viewer, or null for one that must not be opened. */
export function fileLinkPanelTarget(
  href: string,
  workspaceRoot: string | null | undefined,
): { readonly path: string; readonly line: number | undefined } | null {
  const link = resolveMarkdownFileLink(href, workspaceRoot ?? undefined);
  if (link === null) return null;
  const { path, line } = link.position;
  const entry = workspaceRelativeFilePath(path, workspaceRoot);
  return { path: entry === null ? path : projectPanelPath(entry), line };
}
