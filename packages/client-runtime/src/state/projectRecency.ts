export const RECENT_PROJECT_DAYS = 14;

/** Splits one list into projects worked on within the window and the rest; each keeps its order. */
export function splitProjectsByRecency<T>(
  projects: readonly T[],
  lastActivityAt: (project: T) => string | null | undefined,
  nowMs: number,
  days = RECENT_PROJECT_DAYS,
) {
  const cutoff = nowMs - days * 86_400_000;
  const recent: T[] = [];
  const earlier: T[] = [];
  for (const project of projects) {
    const at = Date.parse(lastActivityAt(project) ?? "");
    (at >= cutoff ? recent : earlier).push(project);
  }
  return { recent, earlier };
}

export type ProjectDirectorySort = "recent" | "name" | "newest";

/** Shared with the bundled dashboard, which receives plain display rows instead of checkouts. */
export function searchAndSortProjects<
  TRow extends {
    readonly title: string;
    readonly createdAt?: string | undefined;
    readonly lastActiveAt?: string | null | undefined;
  },
>(
  rows: readonly TRow[],
  options: {
    readonly query: string;
    readonly sort: ProjectDirectorySort;
    readonly locale?: string | undefined;
    readonly searchTerms: (row: TRow) => readonly string[];
  },
) {
  const { locale, sort, searchTerms } = options;
  const needle = options.query.trim().toLocaleLowerCase(locale);
  const matches = (value: string) => value.toLocaleLowerCase(locale).includes(needle);
  const activity = (row: TRow) => row.lastActiveAt ?? row.createdAt ?? "";
  return rows
    .filter((row) => !needle || matches(row.title) || searchTerms(row).some(matches))
    .sort(
      (a, b) =>
        (sort === "recent" ? activity(b).localeCompare(activity(a)) : 0) ||
        (sort === "newest" ? (b.createdAt ?? "").localeCompare(a.createdAt ?? "") : 0) ||
        a.title.localeCompare(b.title, locale),
    );
}
