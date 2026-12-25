type Child = Node | string | number | false | null | undefined | readonly Child[];
type Props = Record<string, unknown>;

function put(el: Element, child: Child) {
  if (child === false || child === null || child === undefined) return;
  if (Array.isArray(child)) for (const c of child as readonly Child[]) put(el, c);
  else el.append(child instanceof Node ? child : String(child));
}
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false || v === null) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "value") (el as HTMLInputElement).value = String(v);
    else if (k === "class") el.className = String(v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  put(el, children);
  return el;
}
export const fill = (el: Element, ...children: Child[]) => {
  el.replaceChildren();
  put(el, children);
};
export const $ = (id: string) => document.getElementById(id)!;

const PATHS: Record<string, string> = {
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M6 11a6 6 0 0 0 12 0M12 17v4"/>',
  file: '<path d="M7 3h7l4 4v14H7zM14 3v4h4"/>',
  funnel: '<path d="M4 5h16l-6 7.500V18l-4 2v-7.500z"/>',
  wave: '<path d="M3 12h2.5L8 6l3.5 12L15 7l2 5h4"/>',
  volume: '<path d="M4 10v4h3l5 4V6L7 10zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>',
  person: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-4 3.500-6 7-6s6.200 2 7 6"/>',
  people:
    '<circle cx="9" cy="8.500" r="3"/><path d="M3 19c.6-3.300 2.800-5 6-5s5.400 1.700 6 5M15.500 5.800a3 3 0 0 1 0 5.400M17.500 14.300c2 .6 3.100 2.200 3.500 4.700"/>',
  ear: '<path d="M8 10a4.500 4.500 0 1 1 9 1c0 3-3 3.800-3 6.500A2.500 2.500 0 0 1 9.300 19M11 11a1.600 1.600 0 0 1 3 .5"/>',
  fingerprint:
    '<path d="M6 17c1-2 1-3.500 1-5a5 5 0 0 1 10 0c0 3-.3 5-1 7M10 20c1.300-2.500 1.800-5 1.800-8M4.500 13a7.500 7.500 0 0 1 11-7.500"/>',
  text: '<path d="M19 6H5M19 11H9M19 16H5M19 21h-6" transform="translate(0 -1.500)"/>',
  quote: '<path d="M4 5h16v11H10l-4 4v-4H4z"/>',
  chat: '<path d="M4 5h11v8H9l-3 3v-3H4zM17.500 9H20v8h-2v3l-3-3h-4"/>',
  gate: '<path d="M4 12h5M15 12h5M9 7v10M15 7v10"/>',
  merge: '<path d="M6 4v3c0 4 6 3 6 8v5M18 4v3c0 4-6 3-6 8"/>',
  lock: '<rect x="6" y="11" width="12" height="9" rx="2"/><path d="M8.500 11V8a3.500 3.500 0 0 1 7 0v3"/>',
  headphones:
    '<path d="M5 15v-2a7 7 0 0 1 14 0v2M5 14h3v6H6.500A1.500 1.500 0 0 1 5 18.500zM19 14h-3v6h1.500a1.500 1.500 0 0 0 1.500-1.500z"/>',
  bell: '<path d="M6 16c1.200-1.200 1.500-3 1.500-6a4.500 4.500 0 0 1 9 0c0 3 .3 4.800 1.500 6zM10.500 19h3"/>',
  shield: '<path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6zM9 12l2 2 4-4"/>',
  globe:
    '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c3 2.500 3 13.500 0 16M12 4c-3 2.500-3 13.500 0 16"/>',
  sounds: '<path d="M5 10v4M9 7v10M13 4v16M17 8v8M21 11v2"/>',
  turn: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4.500l3 1.500"/>',
  noise: '<path d="M3 13l2-3 2 5 2-8 2 9 2-7 2 6 2-8 2 7 2-3"/>',
  tune: '<path d="M5 7h8M17 7h2M5 12h2M11 12h8M5 17h8M17 17h2"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="15" cy="17" r="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  undo: '<path d="M9 14L4.500 9.500 9 5M5 9.500h9a5 5 0 0 1 0 10h-3"/>',
  redo: '<path d="M15 14l4.500-4.500L15 5M19 9.500h-9a5 5 0 0 0 0 10h3"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  tidy: '<rect x="8.500" y="3.500" width="7" height="5" rx="1"/><rect x="3.500" y="15.500" width="7" height="5" rx="1"/><rect x="13.500" y="15.500" width="7" height="5" rx="1"/><path d="M12 8.500v3.500M7 15.500V12h10v3.500"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  play: '<path d="M8 5.500v13l10.500-6.500z" fill="currentColor"/>',
  pause: '<path d="M8.500 6v12M15.500 6v12" stroke-width="3"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.500" fill="currentColor"/>',
  record: '<circle cx="12" cy="12" r="5.500" fill="currentColor"/>',
  trash: '<path d="M5 7h14M9.500 7V4.500h5V7M7.500 7l.8 12.500h7.400L16.500 7"/>',
  copy: '<rect x="8" y="8" width="11" height="12" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>',
  branch: '<path d="M7 4v16M7 9c0 4 10 2 10 7v4"/><circle cx="7" cy="4" r="1"/>',
  download: '<path d="M12 4v11M7.500 11l4.500 4.500 4.500-4.500M5 20h14"/>',
  upload: '<path d="M12 16V5M7.500 9L12 4.500 16.500 9M5 20h14"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M15.500 15.500L20 20"/>',
  boards:
    '<rect x="4" y="4" width="7" height="7" rx="1.500"/><rect x="13" y="4" width="7" height="7" rx="1.500"/><rect x="4" y="13" width="7" height="7" rx="1.500"/><rect x="13" y="13" width="7" height="7" rx="1.500"/>',
  flask:
    '<path d="M9 3h6M10 3v6L5.500 18a2 2 0 0 0 1.800 3h9.400a2 2 0 0 0 1.800-3L14 9V3M8 15h8"/>',
  check: '<path d="M5 12.500l4.500 4.500L19 7.500"/>',
  edit: '<path d="M5 19l1-4L16 5l3 3L9 18zM14 7l3 3"/>',
  ask: '<circle cx="12" cy="12" r="8.500"/><path d="M9.500 9.800a2.500 2.500 0 1 1 3.700 2.200c-.8.5-1.200 1-1.200 1.800M12 16.500h.01"/>',
  cut: '<path d="M9 9l10 10M9 15L19 5"/><circle cx="6.500" cy="7" r="2.500"/><circle cx="6.500" cy="17" r="2.500"/>',
  up: '<path d="M6 15l6-6 6 6"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  // The page reads right to left, so back points to the right.
  back: '<path d="M9 6l6 6-6 6"/>',
  next: '<path d="M15 6l-6 6 6 6"/>',
  computer: '<rect x="4" y="5" width="16" height="11" rx="1.500"/><path d="M9 20h6M12 16v4"/>',
  phone: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>',
  camera: '<path d="M4 8h3.500L9 5.500h6L16.500 8H20v11H4z"/><circle cx="12" cy="13" r="3.500"/>',
  image:
    '<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9" cy="10" r="1.500"/><path d="M5 17l4.500-4 3 2.500L16 12l4 4"/>',
  wand: '<path d="M5 19L15 9M13 7l4 4M17 3v3M15.500 4.500h3M20 10v2M19 11h2M8 4v2M7 5h2"/>',
  hook: '<circle cx="14" cy="5" r="1.800"/><path d="M14 7v7a4 4 0 1 1-8 0v-2l2.500 2"/>',
  memory:
    '<path d="M12 5.500A3 3 0 0 0 6.500 7 3 3 0 0 0 5 12a3 3 0 0 0 2 5 3 3 0 0 0 5 1.500zM12 5.500A3 3 0 0 1 17.500 7a3 3 0 0 1 1.500 5 3 3 0 0 1-2 5 3 3 0 0 1-5 1.500z"/>',
  robot:
    '<rect x="5" y="8" width="14" height="10" rx="2.500"/><path d="M12 8V4.500M9.500 13h.01M14.500 13h.01M3 12v3M21 12v3"/>',
  send: '<path d="M20 4L4 11l6 2.500L12.500 20zM20 4L10 13.500"/>',
  page: '<path d="M6 3h12v18H6zM9 8h6M9 12h6M9 16h4"/>',
  bolt: '<path d="M13 3L6 13h5l-1 8 7-10h-5z"/>',
  code: '<path d="M9 8l-4 4 4 4M15 8l4 4-4 4"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 .5l2.5-2.500a4 4 0 0 0-5.700-5.700L11.500 7.500M14 10a4 4 0 0 0-6-.5L5.5 12a4 4 0 0 0 5.700 5.700l1.300-1.200"/>',
  cloud: '<path d="M7 18a4 4 0 0 1-.5-8 5.500 5.500 0 0 1 10.700 1.500A3.300 3.300 0 0 1 17 18z"/>',
  calendar:
    '<rect x="4" y="5.500" width="16" height="14" rx="2"/><path d="M4 10h16M8.500 3.500v4M15.500 3.500v4"/>',
  folder: '<path d="M4 6h5.500l2 2.500H20V18H4z"/>',
  keyboard:
    '<rect x="3" y="7" width="18" height="10" rx="2"/><path d="M7 10.500h.01M10.500 10.500h.01M14 10.500h.01M17.500 10.500h.01M8.500 14h7"/>',
  retry: '<path d="M19 12a7 7 0 1 1-2.200-5.100M19 4v4h-4"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3.5"/>',
  zoomin: '<circle cx="11" cy="11" r="6"/><path d="M15.500 15.500L20 20M11 8.500v5M8.500 11h5"/>',
  zoomout: '<circle cx="11" cy="11" r="6"/><path d="M15.500 15.500L20 20M8.500 11h5"/>',
};
export function icon(name: string) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("class", "i");
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = PATHS[name] ?? PATHS.wave!;
  return s;
}
export const button = (
  label: string,
  iconName: string | undefined,
  onclick: (e: Event) => void,
  props: Props = {},
) =>
  h(
    "button",
    { type: "button", onclick, ...props },
    iconName ? icon(iconName) : undefined,
    label ? h("span", {}, label) : undefined,
  );
