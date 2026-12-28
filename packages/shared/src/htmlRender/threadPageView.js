// Gives a thread page back the way the reader left it: scroll, open sections, filters and tabs. The
// host keeps the snapshot on the device. What is inside a marked item is an answer, which has its
// own way to the server, so nothing here reads or changes it.
import {
  THREAD_PAGE_VIEW_CAPTURE_METHOD,
  THREAD_PAGE_VIEW_MAX_BYTES,
  THREAD_PAGE_VIEW_MAX_CONTAINERS,
  THREAD_PAGE_VIEW_MAX_CONTROLS,
  THREAD_PAGE_VIEW_MAX_DETAILS,
  THREAD_PAGE_VIEW_MAX_KEY_CHARS,
  THREAD_PAGE_VIEW_MAX_SELECTED,
  THREAD_PAGE_VIEW_MAX_VALUE_CHARS,
  THREAD_PAGE_VIEW_READY_METHOD,
  THREAD_PAGE_VIEW_RESTORE_METHOD,
  THREAD_PAGE_VIEW_SAVE_METHOD,
} from "./protocol.ts";

const NOT_VIEW = "[data-t3-item],t3-reactions,t3-mark";
const CONTROLS = "input,select,textarea,button,[role=tab],[role=button]";
const NOT_KEPT = /^(?:button|submit|reset|hidden|file|password|image)$/;
const SENSITIVE = /passw|one-time-code|webauthn|\bcc-/i;
const SAVE_EVERY_MS = 100;
// How long images, fonts and the saved answers may still move the page after it opened.
const SETTLE_MS = 4_000;
const READY_AGAIN_MS = 1_500;
const READY_TRIES = 4;

const all = (selector) => [...document.querySelectorAll(selector)];

const only = (selector) => {
  const found = document.querySelectorAll(selector);
  return found.length === 1 ? found[0] : null;
};

const isView = (node) => node.closest(NOT_VIEW) === null && !node.isContentEditable;

const signatureOf = (node) => {
  const tag = node.tagName.toLowerCase();
  return tag === "input" ? `${tag}:${node.type}` : tag;
};

const pathOf = (node) => {
  const steps = [];
  for (let at = node; at !== document.body; at = at.parentElement) {
    if (at === null) return null;
    let index = 1;
    let sibling = at.previousElementSibling;
    for (; sibling !== null; sibling = sibling.previousElementSibling) {
      if (sibling.tagName === at.tagName) index += 1;
    }
    steps.unshift(`${at.tagName.toLowerCase()}:${index}`);
  }
  return `s:${steps.join(">")}[${node.getAttribute("name") ?? ""}]`;
};

const persisted = (name) => `[data-t3-persist="${CSS.escape(name)}"]`;
const identified = (id) => `[id="${CSS.escape(id)}"]`;

/** A name for the element that finds it again: the author's own, its id, or else its position. */
const keyOf = (node) => {
  const name = node.getAttribute("data-t3-persist");
  let key;
  if (name && only(persisted(name)) !== null) key = `p:${name}`;
  else if (node.id && only(identified(node.id)) !== null) key = `i:${node.id}`;
  else key = pathOf(node);
  return key !== null && key.length <= THREAD_PAGE_VIEW_MAX_KEY_CHARS ? key : null;
};

const walk = (key) => {
  let node = document.body;
  const steps = key.slice(2, key.indexOf("[", 2));
  for (const step of steps === "" ? [] : steps.split(">")) {
    const [, tag, index] = /^(.*):(\d+)$/.exec(step) ?? [];
    const next = [...node.children].filter((child) => child.tagName.toLowerCase() === tag);
    node = next[Number(index) - 1];
    if (node === undefined) return null;
  }
  return pathOf(node) === key ? node : null;
};

const find = ({ key, is }) => {
  const name = key.slice(2);
  const node = key.startsWith("p:")
    ? only(persisted(name))
    : key.startsWith("i:")
      ? only(identified(name))
      : walk(key);
  return node !== null && signatureOf(node) === is && isView(node) ? node : null;
};

