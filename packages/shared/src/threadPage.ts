import {
  THREAD_PAGE_COMMENT_MAX_CHARS,
  THREAD_PAGE_WHOLE_PAGE_ITEM_ID,
  ThreadPageInteraction,
  type ProjectScript,
  type ProjectScriptIcon,
  type ThreadPageState,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export const THREAD_PAGE_TOOL_NAME = "thread_page_update";
export const THREAD_PAGE_READ_TOOL_NAME = "thread_page_read";

export const THREAD_ATTACHMENT_SEGMENT_MAX_CHARS = 80;
export const PENDING_ATTACHMENT_THREAD_SEGMENT = "pending";

// Fixed per thread so every client can address the page without a wire field; the server
// serves it no-cache because its bytes change in place.
const THREAD_PAGE_UUID = "00000000-0000-4000-8000-746872656164";
const THREAD_PAGE_ID_SUFFIX = `-${THREAD_PAGE_UUID}-html`;

export function toSafeThreadAttachmentSegment(threadId: string): string | null {
  const segment = threadId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gi, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, THREAD_ATTACHMENT_SEGMENT_MAX_CHARS)
    .replace(/[-_]+$/g, "");
  if (segment.length === 0) {
    return null;
  }
  return segment === PENDING_ATTACHMENT_THREAD_SEGMENT ? "_pending" : segment;
}

export function threadPageAttachmentId(threadId: string): string | null {
  const segment = toSafeThreadAttachmentSegment(threadId);
  return segment === null ? null : `${segment}${THREAD_PAGE_ID_SUFFIX}`;
}

export function isThreadPageAttachmentId(attachmentId: string): boolean {
  return attachmentId.toLowerCase().endsWith(THREAD_PAGE_ID_SUFFIX);
}

export const THREAD_PAGE_SCRIPTS_ELEMENT_ID = "t3-thread-scripts";
const MAX_THREAD_SCRIPTS = 20;
const THREAD_SCRIPTS_BLOCK = new RegExp(
  String.raw`<script\b[^>]*\bid\s*=\s*["']${THREAD_PAGE_SCRIPTS_ELEMENT_ID}["'][^>]*>([\s\S]*?)</script>`,
  "i",
);
const THREAD_SCRIPT_ICONS: ReadonlySet<string> = new Set<ProjectScriptIcon>([
  "play",
  "test",
  "lint",
  "configure",
  "build",
  "debug",
]);

/**
 * The thread's own scripts, declared by its page as
 * `<script type="application/json" id="t3-thread-scripts">[{"name","command","icon"?}]</script>`.
 * Malformed entries are dropped; a page without the block has none.
 */
export function parseThreadPageScripts(html: string): ReadonlyArray<ProjectScript> {
  const block = THREAD_SCRIPTS_BLOCK.exec(html)?.[1];
  if (block === undefined) return [];
  let entries: unknown;
  try {
    entries = JSON.parse(block);
  } catch {
    return [];
  }
  if (!Array.isArray(entries)) return [];
  const scripts: Array<ProjectScript> = [];
  for (const entry of entries) {
    if (scripts.length >= MAX_THREAD_SCRIPTS) break;
    if (typeof entry !== "object" || entry === null) continue;
    const { name, command, icon } = entry as Record<string, unknown>;
    if (typeof name !== "string" || typeof command !== "string") continue;
    const trimmedName = name.trim().slice(0, 80);
    const trimmedCommand = command.trim();
    if (trimmedName.length === 0 || trimmedCommand.length === 0) continue;
    scripts.push({
      id: `thread-script-${scripts.length + 1}`,
      name: trimmedName,
      command: trimmedCommand,
      icon:
        typeof icon === "string" && THREAD_SCRIPT_ICONS.has(icon)
          ? (icon as ProjectScriptIcon)
          : "play",
      runOnWorktreeCreate: false,
    });
  }
  return scripts;
}

export const THREAD_PAGE_ACK_TOOL_NAME = "thread_page_ack";

/** Model-facing: how a page author makes its parts reactable. */
export const THREAD_PAGE_ITEMS_GUIDE = `Give every item, finding, decision or question the reader may respond to a stable data-t3-item="ID" (letters, digits, . _ : -; keep the id when the wording changes) and a short data-t3-label. T3 draws working reaction, comment and voice controls on each marked element and sends you what the reader did in a "[Thread page · batch …]" message; answer it per item with ${THREAD_PAGE_ACK_TOOL_NAME}. For a decision put native radio, select or textarea controls inside the marked element; their value is reported as the answer. Never draw your own reaction or send buttons.`;