export const iconButton = (
  label: string,
  name: string,
  onclick: (e: Event) => void,
  props: Props = {},
) =>
  h(
    "button",
    { type: "button", class: "ib", "aria-label": label, title: label, onclick, ...props },
    icon(name),
  );

export const clock = (s: number, tenths = false) => {
  const t = Math.max(0, tenths ? Math.floor(s * 10) / 10 : Math.floor(s)),
    hours = Math.floor(t / 3600),
    min = Math.floor(t / 60) % 60,
    sec = t % 60,
    two = (v: number) => String(v).padStart(2, "0");
  return `${hours ? `${hours}:${two(min)}` : min}:${tenths ? sec.toFixed(1).padStart(4, "0") : two(sec)}`;
};
const PLAIN = new Intl.NumberFormat("he", { maximumFractionDigits: 1 });
export const count = (n: number) => PLAIN.format(n);
export const megabytes = (bytes: number) =>
  `${count(Math.max(0.1, Math.round(bytes / 1e5) / 10))} מגה`;

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(text: string, action?: { label: string; run: () => void }) {
  const el = $("toast");
  fill(
    el,
    h("span", {}, text),
    action &&
      button(action.label, undefined, () => {
        el.hidden = true;
        action.run();
      }),
  );
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(
    () => (el.hidden = true),
    action ? 7000 : Math.max(3200, text.length * 75),
  );
}
/** Says why something did not work. */
export const complain = (e: unknown) => toast(e instanceof Error ? e.message : "זה לא הצליח");
