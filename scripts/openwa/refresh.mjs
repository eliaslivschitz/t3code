export function createChatIndex(request, onRemoved) {
  const rows = new Map();
  let cursor;
  let inFlight;
  async function fetchChanges() {
    const patch = await request(cursor === undefined ? {} : { cursor });
    const removed = new Set(patch.removed);
    if (patch.reset) {
      const allowed = new Set(patch.upsert.map((row) => row.id));
      for (const id of rows.keys()) if (!allowed.has(id)) removed.add(id);
      rows.clear();
    }
    for (const id of removed) rows.delete(id);
    const upsert = patch.upsert.map((row) => ({
      archived: false,
      pinned: false,
      muted: false,
      timestamp: 0,
      kind: row.isGroup ? "group" : "individual",
      ...row,
    }));
    for (const row of upsert) rows.set(row.id, row);
    onRemoved(removed);
    cursor = patch.cursor;
    return { reset: patch.reset, removed, upsert };
  }
  function fetchOnce() {
    return (inFlight ??= fetchChanges().finally(() => {
      inFlight = undefined;
    }));
  }
  return {
    has: (id) => rows.has(id),
    snapshot: () => [...rows.values()],
    sync(fresh = false) {
      return fresh && inFlight ? inFlight.then(fetchOnce) : fetchOnce();
    },
  };
}

const PAGE_SIZE = 50;
const ROOM_REFRESH_MS = 15_000;
const LIST_REFRESH_MS = 60_000;

export function mergeNewestPage(data, newest) {
  if (!data?.pages?.length) return data;
  const previous = data.pages[0].db;
  const ascending = [...newest].reverse();
  const oldest = ascending[0]?.id;
  const overlap = previous.findIndex((message) => message.id === oldest);
  const hasOlderPages = data.pages.length > 1 && ascending.length === PAGE_SIZE && overlap >= 0;
  const older = hasOlderPages ? previous.slice(0, overlap) : [];
  const optimistic = previous.filter((message) => message.id.startsWith("temp_"));
  const head = { db: [...ascending, ...optimistic], history: [], fetched: ascending.length };
  // Older pages have stable keyset cursors. Retain the rows displaced across the head boundary
  // when the user has scrolled into them; a disjoint snapshot gets a fresh cursor at its oldest row.
  const displaced = older.filter((message) => !message.id.startsWith("temp_"));
  return {
    pages: [
      head,
      ...(hasOlderPages
        ? [
            ...(displaced.length
              ? [{ db: displaced, history: [], fetched: displaced.length }]
              : []),
            ...data.pages.slice(1),
          ]
        : []),
    ],
    pageParams: [
      0,
      ...(hasOlderPages
        ? [...(displaced.length ? [oldest] : []), ...data.pageParams.slice(1)]
        : []),
    ],
  };
}

export function createRefresh({ refreshRoom, validated, failed }) {
  let active = false;
  let generation = 0;
  let timer;
  let reloadList;
  let running = false;
  let validation;
  let lastList = Date.now();
  function schedule(delay) {
    clearTimeout(timer);
    if (active && reloadList && !running) timer = setTimeout(run, delay);
  }
  async function run() {
    const version = generation;
    const id = validation;
    running = true;
    try {
      if (id !== undefined || Date.now() - lastList >= LIST_REFRESH_MS) {
        if (!(await reloadList(id !== undefined))) throw new Error("List refresh failed");
        lastList = Date.now();
      }
      if (version !== generation) return;
      await refreshRoom();
      if (version === generation && id !== undefined) {
        validation = undefined;
        validated(id);
      }
    } catch {
      if (version === generation) failed();
    } finally {
      running = false;
      schedule(version !== generation && validation !== undefined ? 0 : ROOM_REFRESH_MS);
    }
  }
  return {
    registerList(reload) {
      reloadList = reload;
      schedule(validation === undefined ? ROOM_REFRESH_MS : 0);
      return () => {
        clearTimeout(timer);
        reloadList = undefined;
        generation++;
      };
    },
    setActive(next, id) {
      if (next === active && (id === undefined || id === validation)) return;
      active = next;
      generation++;
      validation = next ? id : undefined;
      schedule(validation === undefined ? ROOM_REFRESH_MS : 0);
    },
  };
}
