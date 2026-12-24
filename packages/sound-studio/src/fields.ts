import { choicesOf, type Field, type Options, type Params, type Value } from "./board.ts";
import { h } from "./dom.ts";

export function select(
  id: string,
  options: Options,
  value: string,
  set: (v: string) => void,
): HTMLSelectElement {
  const el = h(
    "select",
    { id, onchange: () => set(el.value) },
    options.map(([v, label]) => h("option", { value: v, selected: v === value }, label)),
  );
  return el;
}

export interface FieldEdit {
  readonly value: Value;
  readonly params: Params;
  /** Keeps a new value. `redraw` says that other fields may depend on this one. */
  set(value: Value, redraw?: boolean): void;
}
const toggle = (label: Parameters<typeof h>[2], on: boolean, set: (on: boolean) => void) => {
  const b = h(
    "button",
    {
      type: "button",
      class: "toggle",
      role: "switch",
      "aria-checked": String(on),
      onclick: () => {
        const next = b.getAttribute("aria-checked") !== "true";
        b.setAttribute("aria-checked", String(next));
        set(next);
      },
    },
    label,
  );
  return b;
};
const SPECIAL = ["Control", "Shift", "Alt", "Meta", "AltGraph"];
/** The keys that were pressed together, the way the settings write a shortcut. Plain typing is none. */
function pressed(e: KeyboardEvent) {
  const mac = /mac|iphone|ipad/i.test(navigator.userAgent),
    special = [
      (mac ? e.metaKey : e.ctrlKey) && "mod",
      mac && e.ctrlKey && "ctrl",
      !mac && e.metaKey && "meta",
      e.altKey && "alt",
      e.shiftKey && "shift",
    ].filter((key) => key !== false),
    // The place of a key is the same in every language of the keyboard.
    key = /^(?:Key|Digit)(.)$/.exec(e.code)?.[1] ?? (e.key === " " ? "space" : e.key);
  return special.some((k) => k !== "shift") && !SPECIAL.includes(e.key)
    ? [...special, key.toLowerCase()].join("+")
    : undefined;
}
/** A field that may stay empty: a switch for that, and under it the control of its own value. */
export function fieldOr(f: Field, edit: FieldEdit, control: () => HTMLElement): HTMLElement {
  if (f.unset === undefined) return control();
  const own = edit.value !== null && edit.value !== undefined;
  return h(
    "div",
    { class: "own" },
    toggle(h("span", {}, h("span", {}, f.label), h("small", {}, f.unset)), !own, (general) =>
      edit.set(general ? null : f.value, true),
    ),
    own ? control() : undefined,
  );
}
/** The control of one setting. A voice, a model and a chat are drawn by the feature that knows them. */
export function fieldView(f: Field, { value, params, set }: FieldEdit): HTMLElement {
  const id = `f-${f.id}`,
    note = f.hint ? h("small", {}, f.hint) : undefined,
    boxed = (...body: Parameters<typeof h>[2][]) =>
      h("div", { class: "field" }, h("label", { for: id }, f.label), ...body, note);
  switch (f.type) {
    case "toggle":
      return toggle(
        note ? h("span", {}, h("span", {}, f.label), note) : h("span", {}, f.label),
        value === true,
        (on) => set(on, true),
      );
    case "range": {
      const shown = h("span", { class: "num dim" }),
        show = (v: string) => (shown.textContent = `${v}${f.unit ? ` ${f.unit}` : ""}`),
        input = h("input", {
          type: "range",
          id,
          min: f.min,
          max: f.max,
          step: f.step,
          oninput: () => show(input.value),
          onchange: () => set(Number(input.value)),
        });
      input.value = String(value);
      show(String(value));
      return h(
        "div",
        { class: "field" },
        h("label", { for: id }, h("span", {}, f.label), shown),
        input,
        note,
      );
    }
    case "number": {
      let last = String(value ?? f.value);
      const input = h("input", {
        type: "number",
        id,
        inputmode: "numeric",
        min: f.min,
        max: f.max,
        value: last,
        onchange: () => {
          const typed = Math.round(Number(input.value)),
            // An emptied field is not a zero.
            kept = input.value.trim() !== "" && Number.isFinite(typed);
          if (kept) last = String(Math.min(f.max, Math.max(f.min, typed)));
          input.value = last;
          if (kept) set(Number(last));
        },
      });
      return boxed(
        h("div", { class: "row" }, input, f.unit ? h("span", { class: "dim" }, f.unit) : undefined),
      );
    }
    case "select": {
      const options = choicesOf(f.options, params),
        now = String(value ?? ""),
        // What is saved but no longer offered stays visible, so opening a node never changes it.
        known = options.some(([v]) => v === now),
        all: Options = known ? options : [[now, now ? `לא נמצא: ${now}` : "לא נבחר"], ...options];
      return boxed(select(id, all, now, (v) => set(v, true)));
    }
    case "many": {
      const chosen = new Set(Array.isArray(value) ? (value as string[]) : f.value),
        options = choicesOf(f.options, params),
        lost = [...chosen].filter((v) => !options.some(([o]) => o === v)),
        all: Options = [...options, ...lost.map((v) => [v, `לא נמצא: ${v}`] as const)];
      return h(
        "div",
        { class: "field", role: "group", "aria-label": f.label },
        h("span", { class: "label" }, f.label),
        h(
          "div",
          { class: "picks" },
          all.map(([v, label]) => {
            const b = h(
              "button",
              {
                type: "button",
                class: "chip",
                "aria-pressed": String(chosen.has(v)),
                onclick: () => {
                  if (!chosen.delete(v)) chosen.add(v);
                  b.setAttribute("aria-pressed", String(chosen.has(v)));
                  // The order of the list, not of the taps.
                  set(
                    all.map(([o]) => o).filter((o) => chosen.has(o)),
                    true,
                  );
                },
              },
              label,
            );
            return b;
          }),
        ),
        note,
      );
    }
    case "area": {
      const input = h("textarea", {
        id,
        ...(f.code
          ? { rows: 12, dir: "ltr", class: "code", spellcheck: "false", autocapitalize: "off" }
          : { rows: 5, dir: "auto" }),
        placeholder: f.placeholder,
        value: String(value ?? ""),
        onchange: () => set(input.value),
      });
      return boxed(input);
    }
    default: {
      const input = h("input", {
        type: ("input" in f && f.input) || "text",
        id,
        dir: "auto",
        placeholder: "placeholder" in f ? f.placeholder : "",
        value: String(value ?? ""),
        onchange: () => set(input.value),
        onkeydown:
          "keys" in f && f.keys
            ? (e: KeyboardEvent) => {
                const keys = pressed(e);
                if (!keys) return;
                e.preventDefault();
                input.value = keys;
                set(keys);
              }
            : undefined,
      });
      return boxed(input);
    }
  }
}