/** The reactions file beside a thread page's `.html`, removed wherever the page is. */
export const THREAD_PAGE_STATE_SUFFIX = ".reactions.json";

export interface ThreadPageItemDeclaration {
  readonly id: string;
  readonly label: string | undefined;
}

const ITEM_TAG = /<[a-z][^<>]*?\sdata-t3-item\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))[^<>]*>/gi;
const ITEM_LABEL = /\sdata-t3-label\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/i;
const ITEM_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const MAX_ITEM_LABEL_CHARS = 120;

const decodeAttribute = (value: string) =>
  value
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

// An id inside a script string, a style rule, a comment or a template is not an element.
const NOT_MARKUP =
  /<!--[\s\S]*?(?:-->|$)|<(script|style|template|textarea|title)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;

/** The items a page marks with `data-t3-item`, in page order, each id once. */
export function parseThreadPageItems(html: string): ReadonlyArray<ThreadPageItemDeclaration> {
  const items = new Map<string, ThreadPageItemDeclaration>();
  for (const match of html.replace(NOT_MARKUP, " ").matchAll(ITEM_TAG)) {
    const id = match[1] ?? match[2] ?? match[3] ?? "";
    if (!ITEM_ID.test(id) || id === THREAD_PAGE_WHOLE_PAGE_ITEM_ID || items.has(id)) continue;
    const labelMatch = ITEM_LABEL.exec(match[0]);
    const label = decodeAttribute(labelMatch?.[1] ?? labelMatch?.[2] ?? labelMatch?.[3] ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_ITEM_LABEL_CHARS);
    items.set(id, { id, label: label.length === 0 ? undefined : label });
  }
  return [...items.values()];
}

const READY_METHOD = "t3/thread-page/ready";
const INTERACT_METHOD = "t3/thread-page/interact";
const FLUSH_METHOD = "t3/thread-page/flush";
const STATE_METHOD = "t3/thread-page/state";
const GESTURE_METHOD = "t3/thread-page/gesture";

export type ThreadPageRequest =
  | { readonly type: "ready" }
  | { readonly type: "flush" }
  /** The reader pressed a key or a pointer in the page; a host that can check it remembers when. */
  | { readonly type: "gesture" }
  | {
      readonly type: "interact";
      readonly interaction: ThreadPageInteraction;
      /** How long the reader held the element, for a `hold`: the window their speech attaches to. */
      readonly heldMs: number | undefined;
    };

const decodeInteraction = Schema.decodeUnknownOption(ThreadPageInteraction);
// The page ends a hold itself at this length, so no real one reports more.
const MAX_HOLD_MS = 60_000;
const HOLD_SLACK_MS = 1_500;
const GESTURE_MS = 5_000;
// A choice made in a native picker, or typed and left, reports some time after the last touch.
const ANSWER_GESTURE_MS = 60_000;

/**
 * Whether a request may speak for the reader, given when the host last saw them touch the page.
 * The page can forge any request, so only the host's own observation counts. A hold began with the
 * press the host saw, so it can only be as long as the time since then, and only while the reader
 * is still in the page (`focused`). The page's own `heldMs` never widens the window.
 */
export function threadPageGestureAllows(
  request: ThreadPageRequest,
  lastGestureAt: number,
  now: number,
  focused: boolean,
): boolean {
  if (request.type === "ready" || request.type === "gesture") return true;
  const age = now - lastGestureAt;
  if (age < 0) return false;
  if (request.type === "flush") return age <= GESTURE_MS;
  if (request.interaction.kind === "hold") {
    return (
      focused &&
      age <= MAX_HOLD_MS + HOLD_SLACK_MS &&
      Math.abs(age - (request.heldMs ?? 0)) <= HOLD_SLACK_MS
    );
  }
  return age <= (request.interaction.kind === "answer" ? ANSWER_GESTURE_MS : GESTURE_MS);
}

/**
 * What a thread page asks of its host. The page is agent-authored and can forge any of these, so
 * the host supplies the thread and the server checks the rest.
 */
export function readThreadPageRequest(data: unknown): ThreadPageRequest | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { jsonrpc, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0") return undefined;
  if (method === READY_METHOD) return { type: "ready" };
  if (method === FLUSH_METHOD) return { type: "flush" };
  if (method === GESTURE_METHOD) return { type: "gesture" };
  if (method !== INTERACT_METHOD || typeof params !== "object" || params === null) return undefined;
  const { heldMs, ...rest } = params as Record<string, unknown>;
  const interaction = decodeInteraction(rest);
  return interaction._tag === "None"
    ? undefined
    : {
        type: "interact",
        interaction: interaction.value,
        heldMs:
          typeof heldMs === "number" && heldMs > 0 ? Math.min(heldMs, MAX_HOLD_MS) : undefined,
      };
}

