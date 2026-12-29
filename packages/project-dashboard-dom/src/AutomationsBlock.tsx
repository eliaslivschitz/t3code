import type { ProjectAndroidRelease } from "@t3tools/contracts/projectDashboard";
import { minuteTick } from "@t3tools/client-runtime/clock";
import { fillLabel, type ProjectDashboardLabels } from "@t3tools/shared/projectDashboardCopy";
import { formatRelativeActivity } from "@t3tools/shared/projectVisit";
import { useId, useMemo, useState, useSyncExternalStore } from "react";

type Release = ProjectAndroidRelease;
type Flavor = Release["plus"];
type Signing = NonNullable<Release["signing"]["plus"]>;

function useNow() {
  const minute = useSyncExternalStore(
    minuteTick.subscribe,
    minuteTick.getSnapshot,
    minuteTick.getSnapshot,
  );
  return Date.parse(`${minute}:00Z`);
}

const statusLabel = (status: Release["status"], labels: ProjectDashboardLabels) =>
  status === "building"
    ? labels.automationBuilding
    : status === "failed"
      ? labels.automationFailed
      : labels.automationIdle;

const shortSha = (sha: string | null) => (sha ? sha.slice(0, 7) : "-");

const fingerprint = (cert: string) => `${cert.slice(0, 8)}…${cert.slice(-8)}`;

function flavorText(flavor: Flavor, labels: ProjectDashboardLabels) {
  const built = flavor.lastVersionCode === null ? "-" : `v${flavor.lastVersionCode}`;
  if (flavor.installed === true) {
    const installed =
      flavor.installedVersionCode === null
        ? labels.installedWord
        : `${labels.installedWord} v${flavor.installedVersionCode}`;
    return `${built} · ${installed}`;
  }
  return flavor.installed === false ? `${built} · ${labels.notInstalled}` : built;
}

function signingText(name: string, signing: Signing, labels: ProjectDashboardLabels) {
  if (!signing.present) return `${name} · ${labels.noSigningKey}`;
  const file = signing.storeFile ?? "-";
  return signing.certSha256
    ? `${name} · ${file} · ${fingerprint(signing.certSha256)}`
    : `${name} · ${file}`;
}

export function AutomationsBlock({
  release,
  labels,
  locale,
  onOpenHome,
}: {
  release: Release;
  labels: ProjectDashboardLabels;
  locale: string;
  onOpenHome?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const now = useNow();
  const relative = useMemo(
    () => new Intl.RelativeTimeFormat(locale, { numeric: "auto" }),
    [locale],
  );
  const updated = release.updatedAt
    ? formatRelativeActivity(release.updatedAt, now, relative)
    : null;
  const watcher = release.watcherRunning ? labels.watcherOn : labels.watcherOff;
  const tried =
    release.lastAttemptedSha && release.lastAttemptedSha !== release.lastCompletedSha
      ? release.lastAttemptedSha
      : null;
  const signing = [
    release.signing.plus ? signingText(labels.plusFlavor, release.signing.plus, labels) : null,
    release.signing.lite ? signingText(labels.liteFlavor, release.signing.lite, labels) : null,
  ].filter((line): line is string => line !== null);

  const row = (
    <span className="pd-automation-row-body">
      <span className="pd-automation-line">
        <strong dir="auto">{release.title}</strong>
        <span
          className="pd-automation-watch"
          data-on={String(release.watcherRunning)}
          aria-hidden="true"
        />
        <span>{watcher}</span>
        <span className="pd-automation-status" data-status={release.status}>
          {statusLabel(release.status, labels)}
        </span>
        {updated && <span className="pd-muted">{updated}</span>}
      </span>
      {release.failure && (
        <span className="pd-automation-failure" dir="auto">
          {`${release.failure.stage} · ${release.failure.message}`}
        </span>
      )}
      <span className="pd-automation-facts">
        <span>{labels.lastBuilt}</span>
        <span className="pd-mono">{shortSha(release.lastCompletedSha)}</span>
        {tried && (
          <>
            <span>{labels.lastTried}</span>
            <span className="pd-mono">{shortSha(tried)}</span>
          </>
        )}
        <span>{labels.plusFlavor}</span>
        <span className="pd-mono">{flavorText(release.plus, labels)}</span>
        <span>{labels.liteFlavor}</span>
        <span className="pd-mono">{flavorText(release.lite, labels)}</span>
        {signing.length > 0 && (
          <>
            <span>{labels.signing}</span>
            <span className="pd-mono">
              {signing.map((line) => (
                <span key={line} dir="auto">
                  {line}
                </span>
              ))}
            </span>
          </>
        )}
      </span>
    </span>
  );

  return (
    <section className="pd-group pd-automations">
      <button
        type="button"
        className="pd-group-row"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="pd-group-mark" aria-hidden="true">
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <rect x="5" y="8" width="14" height="11" rx="3" />
            <path d="M12 4v4M9 13h.01M15 13h.01" />
          </svg>
        </span>
        <span className="pd-group-name">{labels.automations}</span>
        <span className="pd-mono">1</span>
        <span className="pd-automation-status" data-status={release.status}>
          {statusLabel(release.status, labels)}
        </span>
      </button>
      {open && (
        <ul className="pd-group-threads" id={listId}>
          <li>
            {onOpenHome ? (
              <button
                type="button"
                className="pd-automation-row"
                aria-label={fillLabel(labels.openAutomationFolder, "{title}", release.title)}
                onClick={onOpenHome}
              >
                {row}
              </button>
            ) : (
              <div className="pd-automation-row">{row}</div>
            )}
          </li>
        </ul>
      )}
    </section>
  );
}
