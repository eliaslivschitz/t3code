import type { ProjectScript } from "@t3tools/contracts/project";
import type { T3ProjectFileLink } from "@t3tools/contracts/t3ProjectFile";
import type { ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";

const SCRIPT_GLYPHS: Record<ProjectScript["icon"], string> = {
  play: "M8 5v14l11-7z",
  test: "M9 3h6M10 3v6L5 19h14L14 9V3",
  lint: "M4 7l2 2 3-3M4 15l2 2 3-3M12 8h8M12 16h8",
  configure: "M4 6h10M18 6h2M4 18h4M12 18h8M14 4v4M8 16v4",
  build: "M14 4l6 6-3 3-6-6zM11 7l-8 8 3 3 8-8",
  debug: "M9 8a3 3 0 0 1 6 0v2H9zM7 10h10v5a5 5 0 0 1-10 0zM12 10v10M3 13h4M17 13h4",
};

function Glyph({ path, size }: { readonly path: string; readonly size: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

/** The project's t3.json links, or a note that the file is invalid and its links are missing. */
export function RunbookLinks({
  links,
  labels,
  projectFileInvalid,
  onOpenLink,
}: {
  readonly links: readonly T3ProjectFileLink[];
  readonly labels: ProjectDashboardLabels;
  readonly projectFileInvalid: boolean;
  readonly onOpenLink: ((url: string) => void) | undefined;
}) {
  if (onOpenLink && links.length > 0) {
    return (
      <ul className="pd-links" aria-label={labels.links}>
        {links.map((link, index) => (
          <li key={JSON.stringify([index, link.name, link.url])}>
            <button type="button" className="pd-link-chip" onClick={() => onOpenLink(link.url)}>
              <Glyph
                path="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"
                size={14}
              />
              <span dir="auto">{link.name}</span>
            </button>
          </li>
        ))}
      </ul>
    );
  }
  return projectFileInvalid ? (
    <p role="status" className="pd-muted">
      {labels.projectFileInvalid}
    </p>
  ) : null;
}

/** The project's saved actions, in a folder that starts closed. */
export function RunbookScripts({
  scripts,
  labels,
  locale,
}: {
  readonly scripts: readonly ProjectScript[];
  readonly labels: ProjectDashboardLabels;
  readonly locale: string;
}) {
  if (scripts.length === 0) return null;
  return (
    <details className="pd-group pd-scripts">
      <summary className="pd-group-row">
        <span className="pd-group-mark" aria-hidden="true">
          <Glyph
            path="M3 7a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"
            size={16}
          />
        </span>
        <span className="pd-group-name">{labels.scripts}</span>
        <span className="pd-mono">{scripts.length.toLocaleString(locale)}</span>
        <span className="pd-chevron" aria-hidden="true" />
      </summary>
      <ul className="pd-group-threads">
        {scripts.map((script) => (
          <li key={script.id} className="pd-script-row">
            <Glyph path={SCRIPT_GLYPHS[script.icon]} size={16} />
            <strong dir="auto">{script.name}</strong>
            <code className="pd-mono" dir="ltr">
              {script.command}
            </code>
          </li>
        ))}
      </ul>
    </details>
  );
}