/** The server's state, plus what only the host knows: what it could not deliver and what is on its way. */
export type ThreadPageShown = ThreadPageState & {
  readonly unsent?: ReadonlyArray<string>;
  /** Items with an interaction the host is still delivering, so the page keeps showing "received". */
  readonly inFlight?: ReadonlyArray<string>;
};

/** `listening`: the host has a live microphone, so the page reports holds for speech to attach to. */
export function threadPageStateMessage(state: ThreadPageShown, listening: boolean) {
  return { jsonrpc: "2.0", method: STATE_METHOD, params: { state, listening } } as const;
}

const REACTION_EMOJI = ["👍", "👎", "❓", "❤️"] as const;
const HOLD_AFTER_MS = 350;

const REACTIONS_CSS =
  ":host{display:block;font:13px/1.4 var(--font-sans,system-ui);color:var(--foreground,inherit);text-align:start}" +
  ".bar{display:flex;flex-wrap:wrap;align-items:center;gap:4px}" +
  "button{font:inherit;color:inherit;background:transparent;border:1px solid transparent;border-radius:999px;min-width:30px;height:30px;padding:0 7px;cursor:pointer;line-height:1}" +
  "button:hover{background:var(--secondary,rgba(127,127,127,.18))}" +
  "button:focus-visible,textarea:focus-visible{outline:2px solid var(--ring,currentColor);outline-offset:1px}" +
  "button[aria-pressed=true]{background:var(--secondary,rgba(127,127,127,.22));border-color:var(--border,rgba(127,127,127,.45))}" +
  "button:disabled{opacity:.5;cursor:default}" +
  ".idle>button{opacity:.55}.idle:hover>button,.idle:focus-within>button{opacity:1}" +
  "@media (hover:none){.idle>button{opacity:.85}button{min-width:36px;height:36px}}" +
  ".chip{margin-inline-start:auto;font-size:12px;padding:2px 8px;border-radius:999px;border:1px solid var(--border,rgba(127,127,127,.45));color:var(--muted-foreground,inherit);overflow-wrap:anywhere}" +
  ".chip:empty{display:none}" +
  // Runs once per call, never loops.
  "@keyframes t3in{from{opacity:.15}to{opacity:1}}.chip.busy{animation:t3in .6s 1}" +
  ".chip.done{border-color:var(--success,currentColor);color:var(--success,inherit)}" +
  ".chip.blocked,.chip.declined,.chip.failed{border-color:var(--destructive,currentColor);color:var(--destructive,inherit)}" +
  ".chip.handling,.chip.sent{border-color:var(--info,currentColor);color:var(--info,inherit)}" +
  ".notes{font-size:12px;color:var(--muted-foreground,inherit);overflow-wrap:anywhere}" +
  ".notes>div{display:flex;align-items:center;gap:4px;margin-block-start:2px}" +
  ".chip,.notes span,.notes>.reply{unicode-bidi:plaintext}.notes>.reply{display:block;color:var(--foreground,inherit);font-size:13px;white-space:pre-wrap;margin-block-start:4px;padding-inline-start:8px;border-inline-start:2px solid var(--border,currentColor)}.notes>.reply::before{content:'✦ ';color:var(--muted-foreground,inherit)}" +
  ".notes button{min-width:24px;height:24px;padding:0 4px}" +
  "form{display:flex;flex-wrap:wrap;gap:6px;margin-block-start:6px}form[hidden]{display:none}" +
  "textarea{flex:1 1 100%;box-sizing:border-box;min-height:56px;font:inherit;color:var(--foreground,inherit);background:var(--background,transparent);border:1px solid var(--input,var(--border,rgba(127,127,127,.45)));border-radius:var(--radius,8px);padding:6px 8px;resize:vertical}" +
  ".primary{background:var(--primary,#444);color:var(--primary-foreground,#fff);padding:0 12px}" +
  ".primary:hover{background:var(--primary,#444)}" +
  ".plain{border-color:var(--border,rgba(127,127,127,.45));padding:0 12px}" +
  ".foot{position:fixed;inset-inline:0;inset-block-end:0;z-index:2147483000;display:flex;justify-content:flex-end;padding:8px;pointer-events:none}" +
  ".panel{pointer-events:auto;max-width:100%;max-height:50vh;overflow:auto;box-sizing:border-box;background:var(--popover,var(--card,Canvas));color:var(--popover-foreground,var(--foreground,CanvasText));border:1px solid var(--border,rgba(127,127,127,.45));border-radius:var(--radius,10px);padding:6px 8px;box-shadow:0 2px 10px rgba(0,0,0,.18)}" +
  ".panel.wide{flex:1}.timer{font-size:12px;color:var(--muted-foreground,inherit);font-variant-numeric:tabular-nums}";