const stateOf = (control, touched) => {
  if (control.tagName === "SELECT") {
    const values = [...control.selectedOptions].map((option) => option.value);
    const fits = values.length <= THREAD_PAGE_VIEW_MAX_SELECTED;
    return fits ? { kind: "selected", values } : null;
  }
  if (control.tagName === "INPUT" && NOT_KEPT.test(control.type)) return null;
  if (control.type === "checkbox") return { kind: "checked", on: control.checked };
  // The one that is chosen speaks for its group.
  if (control.type === "radio") return control.checked ? { kind: "checked", on: true } : null;
  if (control.matches("input,textarea")) {
    const words = ["autocomplete", "name", "id"].map((name) => control.getAttribute(name) ?? "");
    const { value } = control;
    const secret = SENSITIVE.test(words.join(" "));
    return secret || value.length > THREAD_PAGE_VIEW_MAX_VALUE_CHARS
      ? null
      : { kind: "value", value };
  }
  // Pressing these again would go somewhere or send a form.
  if (control.closest("a[href]") !== null) return null;
  if (control.form && control.type !== "button") return null;
  const pressed = control.getAttribute("aria-pressed");
  if (pressed === "true" || pressed === "false") return { kind: "pressed", on: pressed === "true" };
  // One of the others takes the place of a tab, so only the chosen one says anything.
  const selected = control.getAttribute("aria-selected");
  if (selected !== null) return selected === "true" ? { kind: "tab", on: true } : null;
  const active = control.classList.contains("active");
  return active || touched.has(control) ? { kind: "active", on: active } : null;
};

const isPressable = ({ kind }) => kind === "pressed" || kind === "tab" || kind === "active";

const same = (now, saved) =>
  now !== null &&
  ["kind", "on", "value", "values"].every((part) => String(now[part]) === String(saved[part]));

// Untrusted events, which the page's own scripts hear and the answers' script leaves alone.
const setState = (control, saved) => {
  if (saved.kind === "selected") {
    for (const option of control.options) option.selected = saved.values.includes(option.value);
  } else if (saved.kind === "checked") control.checked = saved.on;
  else control.value = saved.value;
  control.dispatchEvent(new Event("input", { bubbles: true }));
  control.dispatchEvent(new Event("change", { bubbles: true }));
};

const quietly = (run) => {
  try {
    return run();
  } catch {
    // The page's own script failed; the rest of the view still comes back.
    return undefined;
  }
};

/** What the page says of itself through `window.t3PageState`, where it has one. */
const customState = () =>
  quietly(() => {
    const own = window.t3PageState;
    if (typeof own?.capture !== "function") return undefined;
    const state = JSON.parse(JSON.stringify(own.capture()));
    return own.version === undefined ? { state } : { version: String(own.version), state };
  });

const restoreCustom = (saved) =>
  quietly(() => {
    const own = window.t3PageState;
    if (typeof own?.restore !== "function") return;
    const version = own.version === undefined ? undefined : String(own.version);
    if (version === saved.version) own.restore(saved.state);
  });

const bytesOf = (value) => new TextEncoder().encode(JSON.stringify(value)).length;

