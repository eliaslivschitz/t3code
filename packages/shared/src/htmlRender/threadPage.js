import css from "./threadPage.css" with { type: "text" };
import {
  answerOf,
  controlBlock,
  isAnswerControl,
  isChanged,
  isTyped,
  resetControls,
  restoreAnswer,
  squash,
} from "./threadPageControls.js";
import { listenForPromptLinks } from "./promptLinks.js";
import { copy } from "./threadPageCopy.js";
import { installThreadPageView } from "./threadPageView.js";
import {
  THREAD_PAGE_APP_STATE_METHOD,
  THREAD_PAGE_COMMENT_CHARS,
  THREAD_PAGE_DRAFT_METHOD,
  THREAD_PAGE_FLUSH_METHOD,
  THREAD_PAGE_GESTURE_METHOD,
  THREAD_PAGE_INTERACT_METHOD,
  THREAD_PAGE_MAX_HOLD_MS,
  THREAD_PAGE_PLACE_METHOD,
  THREAD_PAGE_READY_METHOD,
  THREAD_PAGE_STATE_METHOD,
  THREAD_PAGE_WHOLE_PAGE_ITEM as PAGE,
} from "./protocol.ts";

const ITEM = "[data-t3-item]";
const ITEM_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const EMOJI = ["👍", "👎", "❓", "❤️"];
const TYPING_PAUSE_MS = 1_000;
const SCROLL_PAUSE_MS = 200;
// How long a host may take to say it has an interaction before the page stops saying "saving".
const UNHEARD_MS = 4_000;
// A press this soon after a button became another one was meant for the one before.
const MISPRESS_MS = 500;
const HOLD_AFTER_MS = 350;

const native = window.ReactNativeWebView;
const framed = window.parent !== window;
const page = document.documentElement;

const el = (tag, className, words) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (words !== undefined) node.textContent = words;
  return node;
};

const button = (words, onClick, className) => {
  const node = el("button", className, words);
  node.type = "button";
  node.onclick = onClick;
  return node;
};

let sheet;
const shadow = (host) => {
  const root = host.attachShadow({ mode: "open" });
  try {
    if (sheet === undefined) {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
    }
    root.adoptedStyleSheets = [sheet];
  } catch {
    root.append(el("style", "", css));
  }
  return root;
};

const idOf = (item) => item.getAttribute("data-t3-item");

const itemOf = (node) => {
  const item = node.closest(ITEM);
  return item !== null && ITEM_ID.test(idOf(item)) && idOf(item) !== PAGE ? item : null;
};

const elementFor = (itemId) =>
  itemId === PAGE ? null : document.querySelector(`[data-t3-item="${itemId}"]`);

const controlsOf = (item) => {
  const inside = [...item.querySelectorAll("input,select,textarea")];
  return (item.matches("input,select,textarea") ? [item, ...inside] : inside).filter(
    (control) => isAnswerControl(control) && itemOf(control) === item,
  );
};

const position = (node) => {
  let index = 1;
  let sibling = node.previousElementSibling;
  for (; sibling !== null; sibling = sibling.previousElementSibling) {
    if (sibling.tagName === node.tagName) index += 1;
  }
  return index;
};

const pathOf = (element) => {
  const steps = [];
  let node = element;
  while (node !== null && node !== page && steps.length < 5) {
    const item = idOf(node);
    const which = item ? `[item=${item}]` : `:nth-of-type(${position(node)})`;
    steps.unshift(`${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ""}${which}`);
    node = node.parentElement;
  }
  return steps.join(">").slice(0, 300);
};

/** What the reader pressed, for a model that cannot see the page. */
const snapshot = (pressed) => {
  if (pressed === null || pressed === document.body || pressed === page) return undefined;
  const item = itemOf(pressed);
  const node = item !== null && squash(pressed.textContent, 1) === "" ? item : pressed;
  return {
    path: pathOf(node),
    text: squash(node.textContent, 600),
    html: node.outerHTML
      .replace(/<t3-(reactions|mark)\b[^>]*>[\s\S]*?<\/t3-\1>/g, "")
      .slice(0, 2_000),
  };
};

/** A bare press holds nothing to save again: what was said with it goes along with what comes next. */
const isPress = ({ kind }) => kind === "tap" || kind === "hold";

const ours = (node) => node?.closest === undefined || node.closest("t3-reactions") !== null;

// Elements that may only hold rows, items or nothing at all, so ours goes after them. In a label a
// press on one of our buttons would press the label's control too.
const HOLDS_NO_BLOCK =
  /^(?:TABLE|THEAD|TBODY|TFOOT|UL|OL|DL|SELECT|INPUT|TEXTAREA|IMG|HR|BR|SUMMARY|LABEL)$/;

