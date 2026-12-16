import * as Schema from "effect/Schema";

const id = Schema.NonEmptyString;
const text = Schema.String;
const tone = Schema.optional(Schema.Literals(["success", "warning", "neutral"]));
const node = Schema.Union([
  Schema.Struct({ id, component: Schema.Literals(["Column", "Row"]), children: Schema.Array(id) }),
  Schema.Struct({ id, component: Schema.Literal("Card"), child: id }),
  Schema.Struct({
    id,
    component: Schema.Literal("Text"),
    text,
    variant: Schema.optional(Schema.Literals(["h2", "h3", "body", "caption"])),
  }),
  Schema.Struct({ id, component: Schema.Literal("Badge"), text, tone }),
  Schema.Struct({
    id,
    component: Schema.Literal("T3Steps"),
    items: Schema.Array(Schema.Struct({ label: text, text, tone })),
  }),
  Schema.Struct({ id, component: Schema.Literal("T3Evidence"), label: text, text }),
]);

const decode = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal("v0.9.1"),
      updateComponents: Schema.Struct({
        surfaceId: id,
        components: Schema.Array(node).check(Schema.isMaxLength(128)),
      }),
    }),
  ),
  { onExcessProperty: "error" },
);

function escapeText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function badge(label: string, tone = "neutral") {
  return `<span data-slot="badge" class="t3-tag" data-tone="${tone}">${escapeText(label)}</span>`;
}

export function renderThreadSurface(json: string) {
  const { components } = decode(json).updateComponents;
  const remaining = new Map(components.map((item) => [item.id, item]));
  if (remaining.size !== components.length) throw new Error("Duplicate component id.");
  function render(key: string): string {
    const item = remaining.get(key);
    if (!item) throw new Error("Missing or repeated component reference.");
    remaining.delete(key);
    switch (item.component) {
      case "Column":
      case "Row":
        return `<div class="t3-${item.component.toLowerCase()}">${item.children.map(render).join("")}</div>`;
      case "Card":
        return `<article data-slot="card"><div data-slot="card-content">${render(item.child)}</div></article>`;
      case "Text": {
        const tag =
          item.variant === "caption"
            ? "small"
            : item.variant === "h2" || item.variant === "h3"
              ? item.variant
              : "p";
        return `<${tag}>${escapeText(item.text)}</${tag}>`;
      }
      case "Badge":
        return badge(item.text, item.tone);
      case "T3Steps":
        return `<ol class="t3-steps">${item.items.map((step) => `<li>${badge(step.label, step.tone)} ${escapeText(step.text)}</li>`).join("")}</ol>`;
      case "T3Evidence":
        return `<details><summary>${escapeText(item.label)}</summary><p>${escapeText(item.text)}</p></details>`;
    }
  }
  const html = render("root");
  if (remaining.size) throw new Error("Unreachable components.");
  return html;
}
