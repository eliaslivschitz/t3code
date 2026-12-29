// Progressive interactive runtime for T3 Thread Pages v2: RTL tabs, search/filter/show-more
// collections, sortable tables, and coordinated audio/video playback. Uses native attributes and
// preserves DOM nodes so T3's reactions and view-state persistence stay intact.

const normalizeText = (value) =>
  String(value ?? "")
    .toLowerCase()
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim();

const initTabs = () => {
  for (const root of document.querySelectorAll("[data-t3-tabs]")) {
    const tabs = [...root.querySelectorAll('[role="tab"]')].filter(
      (tab) => tab.closest("[data-t3-tabs]") === root,
    );
    if (tabs.length === 0) continue;

    const activate = (target, focus) => {
      for (const tab of tabs) {
        const selected = tab === target;
        tab.setAttribute("aria-selected", selected ? "true" : "false");
        tab.tabIndex = selected ? 0 : -1;
        const panelId = tab.getAttribute("aria-controls");
        const panel = panelId ? document.getElementById(panelId) : null;
        if (panel) panel.hidden = !selected;
      }
      if (focus) target.focus();
    };

    const initial = tabs.find((tab) => tab.getAttribute("aria-selected") === "true") ?? tabs[0];
    activate(initial, false);

    tabs.forEach((tab, index) => {
      tab.addEventListener("click", () => activate(tab, false));
      tab.addEventListener("keydown", (event) => {
        const rtl = getComputedStyle(root).direction === "rtl";
        let next = null;
        if (event.key === "ArrowRight") next = rtl ? index - 1 : index + 1;
        else if (event.key === "ArrowLeft") next = rtl ? index + 1 : index - 1;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = tabs.length - 1;
        if (next === null) return;
        event.preventDefault();
        activate(tabs[(next + tabs.length) % tabs.length], true);
      });
    });
  }
};

const initCollections = () => {
  for (const collection of document.querySelectorAll("[data-t3-collection]")) {
    const pageSize = Math.max(1, Number(collection.getAttribute("data-page-size") ?? "12") || 12);
    let limit = pageSize;
    const search = collection.querySelector("[data-t3-search]");
    const filters = [...collection.querySelectorAll("[data-t3-filter]")];
    const results = collection.querySelector("[data-t3-results]");
    const items = results ? [...results.children] : [];
    const countOut = collection.querySelector("[data-t3-count]");
    const emptyEl = collection.querySelector("[data-t3-empty]");
    const moreWrap = collection.querySelector("[data-t3-more-wrap]");
    const moreBtn = collection.querySelector("[data-t3-more]");
    const resets = [...collection.querySelectorAll("[data-t3-reset]")];
    const moreLabel = moreBtn?.textContent?.trim() || "Show more";

    const update = () => {
      const query = search ? normalizeText(search.value) : "";
      const active = new Map();
      for (const button of filters) {
        if (button.getAttribute("aria-pressed") !== "true") continue;
        const group = button.getAttribute("data-t3-filter") ?? "";
        const value = button.getAttribute("data-value") ?? "";
        if (!group) continue;
        const list = active.get(group) ?? [];
        list.push(value);
        active.set(group, list);
      }

      const matched = [];
      for (const item of items) {
        let ok = query === "" || normalizeText(item.textContent).includes(query);
        if (ok) {
          for (const [group, allowed] of active.entries()) {
            const raw = item.getAttribute(`data-${group}`) ?? "";
            const values = raw.split(/\s+/).filter(Boolean);
            if (!allowed.some((wanted) => raw === wanted || values.includes(wanted))) {
              ok = false;
              break;
            }
          }
        }
        if (ok) matched.push(item);
        else item.hidden = true;
      }

      matched.forEach((item, index) => {
        item.hidden = index >= limit;
      });
      const shown = Math.min(matched.length, limit);
      if (countOut) {
        countOut.textContent = `${shown} / ${matched.length}`;
      }
      if (emptyEl) emptyEl.hidden = matched.length > 0;
      const remaining = Math.max(0, matched.length - limit);
      if (moreWrap) moreWrap.hidden = remaining === 0;
      else if (moreBtn) moreBtn.hidden = remaining === 0;
      if (moreBtn && remaining > 0) {
        moreBtn.textContent = `${moreLabel} (+${remaining})`;
      }
    };

    search?.addEventListener("input", () => {
      limit = pageSize;
      update();
    });
    for (const button of filters) {
      button.addEventListener("click", () => {
        const on = button.getAttribute("aria-pressed") === "true";
        button.setAttribute("aria-pressed", on ? "false" : "true");
        limit = pageSize;
        update();
      });
    }
    moreBtn?.addEventListener("click", () => {
      limit += pageSize;
      update();
    });
    for (const reset of resets) {
      reset.addEventListener("click", () => {
        if (search) {
          search.value = "";
          search.dispatchEvent(new Event("input", { bubbles: true }));
        }
        for (const button of filters) button.setAttribute("aria-pressed", "false");
        limit = pageSize;
        update();
      });
    }
    update();
  }
};

const initSortableTables = () => {
  const lang = document.documentElement.lang || undefined;
  for (const table of document.querySelectorAll("table[data-t3-sortable]")) {
    const tbody = table.tBodies[0];
    if (!tbody) continue;
    const headers = [...table.querySelectorAll("thead th")];
    for (const button of table.querySelectorAll("thead button[data-col]")) {
      button.addEventListener("click", () => {
        const col = Number(button.getAttribute("data-col"));
        const isNum = button.getAttribute("data-type") === "num";
        const th = button.closest("th");
        if (!th || Number.isNaN(col)) return;
        const ascending = th.getAttribute("aria-sort") !== "ascending";
        for (const header of headers) {
          if (header.hasAttribute("aria-sort")) header.setAttribute("aria-sort", "none");
        }
        th.setAttribute("aria-sort", ascending ? "ascending" : "descending");
        const rows = [...tbody.rows];
        rows.sort((left, right) => {
          const a = left.cells[col]?.textContent?.trim() ?? "";
          const b = right.cells[col]?.textContent?.trim() ?? "";
          const cmp = isNum
            ? (Number(a.replace(/[^0-9.-]/g, "")) || 0) - (Number(b.replace(/[^0-9.-]/g, "")) || 0)
            : a.localeCompare(b, lang, { numeric: true });
          return ascending ? cmp : -cmp;
        });
        for (const row of rows) tbody.appendChild(row);
      });
    }
  }
};

const initMediaCoordination = () => {
  document.addEventListener(
    "play",
    (event) => {
      const active = event.target;
      if (!(active instanceof HTMLMediaElement)) return;
      for (const other of document.querySelectorAll("audio,video")) {
        if (other !== active && other instanceof HTMLMediaElement && !other.paused) {
          other.pause();
        }
      }
    },
    true,
  );
};

const boot = () => {
  initTabs();
  initCollections();
  initSortableTables();
  initMediaCoordination();
};

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot, { once: true });
} else {
  boot();
}