function start(view) {
  const text = copy[/^(?:he|iw)/i.test(page.lang || navigator.language) ? "he" : "en"];
  /** What is drawn on each item, by item id. */
  const views = new Map();
  /** The last interaction posted for an item, until the host says how it ended. */
  const sending = new Map();
  /** Interactions that never arrived, kept so that trying again sends the very same one. */
  const lost = new Map();
  const typing = new Map();
  let items = new Map();
  /** Items the host is still delivering something for. */
  let inFlight = new Set();
  /** Items the agent has since taken off the page, so nothing done there can be saved. */
  let gone = new Set();
  /** Interactions the host holds for the server, by id. */
  let queued = [];
  /** A host has answered. Until one does, this page is only there to read. */
  let hosted = false;
  let shown = null;
  let foot = null;
  let listening = false;
  /** When the server sends what is waiting, and when to ask next whether it did. */
  let sendAt = 0;
  let askAt = 0;
  let flushing = false;
  let nextId = 0;

  /** The field the reader is writing in: ours, or one of the page's own. */
  const written = () => {
    const focused = document.activeElement;
    const field = focused?.shadowRoot?.activeElement ?? focused;
    return field !== null && isAnswerControl(field) && isTyped(field) ? field : null;
  };

  const post = (method, params = {}) => {
    const message = { jsonrpc: "2.0", method, params };
    if (framed) window.parent.postMessage(message, "*");
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- React Native accepts a single serialized message.
    else native.postMessage(JSON.stringify(message));
  };

  /** Asks for the state. Until a host answers, this page has only just loaded. */
  const ask = () => post(THREAD_PAGE_READY_METHOD, { loaded: !hosted });

  const deliver = (interaction) => {
    const { itemId } = interaction;
    const attempt = { interaction, heard: false };
    post(THREAD_PAGE_INTERACT_METHOD, interaction);
    sending.set(itemId, attempt);
    lost.delete(itemId);
    draw(itemId);
    // A host that will not take it never says so, and one that only shows the page never answers.
    setTimeout(() => {
      if (sending.get(itemId) !== attempt || attempt.heard) return;
      sending.delete(itemId);
      if (!isPress(interaction)) lost.set(itemId, interaction);
      draw(itemId);
    }, UNHEARD_MS);
  };

  /** Has an interaction that never arrived tried once more. */
  const retry = (itemId) => {
    const interaction = lost.get(itemId);
    // In a page that loaded again only the host still has it, and tries it as it answers this.
    if (interaction === undefined) ask();
    else deliver(interaction);
  };

  const interactionOf = (itemId, kind, value) => {
    nextId += 1;
    return {
      id: `r${Date.now().toString(36)}${nextId.toString(36)}${Math.random().toString(36).slice(2, 10)}`,
      itemId,
      kind,
      value: value.slice(0, THREAD_PAGE_COMMENT_CHARS),
    };
  };

  const send = (itemId, kind, value = "", pressed = elementFor(itemId), more = {}) => {
    const element = snapshot(pressed);
    deliver({
      ...interactionOf(itemId, kind, value),
      ...(element === undefined ? {} : { element }),
      ...more,
    });
  };

  const answerNow = (itemId) => {
    const going = sending.get(itemId)?.interaction;
    return going?.kind === "answer" ? going.value : (items.get(itemId)?.answer ?? "");
  };

  const stopTyping = (itemId) => {
    clearTimeout(typing.get(itemId));
    typing.delete(itemId);
  };

  /** Saves what the item's controls say now, unless that is what is saved already. */
  const answer = (item) => {
    const itemId = idOf(item);
    stopTyping(itemId);
    const value = answerOf(controlsOf(item)).slice(0, THREAD_PAGE_COMMENT_CHARS);
    const going = sending.get(itemId)?.interaction;
    // While something else here is on its way, an undo say, what is saved is about to change.
    const settled = going === undefined ? !lost.has(itemId) : going.kind === "answer";
    if (!settled || value !== answerNow(itemId)) send(itemId, "answer", value, item);
  };

  const flush = () => {
    for (const itemId of typing.keys()) {
      const item = elementFor(itemId);
      if (item !== null) answer(item);
    }
    // On a phone one press speaks once, so there the host saves what is in an open box itself.
    if (framed) for (const box of boxes.values()) box.save();
    flushing = true;
    drawFoot();
    post(THREAD_PAGE_FLUSH_METHOD);
    setTimeout(() => {
      if (!flushing || shown.sending) return;
      flushing = false;
      // A host that tells what it is sending would have told of this.
      if (shown.sending === false) shown = { ...shown, sendFailed: true };
      drawFoot();
    }, UNHEARD_MS);
  };

  const timeOf = (at) => {
    if (at === undefined) return "";
    const date = new Date(at);
    const clock = date.toLocaleTimeString(text.locale, { hour: "2-digit", minute: "2-digit" });
    if (date.toDateString() === new Date().toDateString()) return text.at(clock);
    const day = date.toLocaleDateString(text.locale, { day: "numeric", month: "numeric" });
    return text.at(`${day} ${clock}`);
  };

  /** Where the reader's last input on an item stands, in one sentence, and what they can do. */
  const lineFor = (itemId) => {
    const item = items.get(itemId);
    if (sending.has(itemId) || inFlight.has(itemId)) return { tone: "busy", words: text.saving };
    if (gone.has(itemId)) return { tone: "failed", words: text.gone };
    if (lost.has(itemId)) {
      if (!hosted) return { tone: "failed", words: text.readOnly };
      const again = { words: text.retry, run: () => retry(itemId) };
      return { tone: "failed", words: text.notSaved, action: again };
    }
    if (item?.pending) {
      // An older server cannot take an answer back, and names none.
      const { unsentAnswerId } = item;
      const undo = unsentAnswerId !== undefined && {
        words: text.undo,
        run: () => {
          stopTyping(itemId);
          send(itemId, "clear", unsentAnswerId);
        },
      };
      return { tone: "saved", words: text.saved, action: undo };
    }
    if (item?.status === undefined) return null;
    return { tone: item.status, words: text.status[item.status](timeOf(item.sentAt)) };
  };

  // Changed in place: a node swapped under the reader's finger would lose the press.
  const lineNode = () => {
    const node = el("div", "line");
    node.setAttribute("role", "status");
    const words = el("span");
    const action = button("", null, "plain");
    let changedAt = 0;
    node.append(words, action);
    const drawLine = (line) => {
      node.hidden = line === null;
      if (line === null) return;
      node.dataset.tone = line.tone;
      if (words.textContent !== line.words) words.textContent = line.words;
      action.hidden = !line.action;
      if (!line.action) return;
      if (action.textContent !== line.action.words) {
        action.textContent = line.action.words;
        changedAt = Date.now();
      }
      action.onclick = () => {
        if (Date.now() - changedAt > MISPRESS_MS) line.action.run();
      };
    };
    return { node, drawLine };
  };

  const notesNode = (itemId) => {
    const node = el("div", "notes");
    let drawn = "";
    // The panel lies over the page, so a long text there opens only once it is pressed.
    const said = (title, words, short = itemId === PAGE) => {
      const row = el("div");
      const body = el("span", "", words);
      body.dir = "auto";
      if (title) row.append(el("b", "", title), " ");
      row.append(body);
      if (short) {
        row.className = "short";
        row.onclick = () => row.classList.toggle("short");
      }
      return row;
    };
    const drawNotes = (unread) => {
      const item = items.get(itemId);
      const key = JSON.stringify([item, unread]);
      if (key === drawn) return;
      drawn = key;
      const rows = [];
      if (unread) rows.push(said(text.chosen, item.answer));
      // What was said about an earlier choice does not describe the one that replaced it.
      const note = item?.pending ? undefined : item?.note;
      if (note !== undefined) rows.push(said(text.agent, note));
      // The agent's word takes the place of what the helper said before it. The server sees to that,
      // but the phone app may be talking to an older one.
      if (note === undefined || framed) {
        if (item?.thinking) rows.push(el("div", "quiet", text.helperReads));
        else if (item?.reply !== undefined) rows.push(said(text.helper, item.reply));
        else if (item?.failed && item.pending) rows.push(el("div", "quiet", text.helperSilent));
      }
      const comments = item?.comments ?? [];
      for (const comment of comments) {
        if (itemId === PAGE && comment.sent && comment !== comments.at(-1)) continue;
        const row = said("", `“${comment.text}”`, itemId === PAGE && comment.sent);
        if (!comment.sent) {
          const remove = button("×", () => send(itemId, "clear", comment.id));
          remove.setAttribute("aria-label", text.remove);
          row.append(" ", remove);
        }
        rows.push(row);
      }
      node.replaceChildren(...rows);
    };
    return { node, drawNotes };
  };

  /** Open comment boxes, by item id. */
  const boxes = new Map();

  const commentForm = (itemId, close) => {
    const form = el("form");
    const field = el("textarea");
    field.dir = "auto";
    field.maxLength = THREAD_PAGE_COMMENT_CHARS;
    field.placeholder = text.commentHint;
    field.setAttribute("aria-label", itemId === PAGE ? text.commentOnPage : text.comment);
    let draft;
    const type = (words) => {
      if (words === (draft?.value ?? "")) return;
      draft = interactionOf(itemId, "comment", words);
      post(THREAD_PAGE_DRAFT_METHOD, draft);
    };
    // Under the draft's own id, since the host may be saving that draft already.
    const save = () => {
      if (draft?.value) send(itemId, "comment", draft.value, undefined, { id: draft.id });
      close();
    };
    const cancel = () => {
      type("");
      close();
    };
    // The host saves a draft itself when the reader sends what is waiting, or leaves the page.
    const settle = () => {
      const saved = items.get(itemId)?.comments ?? [];
      if (queued.includes(draft?.id) || saved.some(({ id }) => id === draft?.id)) close();
    };
    boxes.set(itemId, { save, cancel, settle });
    form.append(field, el("button", "main", text.save), button(text.cancel, cancel, "plain"));
    form.onsubmit = (event) => {
      event.preventDefault();
      save();
    };
    field.oninput = () => type(field.value.trim());
    field.onkeydown = (event) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        save();
      } else if (event.key === "Escape") {
        event.stopPropagation();
        cancel();
      }
    };
    return form;
  };

  /** The 💬 button: it opens the comment box, and on a phone the reactions with it. */
  const commentToggle = (itemId, bar, slot) => {
    const setOpen = (open) => {
      bar.classList.toggle("open", open);
      toggle.setAttribute("aria-expanded", String(open));
      boxes.delete(itemId);
      slot.replaceChildren(...(open ? [commentForm(itemId, () => setOpen(false))] : []));
      if (open) slot.querySelector("textarea").focus();
    };
    const toggle = button("💬", () => {
      const box = boxes.get(itemId);
      if (box === undefined) setOpen(true);
      else box.cancel();
    });
    toggle.setAttribute("aria-label", itemId === PAGE ? text.commentOnPage : text.comment);
    toggle.setAttribute("aria-expanded", "false");
    return toggle;
  };

  const flexRowMode = (node) => {
    if (node === null) return null;
    const style = getComputedStyle(node);
    if (style.display !== "flex" && style.display !== "inline-flex") return null;
    if (!style.flexDirection.startsWith("row")) return null;
    return style.flexWrap === "nowrap" ? "nowrap" : "wrap";
  };

  const BLOCK_CONTAINERS =
    /^(?:DIV|SECTION|ARTICLE|MAIN|ASIDE|HEADER|FOOTER|FORM|FIELDSET|BLOCKQUOTE|FIGURE|LI|DD)$/;

  const blockChildOf = (item) => {
    const itemWidth = item.getBoundingClientRect().width;
    let best = null;
    let bestWidth = -1;
    for (const child of item.children) {
      if (child.tagName === "T3-REACTIONS" || child.tagName === "T3-MARK") continue;
      if (!BLOCK_CONTAINERS.test(child.tagName)) continue;
      if (flexRowMode(child) === "nowrap") continue;
      const width = child.getBoundingClientRect().width;
      if (itemWidth > 0 && width < itemWidth * 0.4) continue;
      if (width >= bestWidth) {
        best = child;
        bestWidth = width;
      }
    }
    return best;
  };

  const place = ({ itemId, host, mark }) => {
    const item = elementFor(itemId);
    if (item === null) {
      host.remove();
      mark.remove();
      return;
    }
    const summary = item.tagName === "DETAILS" ? item.querySelector(":scope > summary") : null;
    if (summary !== null) summary.append(mark);
    const controls = controlsOf(item);
    // Next to the choice itself, since a card can go on for screens after it.
    const anchor = controls.length > 0 ? controlBlock(item, controls) : (summary ?? item);
    if (anchor.tagName === "TR" && anchor.lastElementChild !== null) {
      anchor.lastElementChild.append(host);
    } else if (/^(?:TD|TH|LI|DT|DD)$/.test(anchor.tagName)) anchor.append(host);
    else if (anchor !== item || HOLDS_NO_BLOCK.test(item.tagName)) anchor.after(host);
    else if (flexRowMode(item) === "nowrap") {
      // A 100%-basis flex child inside a non-wrapping row spills past the card edge and adds page-wide scroll.
      const body = blockChildOf(item);
      if (body !== null) body.append(host);
      else if (
        flexRowMode(item.parentElement) === null &&
        !/grid/.test(getComputedStyle(item.parentElement ?? item).display)
      ) {
        item.after(host);
      } else item.append(host);
    } else item.append(host);

    const parentRow = flexRowMode(host.parentElement);
    if (parentRow === "wrap") {
      host.style.flex = "1 0 100%";
      host.style.width = "100%";
      host.style.marginBlockStart = "8px";
    } else if (parentRow === "nowrap") {
      host.style.flex = "0 0 auto";
      host.style.width = "auto";
      host.style.maxWidth = "100%";
      host.style.marginBlockStart = "0";
    } else {
      host.style.flex = "0 0 auto";
      host.style.width = "100%";
      host.style.marginBlockStart = "8px";
    }
  };

  const mount = (item) => {
    const itemId = idOf(item);
    if (!ITEM_ID.test(itemId) || itemId === PAGE || views.has(itemId)) return;
    const host = el("t3-reactions");
    host.dir = text.dir;
    // Inline-block: a line-through the page's assistant puts on an item must not strike this out.
    host.style.cssText =
      "display:none;width:100%;flex:0 0 auto;grid-column:1/-1;vertical-align:top;margin-block-start:8px";
    const mark = el("t3-mark");
    mark.style.cssText = "margin-inline-start:8px;font-size:12px;opacity:.75";
    const line = lineNode();
    const notes = notesNode(itemId);
    const bar = el("div", "bar");
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", text.group);
    const slot = el("div");
    const buttons = EMOJI.map((emoji, index) => {
      const toggle = () => send(itemId, reacted(itemId, emoji) ? "clear" : "emoji", emoji);
      const react = button(emoji, toggle, "react");
      react.setAttribute("aria-label", text.reactions[index]);
      return react;
    });
    bar.append(...buttons, commentToggle(itemId, bar, slot));
    shadow(host).append(line.node, notes.node, bar, slot);
    const view = { itemId, host, mark, line, notes, bar, buttons, answered: false };
    views.set(itemId, view);
    place(view);
  };

  const reacted = (itemId, emoji) => {
    const going = sending.get(itemId)?.interaction;
    if (going?.value === emoji && going.kind !== "comment") return going.kind === "emoji";
    return items.get(itemId)?.emoji.includes(emoji) ?? false;
  };

  /**
   * Makes the item's controls show what is saved, unless the reader is in the middle of them.
   * Returns whether they could not, so the choice has to be written out.
   */
  const syncControls = (view) => {
    const { itemId } = view;
    const item = elementFor(itemId);
    if (item === null) return false;
    const controls = controlsOf(item);
    const saved = items.get(itemId)?.answer;
    // The reader's own choice is on screen, and whatever becomes of it, it is theirs to take back.
    // One that only the host holds was made before this page loaded again, and has yet to be shown.
    if (typing.has(itemId) || sending.has(itemId) || lost.get(itemId) !== undefined) {
      view.answered = true;
      return false;
    }
    if (saved === undefined) {
      if (view.answered) resetControls(controls);
      view.answered = false;
      return false;
    }
    view.answered = true;
    return answerOf(controls) !== saved && !restoreAnswer(controls, saved);
  };

  const drawItem = (view) => {
    const { itemId, host, mark, bar, buttons } = view;
    const unread = syncControls(view);
    const line = lineFor(itemId);
    view.line.drawLine(line);
    view.notes.drawNotes(unread);
    const pressed = EMOJI.map((emoji) => reacted(itemId, emoji));
    for (const [index, react] of buttons.entries()) {
      react.setAttribute("aria-pressed", String(pressed[index]));
    }
    bar.classList.toggle("idle", line === null && !pressed.includes(true));
    // Until a host answers there is nobody to react to, but a choice still says it was not saved.
    bar.hidden = shown === null;
    host.style.display = shown === null && line === null ? "none" : "inline-block";
    mark.textContent = line === null ? "" : text.mark[line.tone];
  };

  function draw(itemId) {
    const item = elementFor(itemId);
    if (item !== null) mount(item);
    const view = views.get(itemId);
    if (view !== undefined) drawItem(view);
    drawFoot();
  }

  /** Choices the reader has not made yet and can get to. A box to type in is not one. */
  const openChoices = () => {
    const open = [];
    // The reader can sort the cards after they were mounted.
    for (const item of document.querySelectorAll(ITEM)) {
      const itemId = idOf(item);
      if (!views.has(itemId) || answerNow(itemId) !== "") continue;
      const controls = controlsOf(item);
      if (controls.every(isTyped) || answerOf(controls) !== "") continue;
      let node = item;
      while (node !== null && getComputedStyle(node).display !== "none") node = node.parentElement;
      if (node === null) open.push(item);
    }
    return open;
  };

  const goToNext = () => {
    const open = openChoices();
    const below = (item) => item.getBoundingClientRect().top > window.innerHeight / 2;
    const next = open.find(below) ?? open[0];
    if (next === undefined) return;
    const controls = controlsOf(next);
    // A card can wrap a closed <details> containing the actual question.
    for (let node = controls[0]; node !== null; node = node.parentElement) {
      if (node.tagName === "DETAILS") node.open = true;
    }
    const target = controlBlock(next, controls);
    const still = matchMedia("(prefers-reduced-motion:reduce)").matches;
    target.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
    const { outline, outlineOffset } = target.style;
    Object.assign(target.style, {
      outline: "2px solid var(--ring,currentColor)",
      outlineOffset: "4px",
    });
    setTimeout(() => Object.assign(target.style, { outline, outlineOffset }), 1_600);
  };

  const buildFoot = () => {
    const host = el("t3-reactions");
    host.dir = text.dir;
    const wrap = el("div", "foot");
    const panel = el("div", "panel");
    const rows = el("div", "rows");
    const row = (action) => {
      const node = el("div", "row");
      const words = el("span");
      node.append(words, ...(action === undefined ? [] : [action]));
      rows.append(node);
      return { node, words };
    };
    const retryAll = () => {
      for (const itemId of lost.keys()) retry(itemId);
    };
    const unsaved = row(button(text.retry, retryAll, "plain"));
    unsaved.node.dataset.tone = "failed";
    const sendButton = button(text.sendNow, flush, "main");
    const unsent = row(sendButton);
    const open = row(button(text.next, goToNext, "plain"));
    const lastSent = row();
    const line = lineNode();
    const notes = notesNode(PAGE);
    const slot = el("div", "slot");
    rows.append(line.node, notes.node);
    panel.append(commentToggle(PAGE, panel, slot), rows, slot);
    wrap.append(panel);
    shadow(host).append(wrap);
    document.body.append(host);
    // The panel covers the end of the page, so the page can always scroll past it.
    new ResizeObserver(() => {
      document.body.style.paddingBlockEnd = `${panel.offsetHeight + 24}px`;
    }).observe(panel);
    return { wrap, unsaved, sendButton, unsent, open, lastSent, line, notes };
  };

  const unsentWords = () => {
    if (shown.sendFailed && !flushing) {
      const allSaved = lost.size + sending.size + inFlight.size === 0;
      return allSaved ? `${text.sendFailed} ${text.allSaved}` : text.sendFailed;
    }
    const left = Math.ceil((sendAt - Date.now()) / 1_000);
    if (flushing || (sendAt > 0 && left <= 0)) return text.sending;
    if (sendAt === 0) return text.pending(shown.pending);
    const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    const when = shown.sendsOnLeave === true ? text.sendsBoth(time) : text.sendsIn(time);
    return `${text.pending(shown.pending)} ${when}`;
  };

  function drawFoot() {
    if (foot === null) return;
    const { unsaved, sendButton, unsent, open, lastSent, line, notes } = foot;
    const drawRow = (row, words) => {
      row.node.hidden = words === null;
      if (words !== null) row.words.textContent = words;
    };
    // One about the whole page has its own line below.
    const failing = [...lost.keys()].filter((itemId) => itemId !== PAGE).length;
    drawRow(unsaved, failing === 0 ? null : text.unsaved(failing));
    const waiting = flushing || shown.sendFailed || shown.pending > 0;
    drawRow(unsent, waiting ? unsentWords() : null);
    unsent.node.dataset.tone = shown.sendFailed && !flushing ? "failed" : "";
    sendButton.hidden = flushing;
    sendButton.textContent = shown.sendFailed ? text.retry : text.sendNow;
    const choices = openChoices().length;
    drawRow(open, choices === 0 ? null : text.open(choices));
    const sentAt = Math.max(0, ...[...items.values()].map((item) => item.sentAt ?? 0));
    const ofPage = lineFor(PAGE);
    const quiet = !waiting && failing === 0 && sentAt > 0 && ofPage === null;
    drawRow(lastSent, quiet ? text.lastSent(timeOf(sentAt)) : null);
    line.drawLine(ofPage);
    notes.drawNotes(false);
  }

  const tick = () => {
    if (behind && !busy()) drawPage();
    if (sendAt === 0 || document.hidden) return;
    foot.unsent.words.textContent = unsentWords();
    if (Date.now() < Math.max(sendAt + 1_500, askAt)) return;
    askAt = Date.now() + 5_000;
    ask();
  };

  /** Items as the agent wrote them, kept before the assistant's first change to each. */
  const originals = new Map();
  let drawnPatches = [];
  /** Whether the assistant's changes wait for the reader to be done. */
  let behind = false;

  const applyPatch = ({ itemId, op, name, value = "", html = "" }) => {
    const item = elementFor(itemId);
    if (item === null) return;
    if (!originals.has(itemId)) {
      const original = item.cloneNode(true);
      for (const added of original.querySelectorAll("t3-reactions,t3-mark")) added.remove();
      originals.set(itemId, original);
    }
    if (op === "setAttr" && name && name !== "data-t3-item") item.setAttribute(name, value);
    else if (op === "addClass" && value) item.classList.add(value);
    else if (op === "removeClass" && value) item.classList.remove(value);
    else if (op === "replaceInner") item.innerHTML = html;
    else if (op === "append") item.insertAdjacentHTML("beforeend", html);
    else if (op === "replaceElement") {
      const template = el("template");
      template.innerHTML = html;
      const next = template.content.firstElementChild;
      if (next === null) return;
      next.setAttribute("data-t3-item", itemId);
      item.replaceWith(next);
    }
  };

  const syncPatches = (patches) => {
    const ids = patches.map((patch) => patch.id);
    const added = drawnPatches.every((id, index) => ids[index] === id);
    if (!added) {
      for (const [itemId, original] of originals) elementFor(itemId)?.replaceWith(original);
      originals.clear();
    }
    for (const patch of patches.slice(added ? drawnPatches.length : 0)) {
      const view = views.get(patch.itemId);
      view?.host.remove();
      view?.mark.remove();
      try {
        applyPatch(patch);
      } catch {
        // One change the page cannot take must not keep the rest from the reader.
      }
    }
    drawnPatches = ids;
  };

  // What moves in the page loses the keyboard, the press on it, or a choice that is not saved yet.
  const busy = () =>
    written() !== null || typing.size + sending.size + lost.size > 0 || page.matches(":active");

  /** Draws what the host last said, apart from changes that would interrupt the reader. */
  const drawPage = () => {
    behind = busy();
    if (!behind) syncPatches(shown.patches);
    for (const view of views.values()) {
      // Such a change took it off the page, or the page's own script drew the item again.
      if (!view.host.isConnected) place(view);
      drawItem(view);
    }
    drawFoot();
  };

  const landed = ({ id, itemId, kind, value }) => {
    const item = items.get(itemId);
    const commented = (commentId) => item?.comments.some((comment) => comment.id === commentId);
    if (kind === "answer") return (item?.answer ?? "") === value;
    if (kind === "comment") return commented(id) === true;
    if (kind === "emoji") return item?.emoji.includes(value) === true;
    return (
      kind === "clear" &&
      !item?.emoji.includes(value) &&
      !commented(value) &&
      item?.unsentAnswerId !== value
    );
  };

  /** Squares what this page is still waiting for with what the host says became of it. */
  const settle = (unsent) => {
    const refused = (itemId) => unsent.has(itemId) || gone.has(itemId);
    for (const [itemId, attempt] of sending) {
      if (inFlight.has(itemId)) attempt.heard = true;
      else if (attempt.heard || refused(itemId) || landed(attempt.interaction)) {
        sending.delete(itemId);
        const { interaction } = attempt;
        if (unsent.has(itemId) && !isPress(interaction)) lost.set(itemId, interaction);
      }
    }
    for (const [itemId, interaction] of lost) {
      if (unsent.has(itemId)) continue;
      const known = interaction === undefined || gone.has(itemId) || inFlight.has(itemId);
      if (known || landed(interaction)) lost.delete(itemId);
    }
    for (const itemId of unsent) {
      if (!lost.has(itemId) && !sending.has(itemId)) lost.set(itemId, undefined);
    }
  };

  const tabbed = [];
  const hear = (hears) => {
    listening = hears;
    if (!hears) {
      for (const item of tabbed.splice(0)) item.removeAttribute("tabindex");
      endPress("drop");
      return;
    }
    for (const itemId of views.keys()) {
      const item = elementFor(itemId);
      if (item === null || item.hasAttribute("tabindex")) continue;
      item.tabIndex = 0;
      tabbed.push(item);
    }
  };

  const apply = (state, hears) => {
    hosted = true;
    inFlight = new Set(state.inFlight);
    gone = new Set(state.gone);
    queued = state.queued ?? [];
    items = new Map(state.items.map((item) => [item.itemId, item]));
    if (state.unread) {
      settle(new Set(state.unsent));
      // The host knows only what the reader did here, some of it before this page loaded again.
      for (const itemId of new Set([...views.keys(), ...inFlight, ...lost.keys()])) draw(itemId);
      return;
    }
    const first = shown === null;
    shown = state;
    flushing = state.sending === true;
    // The host's own clock time, where it gives one: the state may be older than this message.
    const sends = state.pending > 0 && !state.sendFailed && state.autoSendInMs !== undefined;
    sendAt = sends ? (state.autoSendAt ?? Date.now() + state.autoSendInMs) : 0;
    settle(new Set(state.unsent));
    if (first) {
      for (const item of document.querySelectorAll(ITEM)) mount(item);
      foot = buildFoot();
      makeRoom();
      // Filtering a page changes the reachable questions without changing server state.
      new MutationObserver(() => drawFoot()).observe(document.body, {
        attributes: true,
        attributeFilter: ["hidden"],
        subtree: true,
      });
      setInterval(tick, 1_000);
    }
    drawPage();
    document.dispatchEvent(new Event("t3-page-answers-restored"));
    hear(hears);
    for (const box of boxes.values()) box.settle();
    // Only for a host that does not keep the whole view: two of them would pull the page apart.
    if (first && !moved && !view.restores() && state.place > 0) {
      window.scrollTo({ top: state.place, behavior: "instant" });
    }
  };

  window.addEventListener("message", ({ data, source }) => {
    if (source !== (framed ? window.parent : window) || data?.jsonrpc !== "2.0") return;
    const ofState =
      data.method === THREAD_PAGE_STATE_METHOD || data.method === THREAD_PAGE_APP_STATE_METHOD;
    if (!ofState || !Array.isArray(data.params?.state?.items)) return;
    apply(data.params.state, data.params.listening === true);
  });

  // The host keeps the reader's place, and gives it back once the agent wrote the page anew.
  let moved = false;
  let resting;
  window.addEventListener(
    "scroll",
    () => {
      moved = true;
      clearTimeout(resting);
      resting = setTimeout(() => post(THREAD_PAGE_PLACE_METHOD, { y: scrollY }), SCROLL_PAUSE_MS);
    },
    { passive: true },
  );

  // Tells the host when to look for itself whether a person is behind what this page asks for. Every
  // press does, since the phone lets one speak only once, however soon the next follows it.
  const gesture = (event) => {
    if (event.isTrusted && !event.repeat) post(THREAD_PAGE_GESTURE_METHOD);
  };

  // Only a control inside an item is an answer: a filter or a search box changes the view.
  const answeredItem = (event) =>
    event.isTrusted && !ours(event.target) && isAnswerControl(event.target)
      ? itemOf(event.target)
      : null;

  document.addEventListener(
    "change",
    (event) => {
      const item = answeredItem(event);
      if (item !== null && !isTyped(event.target)) answer(item);
    },
    true,
  );
  // A field reports a change only once it is left. Leaving the page is not leaving the field, and
  // saving as it is left would take away the "Undo" that the reader is just pressing.
  document.addEventListener(
    "input",
    (event) => {
      const item = answeredItem(event);
      if (item === null || !isTyped(event.target)) return;
      const itemId = idOf(item);
      clearTimeout(typing.get(itemId));
      typing.set(
        itemId,
        setTimeout(() => answer(item), TYPING_PAUSE_MS),
      );
      // The host saves this if the page closes before the pause is over.
      const typed = answerOf(controlsOf(item));
      post(THREAD_PAGE_DRAFT_METHOD, interactionOf(itemId, "answer", typed));
    },
    true,
  );

  const pressedItemId = (node) => {
    const item = itemOf(node);
    return item === null ? PAGE : idOf(item);
  };
  let press = null;
  let skipClick = null;

  document.addEventListener(
    "click",
    (event) => {
      const { target } = event;
      if (!event.isTrusted || ours(target)) return;
      const skip = skipClick;
      skipClick = null;
      const within = skip !== null && (skip.node.contains(target) || target.contains(skip.node));
      if (within && Date.now() < skip.until) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // Pressing the option a page marked beforehand changes nothing, yet it is how one accepts it.
      const item = target.type === "radio" ? itemOf(target) : null;
      if (item !== null) setTimeout(() => answer(item));
      // A bare press says something only while the reader is talking about what they press.
      if (
        !listening ||
        target === page ||
        target === document.body ||
        target.closest(
          'a[href],input,select,textarea,label,option,summary,[data-t3-tabs] [role="tab"],[data-t3-filter],[data-t3-reset],[data-t3-more],[data-t3-sortable] button',
        ) !== null ||
        String(getSelection() ?? "") !== ""
      ) {
        return;
      }
      send(pressedItemId(target), "tap", "", target);
    },
    true,
  );

  // how: "send" on release, "drop" when the press was interrupted, "key" for a key that came up.
  function endPress(how) {
    const ended = press;
    if (ended === null) return;
    press = null;
    clearTimeout(ended.wait);
    clearTimeout(ended.cap);
    const { node } = ended;
    if (!ended.held) {
      if (how === "key") send(pressedItemId(node), "tap", "", node);
      return;
    }
    node.style.outline = ended.outline;
    node.style.outlineOffset = ended.outlineOffset;
    page.style.userSelect = page.style.webkitUserSelect = "";
    if (how === "drop") return;
    if (how === "send") skipClick = { node, until: Date.now() + 400 };
    send(pressedItemId(node), "hold", "", node, { heldMs: Math.round(Date.now() - ended.at) });
  }

  const beginPress = (node, x, y) => {
    endPress("drop");
    const { outline, outlineOffset } = node.style;
    const begun = { node, at: Date.now(), x, y, held: false, outline, outlineOffset };
    begun.wait = setTimeout(() => {
      begun.held = true;
      node.style.outline = "2px solid var(--ring,currentColor)";
      node.style.outlineOffset = "2px";
      page.style.userSelect = page.style.webkitUserSelect = "none";
    }, HOLD_AFTER_MS);
    begun.cap = setTimeout(() => {
      if (press === begun) endPress("send");
    }, THREAD_PAGE_MAX_HOLD_MS);
    press = begun;
  };

  document.addEventListener(
    "pointerdown",
    (event) => {
      const { target } = event;
      gesture(event);
      if (!listening || !event.isTrusted || event.button !== 0 || ours(target)) return;
      if (target !== page && target !== document.body) {
        beginPress(target, event.clientX, event.clientY);
      }
    },
    true,
  );
  document.addEventListener(
    "pointermove",
    (event) => {
      if (press === null || press.held) return;
      if (Math.abs(event.clientX - press.x) + Math.abs(event.clientY - press.y) > 12) {
        endPress("drop");
      }
    },
    true,
  );
  document.addEventListener("pointerup", () => endPress("send"), true);
  // A scroll or a system gesture took the pointer: the reader did not finish a hold.
  document.addEventListener("pointercancel", () => endPress("drop"), true);
  window.addEventListener("blur", () => endPress("drop"));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) endPress("drop");
  });
  document.addEventListener(
    "contextmenu",
    (event) => {
      if (press?.held) event.preventDefault();
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (event) => {
      const { target } = event;
      gesture(event);
      if (!listening || !event.isTrusted || event.repeat || press !== null || ours(target)) return;
      if ((event.key !== " " && event.key !== "Enter") || !target.matches(ITEM)) return;
      if (target.matches("a[href],button,input,select,textarea,label,option,summary")) return;
      event.preventDefault();
      beginPress(target, 0, 0);
    },
    true,
  );
  document.addEventListener(
    "keyup",
    (event) => {
      if (press !== null && (event.key === " " || event.key === "Enter")) endPress("key");
    },
    true,
  );

  // A phone's keyboard leaves little of the page, and the panel would lie over the words in it.
  const makeRoom = () => {
    if (foot === null) return;
    const field = written();
    const inPage = field !== null && !foot.wrap.contains(field);
    // Zooming in leaves less of the page in view as well, which the scale takes out again.
    const { height, scale } = visualViewport;
    foot.wrap.classList.toggle("aside", inPage && height * scale < innerHeight * 0.8);
  };
  visualViewport.addEventListener("resize", makeRoom);
  document.addEventListener("focusin", makeRoom);

  // The phone app adds this once the page has loaded, and a quick reader has chosen by then.
  const focused = document.activeElement;
  if (focused !== null && isAnswerControl(focused) && isChanged(focused)) {
    const item = itemOf(focused);
    if (item !== null) {
      post(THREAD_PAGE_GESTURE_METHOD);
      answer(item);
    }
  }

  let hellos = 0;
  const hello = () => {
    if (shown !== null || hellos === 40) return;
    hellos += 1;
    ask();
    setTimeout(hello, hellos < 4 ? 1_500 : 10_000);
  };
  hello();
}

// Pages published before the bootstrap did this get it as they are served. In the phone app only the
// app's own script listens, because an app that cannot answer would leave the link dead.
if (framed) listenForPromptLinks((message) => window.parent.postMessage(message, "*"));

if (native || framed) {
  // On its own mark: the copy an older server put in the page keeps no view, so the app's does.
  const view = (window.__t3view ??= installThreadPageView());
  // That copy marks itself 1; it never hears the app's state.
  if (window.__t3rx !== 2) {
    window.__t3rx = 2;
    start(view);
  }
}