// Labels of controls and of the transport marks, for a reader who cannot see the glyphs. What the
// page says about a reaction is the concierge's or the agent's own words, never copy from here.
const REACTIONS_COPY = {
  en: {
    emoji: ["Like", "Dislike", "Question", "Love"],
    comment: "Comment",
    send: "Send",
    cancel: "Cancel",
    placeholder: "Note for the agent…",
    remove: "Remove comment",
    sendAll: "Send to agent",
    retry: "Retry sending",
    page: "Comment on the page",
    group: "Reactions",
    busy: "Received, thinking…",
    unsent: "Not sent. Try again.",
    assistant: "Page assistant",
    failed: "No reply. Your input is kept and still goes to the agent.",
    status: {
      sent: "Sent to the agent",
      handling: "The agent is on it",
      done: "Done",
      blocked: "Blocked",
      declined: "Declined",
    },
  },
  he: {
    emoji: ["אהבתי", "לא אהבתי", "שאלה", "מעולה"],
    comment: "הערה",
    send: "שלח",
    cancel: "ביטול",
    placeholder: "הערה לסוכן…",
    remove: "הסר הערה",
    sendAll: "שלח לסוכן",
    retry: "נסה לשלוח שוב",
    page: "הערה על הדף",
    group: "תגובות",
    busy: "התקבל, חושב…",
    unsent: "לא נשלח. נסו שוב.",
    assistant: "עוזר הדף",
    failed: "אין תשובה. מה ששלחת נשמר ועדיין יועבר לסוכן.",
    status: {
      sent: "נשלח לסוכן",
      handling: "הסוכן מטפל",
      done: "בוצע",
      blocked: "חסום",
      declined: "נדחה",
    },
  },
};

const STATUS_GLYPHS = { sent: "➜", handling: "◐", done: "✓", blocked: "⛔", declined: "✕" };

/**
 * Appended after a served thread page (never stored in it), so every page gets the same reaction
 * bars and a fix needs no rewrite. It reports each press, hold, reaction, answer and comment
 * through the host bridge, applies the concierge's patches in place, and stays hidden until a
 * host answers `ready` with the page's state, which an older client never does.
 */