export function installThreadPageView() {
  const host = window.parent === window ? window : window.parent;
  const load = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  const touched = new WeakSet();
  /** Where the reader scrolled to. Kept as it happens: a hidden frame reads as being at the top. */
  let root = { x: scrollX, y: scrollY };
  const offsets = new Map();
  /** All but the scroll, until something the reader does may have changed it. */
  let parts = null;
  let seq = 0;
  let sent = "";
  let dirty = false;
  let answered = false;
  let restores = false;
  let restoring = false;
  // The app may add this script late, and a quick reader is on their way by then.
  let acted = document.readyState === "complete" && (scrollX !== 0 || scrollY !== 0);

  const post = (method, params) => {
    const message = { jsonrpc: "2.0", method, params };
    if (host !== window) host.postMessage(message, "*");
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- React Native accepts a single serialized message.
    else window.ReactNativeWebView.postMessage(JSON.stringify(message));
  };

  const entries = (nodes, max, stateFor) => {
    const kept = [];
    // Past the limit, what the reader used themselves matters most.
    const inOrder = [
      ...nodes.filter((node) => touched.has(node)),
      ...nodes.filter((node) => !touched.has(node)),
    ];
    for (const node of inOrder) {
      if (kept.length === max) break;
      const state = isView(node) ? stateFor(node) : null;
      const key = state === null ? null : keyOf(node);
      if (key !== null) kept.push({ key, is: signatureOf(node), ...state });
    }
    return kept;
  };

  const readParts = () => {
    const page = customState();
    return {
      details: entries(all("details"), THREAD_PAGE_VIEW_MAX_DETAILS, ({ open }) => ({ open })),
      controls: entries(all(CONTROLS), THREAD_PAGE_VIEW_MAX_CONTROLS, (control) =>
        stateOf(control, touched),
      ),
      ...(page === undefined ? {} : { page }),
    };
  };

  const capture = () => {
    parts ??= readParts();
    const scrolled = [...offsets.keys()].filter((node) => node.isConnected);
    const snapshot = {
      scroll: root,
      containers: entries(scrolled, THREAD_PAGE_VIEW_MAX_CONTAINERS, (node) => offsets.get(node)),
      ...parts,
    };
    for (const part of ["page", "controls", "details"]) {
      if (bytesOf(snapshot) <= THREAD_PAGE_VIEW_MAX_BYTES) break;
      if (part === "page") delete snapshot.page;
      else snapshot[part] = [];
    }
    return snapshot;
  };

  // Until the host's answer is on screen, the page as it opened would replace what is saved.
  const mayWrite = () => acted || (answered && !restoring);

  /** `final`: the page may stop running now, so the host should not wait with it. */
  const save = (final) => {
    // A host that never answers is an older one, and would only be kept busy.
    if (!dirty || !mayWrite() || (!answered && !final)) return;
    dirty = false;
    const snapshot = capture();
    const text = JSON.stringify(snapshot);
    if (text === sent) return;
    sent = text;
    seq += 1;
    post(THREAD_PAGE_VIEW_SAVE_METHOD, { load, seq, final, snapshot });
  };

  const leave = () => {
    if (acted) {
      parts = null;
      dirty = true;
    }
    save(true);
  };

  let pause;
  const saveScroll = () => {
    if (!dirty) {
      pause = undefined;
      return;
    }
    save(false);
    pause = dirty ? undefined : setTimeout(saveScroll, SAVE_EVERY_MS);
  };

  let frame = 0;
  const saveSoon = () => {
    if (!mayWrite()) return;
    parts = null;
    dirty = true;
    if (frame !== 0) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      save(false);
    });
  };

  const goBack = () => {
    for (const [node, { x, y }] of offsets) {
      if (Math.abs(node.scrollLeft - x) > 1 || Math.abs(node.scrollTop - y) > 1) {
        node.scrollTo({ left: x, top: y, behavior: "instant" });
      }
    }
    if (Math.abs(scrollX - root.x) > 1 || Math.abs(scrollY - root.y) > 1) {
      window.scrollTo({ left: root.x, top: root.y, behavior: "instant" });
    }
  };

  let stopSettling = () => {};
  /** Holds the place while the page is still growing, until the reader takes over. */
  const settle = () => {
    stopSettling();
    restoring = true;
    const observer = new ResizeObserver(goBack);
    for (const node of [document.documentElement, document.body, ...offsets.keys()]) {
      observer.observe(node);
      if (offsets.has(node)) for (const child of node.children) observer.observe(child);
    }
    const timer = setTimeout(() => stopSettling(), SETTLE_MS);
    stopSettling = () => {
      observer.disconnect();
      clearTimeout(timer);
      restoring = false;
      stopSettling = () => {};
    };
    goBack();
  };

  const restore = async (snapshot) => {
    for (const saved of snapshot.details) {
      const node = find(saved);
      if (node === null) continue;
      node.open = saved.open;
      touched.add(node);
    }
    const pressables = snapshot.controls.filter(isPressable);
    // What was on goes first: in a group it takes the others off by itself.
    pressables.sort((a, b) => Number(b.on) - Number(a.on));
    for (const saved of [
      ...snapshot.controls.filter((control) => !isPressable(control)),
      ...pressables,
    ]) {
      const node = find(saved);
      if (node === null || node.disabled) continue;
      touched.add(node);
      const now = stateOf(node, touched);
      if (same(now, saved)) continue;
      if (isPressable(saved)) quietly(() => node.click());
      else if (now === null ? node.type === "radio" : now.kind === saved.kind) {
        setState(node, saved);
      }
    }
    if (snapshot.page !== undefined) restoreCustom(snapshot.page);
    // What just opened takes its size first.
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    if (acted) return;
    for (const saved of snapshot.containers) {
      const node = find(saved);
      if (node !== null) offsets.set(node, { x: saved.x, y: saved.y });
    }
    root = snapshot.scroll;
    settle();
  };

  window.addEventListener("message", ({ data, source }) => {
    if (source !== host || data?.jsonrpc !== "2.0") return;
    if (data.method === THREAD_PAGE_VIEW_CAPTURE_METHOD) leave();
    if (data.method !== THREAD_PAGE_VIEW_RESTORE_METHOD || data.params?.load !== load) return;
    if (answered) return;
    answered = true;
    const { snapshot } = data.params;
    if (acted) save(false);
    if (acted || !snapshot) return;
    restores = true;
    restoring = true;
    const begin = () => {
      if (acted) restoring = false;
      else void restore(snapshot);
    };
    // The page's own scripts get to listen before its filters change.
    if (document.readyState !== "loading") begin();
    else document.addEventListener("DOMContentLoaded", () => setTimeout(begin), { once: true });
  });

  // The answers can add lines above the reader, once. Later ones come while they are reading.
  document.addEventListener(
    "t3-page-answers-restored",
    () => {
      if (restores && !restoring && !acted) settle();
    },
    { once: true },
  );

  const takeOver = ({ isTrusted }) => {
    if (!isTrusted || acted) return;
    acted = true;
    restoring = false;
    stopSettling();
  };
  const early = { capture: true, passive: true };
  for (const type of ["pointerdown", "touchstart", "wheel", "keydown", "input", "change"]) {
    window.addEventListener(type, takeOver, early);
  }

  window.addEventListener(
    "scroll",
    ({ target }) => {
      // Our own scrolling, or a frame that is not on screen.
      if (restoring || document.documentElement.clientHeight === 0) return;
      if (target === document) root = { x: scrollX, y: scrollY };
      else if (target instanceof Element) {
        touched.add(target);
        offsets.set(target, { x: target.scrollLeft, y: target.scrollTop });
      } else return;
      if (!mayWrite()) return;
      dirty = true;
      // After the other elements that scroll in this frame.
      pause ??= setTimeout(saveScroll);
    },
    early,
  );

  for (const type of ["input", "change", "toggle", "click"]) {
    window.addEventListener(
      type,
      ({ target }) => {
        if (!(target instanceof Element) || (type !== "click" && !isView(target))) return;
        const control = type === "toggle" ? target : target.closest(CONTROLS);
        if (control !== null && !restoring) touched.add(control);
        saveSoon();
      },
      early,
    );
  }

  window.addEventListener("pagehide", leave);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) leave();
  });

  // Some browsers forget the scroll of a frame that was hidden for a while.
  let laidOut = document.documentElement.clientHeight > 0;
  new ResizeObserver(() => {
    const before = laidOut;
    laidOut = document.documentElement.clientHeight > 0;
    if (laidOut && !before) goBack();
  }).observe(document.documentElement);

  let tries = 0;
  const hello = () => {
    if (answered || tries === READY_TRIES) return;
    tries += 1;
    post(THREAD_PAGE_VIEW_READY_METHOD, { load });
    setTimeout(hello, READY_AGAIN_MS);
  };
  hello();

  /** Whether this puts the reader back where they were, so nothing else should. */
  return { restores: () => restores };
}