export const THREAD_PAGE_REACTIONS_SCRIPT = String.raw`<script>(function(){
if(window.__t3rx)return;window.__t3rx=1;
var N=window.ReactNativeWebView,F=window.parent!==window;if(!N&&!F)return;
var D=document,H=D.documentElement,ID=/^[A-Za-z0-9_.:-]{1,128}$/,PAGE=${JSON.stringify(THREAD_PAGE_WHOLE_PAGE_ITEM_ID)},MAX=${THREAD_PAGE_COMMENT_MAX_CHARS};
var he=/^(he|iw)/i.test(H.lang||navigator.language||"");
var T=${JSON.stringify(REACTIONS_COPY)}[he?"he":"en"],E=${JSON.stringify(REACTION_EMOJI)},G=${JSON.stringify(STATUS_GLYPHS)},CSS=${JSON.stringify(REACTIONS_CSS)};
var bars={},base={},order="",rev="",active=false,listening=false,deadline=0,timer=0,sheet=null,seq=0,foot=null,press=null,skip=null,gestureAt=0,tabbed=[],local={},last={},lost={},lostKey="",fly={},flyKey="";
function post(method,params){var m={jsonrpc:"2.0",method:method,params:params||{}};if(F)window.parent.postMessage(m,"*");else N.postMessage(JSON.stringify(m));}
function rid(){seq++;return "r"+Date.now().toString(36)+seq.toString(36)+Math.random().toString(36).slice(2,10);}
function squash(s,n){return String(s||"").replace(/\s+/g," ").trim().slice(0,n);}
function nth(n){var i=1,s=n;while((s=s.previousElementSibling))if(s.tagName===n.tagName)i++;return i;}
function path(n){var out=[],i=0;for(;n&&n.nodeType===1&&n!==H&&i<5;n=n.parentElement,i++)out.unshift(n.tagName.toLowerCase()+(n.id?"#"+n.id:"")+(n.getAttribute("data-t3-item")?"[item="+n.getAttribute("data-t3-item")+"]":":nth-of-type("+nth(n)+")"));return out.join(">").slice(0,300);}
function snap(n){if(!n||n.nodeType!==1||n===D.body||n===H)return undefined;var o=owner(n);if(o&&o!==n&&!squash(n.textContent,1))n=o;return {path:path(n),text:squash(n.textContent,600),html:String(n.outerHTML||"").replace(/<t3-reactions[^>]*><\/t3-reactions>/g,"").slice(0,2000)};}
function target(id){return id===PAGE?null:D.querySelector('[data-t3-item="'+id+'"]');}
function send(itemId,kind,value,node,heldMs){var p={id:rid(),itemId:itemId,kind:kind,value:String(value||"").slice(0,MAX)},s=snap(node||target(itemId));if(s)p.element=s;if(heldMs)p.heldMs=Math.round(heldMs);post(${JSON.stringify(INTERACT_METHOD)},p);
// Shown at once, before the host has answered: the reader sees the touch was taken.
var at=Date.now();local[itemId]=at;delete lost[itemId];mark(itemId);
// A host that refused the request never says so: stop claiming it was received.
setTimeout(function(){if(local[itemId]===at&&!fly[itemId]){delete local[itemId];mark(itemId);}},2500);}
function mark(itemId){var b=itemId===PAGE?foot:bars[itemId],g;if(!b)return;g=chipFor(b.chip,last[itemId]||{itemId:itemId});if(b.mark)b.mark.textContent=g;if(b.bar&&g)b.bar.className="bar";}
function el(tag,cls,text){var n=D.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;}
function shadow(host){var r=host.attachShadow({mode:"open"});try{if(!sheet){sheet=new CSSStyleSheet();sheet.replaceSync(CSS);}r.adoptedStyleSheets=[sheet];}catch(x){r.appendChild(el("style",null,CSS));}return r;}
function form(root,onSend){var f=el("form"),t=el("textarea"),s=el("button","primary",T.send),c=el("button","plain",T.cancel);f.hidden=true;t.dir="auto";t.maxLength=MAX;t.placeholder=T.placeholder;t.setAttribute("aria-label",T.comment);s.type="submit";c.type="button";f.appendChild(t);f.appendChild(s);f.appendChild(c);
var close=function(){f.hidden=true;t.value="";};
f.addEventListener("submit",function(e){e.preventDefault();var v=t.value.trim();if(v)onSend(v);close();});
c.addEventListener("click",close);
t.addEventListener("keydown",function(e){if(e.key==="Enter"&&(e.metaKey||e.ctrlKey)){e.preventDefault();s.click();}else if(e.key==="Escape"){e.stopPropagation();close();}});
root.appendChild(f);return {toggle:function(){f.hidden=!f.hidden;if(!f.hidden)t.focus();}};}
function place(node,b){var t=node.tagName,s,c;b.summary=null;
if(t==="DETAILS"){s=node.querySelector("summary");if(s&&s.parentNode===node){s.insertAdjacentElement("afterend",b.host);b.summary=s;if(b.mark.parentNode!==s)s.appendChild(b.mark);return;}}
if(b.mark.parentNode)b.mark.parentNode.removeChild(b.mark);
if(t==="TR"){c=node.cells[node.cells.length-1];if(c){c.appendChild(b.host);return;}}
if(/^(TABLE|THEAD|TBODY|TFOOT|UL|OL|DL|SELECT|INPUT|TEXTAREA|IMG|HR|BR|SUMMARY)$/.test(t)){node.insertAdjacentElement("afterend",b.host);return;}
node.appendChild(b.host);}
function mount(node){var id=node.getAttribute("data-t3-item");if(!ID.test(id)||id===PAGE||bars[id])return;
var host=el("t3-reactions");host.style.cssText="display:none;width:100%;vertical-align:top;margin-block-start:8px";
var root=shadow(host),bar=el("div","bar idle"),chip=el("span","chip"),notes=el("div","notes"),buttons=[],mark=el("span");
mark.style.cssText="margin-inline-start:8px;font-size:12px;opacity:.75";
bar.setAttribute("role","group");bar.setAttribute("aria-label",T.group);chip.setAttribute("role","status");
E.forEach(function(e,i){var b=el("button",null,e);b.type="button";b.setAttribute("aria-label",T.emoji[i]);b.setAttribute("aria-pressed","false");
b.addEventListener("click",function(){var on=b.getAttribute("aria-pressed")==="true";b.setAttribute("aria-pressed",on?"false":"true");send(id,on?"clear":"emoji",e);});
bar.appendChild(b);buttons.push(b);});
var cb=el("button",null,"💬");cb.type="button";cb.setAttribute("aria-label",T.comment);bar.appendChild(cb);bar.appendChild(chip);
root.appendChild(bar);root.appendChild(notes);
var f=form(root,function(v){send(id,"comment",v);});cb.addEventListener("click",f.toggle);
bars[id]={host:host,bar:bar,chip:chip,notes:notes,buttons:buttons,mark:mark,summary:null};place(node,bars[id]);}
function notesFor(box,id,item){box.textContent="";if(!item)return;
if(item.reply){var r=el("div","reply",item.reply);r.title=T.assistant;box.appendChild(r);}
if(item.answer)box.appendChild(el("div",null,"✓ "+item.answer));
(item.comments||[]).forEach(function(c){var row=el("div"),x;row.appendChild(el("span",null,"“"+c.text+"”"));
if(!c.sent){x=el("button",null,"×");x.type="button";x.setAttribute("aria-label",T.remove);x.addEventListener("click",function(){send(id,"clear",c.id);});row.appendChild(x);}
box.appendChild(row);});}
function chipFor(chip,item){var id=item&&item.itemId,got=!!(id&&(local[id]||fly[id])),st=item&&item.status||"",busy=got||!!(item&&item.thinking),miss=!!(id&&lost[id]&&!busy),bad=!!(item&&item.failed&&!busy),kind=busy?"busy":bad||miss?"failed":st,note=item&&item.note||"";
var glyph=[busy?(got?"○ ":"● ")+T.busy:"",miss?"! "+T.unsent:"",bad?"! "+T.failed:"",G[st]||""].filter(Boolean).join(" · "),said=[busy?T.busy:"",miss?T.unsent:"",bad?T.failed:"",st?T.status[st]:""].filter(Boolean).join(". ");
chip.className="chip"+(kind?" "+kind:"");chip.textContent=glyph||note?glyph+(note?(glyph?" ":"")+note:""):"";
if(said)chip.setAttribute("aria-label",said+(note?": "+note:""));else chip.removeAttribute("aria-label");return glyph;}
function footer(){var host=el("t3-reactions"),root=shadow(host),wrap=el("div","foot"),panel=el("div","panel"),bar=el("div","bar"),pc=el("button",null,"💬"),go=el("button","primary"),time=el("span","timer"),chip=el("span","chip"),notes=el("div","notes");
host.style.display="none";pc.type="button";go.type="button";pc.setAttribute("aria-label",T.page);pc.title=T.page;chip.setAttribute("role","status");
bar.appendChild(pc);bar.appendChild(go);bar.appendChild(time);bar.appendChild(chip);panel.appendChild(bar);panel.appendChild(notes);
var f=form(panel,function(v){send(PAGE,"comment",v);});pc.addEventListener("click",f.toggle);
go.addEventListener("click",function(){go.disabled=true;setTimeout(function(){go.disabled=false;},5000);post(${JSON.stringify(FLUSH_METHOD)});});
wrap.appendChild(panel);root.appendChild(wrap);(D.body||H).appendChild(host);
return {host:host,panel:panel,go:go,time:time,chip:chip,notes:notes};}
function tick(){if(!foot)return;var left=deadline?Math.max(0,Math.ceil((deadline-Date.now())/1000)):0;
foot.time.textContent=left?"⏱ "+Math.floor(left/60)+":"+("0"+left%60).slice(-2):"";
if(!left&&timer){clearInterval(timer);timer=0;}
if(!left&&deadline){deadline=0;setTimeout(function(){post(${JSON.stringify(READY_METHOD)});},1500);}}
function lift0(b){if(b.host.parentNode)b.host.parentNode.removeChild(b.host);if(b.mark.parentNode)b.mark.parentNode.removeChild(b.mark);}
function keep(node,id){if(base[id])return;var c=node.cloneNode(true),xs=c.querySelectorAll("t3-reactions"),i;for(i=0;i<xs.length;i++)xs[i].parentNode.removeChild(xs[i]);base[id]=c;}
function patch(p){var node=target(p.itemId),b=bars[p.itemId],tpl,next;if(!node||!b)return;
lift0(b);keep(node,p.itemId);
if(p.op==="setAttr"){if(p.name&&p.name!=="data-t3-item")node.setAttribute(p.name,p.value||"");}
else if(p.op==="addClass"||p.op==="removeClass"){if(p.value)node.classList[p.op==="addClass"?"add":"remove"](p.value);}
else if(p.op==="replaceInner")node.innerHTML=p.html||"";
else if(p.op==="append")node.insertAdjacentHTML("beforeend",p.html||"");
else if(p.op==="replaceElement"){tpl=D.createElement("template");tpl.innerHTML=p.html||"";next=tpl.content.firstElementChild;if(next){next.setAttribute("data-t3-item",p.itemId);node.parentNode.replaceChild(next,node);}}}
function settle(){var id,node,b;for(id in bars){b=bars[id];node=target(id);if(!node){lift0(b);continue;}if(!b.host.isConnected)place(node,b);}}
function sync(patches){var ids=patches.map(function(p){return p.id;}).join("|"),from=0,id,node;if(ids===order)return;
if(order&&ids.indexOf(order+"|")===0)from=order.split("|").length;
else{for(id in base){node=target(id);if(node&&node.parentNode)node.parentNode.replaceChild(base[id],node);}base={};}
order=ids;patches.slice(from).forEach(function(p){try{patch(p);}catch(x){}});settle();}
function apply(state,hears){if(!state||!Array.isArray(state.items))return;listening=hears===true;
if(!active){active=true;Array.prototype.forEach.call(D.querySelectorAll("[data-t3-item]"),mount);foot=footer();if(D.body)D.body.style.paddingBlockEnd="72px";}
sync(state.patches||[]);
var by={},id,b,item,glyph,same=state.revision&&state.revision===rev,had=false;rev=state.revision||"";state.items.forEach(function(i){by[i.itemId]=i;});
var gone=Array.isArray(state.unsent)?state.unsent:[],key=gone.join("|");
// "Received" stays while the host still holds the interaction, whatever else made it post again.
var going=Array.isArray(state.inFlight)?state.inFlight:[],fk=going.join("|"),now=Date.now(),kept={};fly={};going.forEach(function(i){fly[i]=1;});
for(id in local){if(fly[id]||now-local[id]<1500)kept[id]=local[id];else had=true;}
local=kept;last=by;same=same&&!had&&key===lostKey&&fk===flyKey;lostKey=key;flyKey=fk;lost={};gone.forEach(function(i){lost[i]=1;});
gone.concat(going).forEach(function(i){if(!by[i])by[i]={itemId:i,emoji:[],comments:[]};});
deadline=(state.pending||0)&&typeof state.autoSendInMs==="number"?Date.now()+state.autoSendInMs:0;
if(deadline&&!timer)timer=setInterval(function(){if(!D.hidden)tick();},1000);
if(same){tick();return;}
// Inline-block: a line-through the concierge puts on the item must not strike out the bar too.
for(id in bars){b=bars[id];item=by[id];b.host.style.display="inline-block";
b.buttons.forEach(function(btn,i){btn.setAttribute("aria-pressed",item&&item.emoji.indexOf(E[i])>-1?"true":"false");});
glyph=chipFor(b.chip,item);notesFor(b.notes,id,item);
b.bar.className="bar"+(item&&(glyph||item.note||item.reply||item.emoji.length||item.comments.length||item.answer)?"":" idle");
b.mark.textContent=glyph;}
var n=state.pending||0,p=by[PAGE];foot.host.style.display="block";
foot.panel.className="panel"+(n||state.sendFailed?" wide":"");
foot.go.style.display=n||state.sendFailed?"":"none";foot.go.disabled=false;
foot.go.textContent=state.sendFailed?"↻ "+T.retry:T.sendAll+" ("+n+")";
chipFor(foot.chip,p);notesFor(foot.notes,PAGE,p);tick();}
function owner(c){var o=c.closest&&c.closest("[data-t3-item]");return o&&bars[o.getAttribute("data-t3-item")]?o:null;}
function ownerId(c){var o=owner(c);return o?o.getAttribute("data-t3-item"):PAGE;}
function ours(n){return !n||!n.closest||!!n.closest("t3-reactions");}
function labelOf(c){var l=c.labels&&c.labels[0];return squash((l?l.textContent:"")||c.getAttribute("aria-label")||c.value,200);}
function answerOf(node){var parts=[],cs=node.querySelectorAll("input,select,textarea"),i,c,t,o;
for(i=0;i<cs.length;i++){c=cs[i];if(owner(c)!==node)continue;t=(c.type||"").toLowerCase();
if(c.tagName==="SELECT"){for(o=0;o<c.selectedOptions.length;o++)if(c.selectedOptions[o].value!=="")parts.push(c.selectedOptions[o].text.trim());}
else if(t==="radio"||t==="checkbox"){if(c.checked)parts.push(labelOf(c));}
else if(/^(button|submit|reset|hidden|file|password|image)$/.test(t))continue;
else if(c.value.trim())parts.push(c.value.trim());}
return parts.join(" · ");}
var NATIVE="a[href],button,input,select,textarea,label,option,summary";
function gesture(e){var t=Date.now();if(!active||!e.isTrusted||t-gestureAt<400)return;gestureAt=t;post(${JSON.stringify(GESTURE_METHOD)});}
D.addEventListener("change",function(e){var c=e.target,o,t;if(!active||!e.isTrusted||ours(c))return;o=owner(c);if(o){send(o.getAttribute("data-t3-item"),"answer",answerOf(o),o);return;}
t=(c.type||"").toLowerCase();if(/^(hidden|file|password)$/.test(t))return;send(PAGE,"answer",squash(c.tagName==="SELECT"?(c.selectedOptions[0]||{}).text:(t==="checkbox"||t==="radio")?(c.checked?labelOf(c):""):c.value,MAX),c);},true);
D.addEventListener("click",function(e){var t=e.target,k=skip;if(!active||!e.isTrusted||ours(t))return;
if(k){skip=null;if(Date.now()<k.until&&(k.node===t||k.node.contains(t)||t.contains(k.node))){e.preventDefault();e.stopPropagation();return;}}
if(t===H||t===D.body||t.closest("a[href],input,select,textarea,label,option,summary")||String(getSelection&&getSelection()||""))return;
send(ownerId(t),"tap","",t);},true);
// how: "send" on release, "drop" when the press was interrupted, "key" for a key that came up.
function lift(how){var p=press;if(!p)return;press=null;clearTimeout(p.wait);clearTimeout(p.cap);
if(!p.held){if(how==="key")send(ownerId(p.node),"tap","",p.node);return;}
p.node.style.outline=p.outline;p.node.style.outlineOffset=p.offset;H.style.userSelect=H.style.webkitUserSelect="";
if(how==="drop")return;
if(how==="send")skip={node:p.node,until:Date.now()+400};send(ownerId(p.node),"hold","",p.node,Date.now()-p.at);}
function grip(node,x,y){if(press)lift("drop");var p={node:node,at:Date.now(),x:x,y:y,held:false,outline:node.style.outline,offset:node.style.outlineOffset};
p.wait=setTimeout(function(){p.held=true;node.style.outline="2px solid var(--ring,currentColor)";node.style.outlineOffset="2px";H.style.userSelect=H.style.webkitUserSelect="none";},${HOLD_AFTER_MS});p.cap=setTimeout(function(){if(press===p)lift("send");},${MAX_HOLD_MS});press=p;}
D.addEventListener("pointerdown",function(e){var t=e.target;gesture(e);if(!active||!listening||!e.isTrusted||e.button||ours(t)||t===H||t===D.body)return;grip(t,e.clientX,e.clientY);},true);
D.addEventListener("pointermove",function(e){if(press&&!press.held&&Math.abs(e.clientX-press.x)+Math.abs(e.clientY-press.y)>12)lift("drop");},true);
D.addEventListener("pointerup",function(){lift("send");},true);
// A scroll or a system gesture took the pointer: the reader did not finish a hold.
D.addEventListener("pointercancel",function(){lift("drop");},true);
window.addEventListener("blur",function(){lift("drop");});
D.addEventListener("visibilitychange",function(){if(D.hidden)lift("drop");});
D.addEventListener("contextmenu",function(e){if(press&&press.held)e.preventDefault();},true);
D.addEventListener("keydown",function(e){var t=e.target;gesture(e);if(!active||!listening||!e.isTrusted||e.repeat||press||(e.key!==" "&&e.key!=="Enter")||ours(t)||!t.matches||!t.matches("[data-t3-item]")||t.matches(NATIVE))return;e.preventDefault();grip(t,0,0);},true);
D.addEventListener("keyup",function(e){if(press&&(e.key===" "||e.key==="Enter"))lift("key");},true);
window.addEventListener("message",function(e){var d=e.data,b,n;if(e.source!==(F?window.parent:window)||!d||d.jsonrpc!=="2.0"||d.method!==${JSON.stringify(STATE_METHOD)}||!d.params)return;apply(d.params.state,d.params.listening);
if(listening){for(b in bars){n=target(b);if(n&&!n.hasAttribute("tabindex")){n.setAttribute("tabindex","0");tabbed.push(n);}}}
else{while((n=tabbed.pop()))n.removeAttribute("tabindex");lift("drop");}});
var tries=0;(function hello(){if(active||tries++>2)return;post(${JSON.stringify(READY_METHOD)});setTimeout(hello,1500);})();
})();</script>`;
