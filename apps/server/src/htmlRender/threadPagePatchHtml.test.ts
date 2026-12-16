import { describe, expect, it } from "@effect/vitest";

import { sanitizePatch, sanitizePatchHtml } from "./threadPagePatchHtml.ts";

describe("thread page patch sanitizer", () => {
  it("keeps markup and drops everything that runs, loads or leaves the element", () => {
    const html = sanitizePatchHtml(
      [
        '<p onclick="steal()" class="ok" style="color:var(--success);position:fixed;background:url(x)">done</p>',
        "<script>alert(1)</script><iframe src=//evil></iframe>",
        '<a href="java\tscript:alert(1)">x</a><a href="https://example.com">y</a>',
        '<img src=x onerror=alert(1)><b data-t3-item="Q9">bold',
        "</div></section>",
      ].join(""),
    )?.html;
    expect(html).toBe(
      '<p class="ok" style="color:var(--success)">done</p><a>x</a><a href="https://example.com">y</a><b>bold</b>',
    );
  });

  it("accepts only patches it can apply safely", () => {
    const patch = (op: Parameters<typeof sanitizePatch>[1]["op"], rest: object) =>
      sanitizePatch("p", { itemId: "Q1", op, ...rest });
    expect(patch("replaceElement", { html: "<li>one</li><li>two</li>" })).toBeUndefined();
    expect(patch("replaceElement", { html: "<li>one</li>" })?.html).toBe("<li>one</li>");
    expect(patch("setAttr", { name: "onclick", value: "x()" })).toBeUndefined();
    expect(patch("setAttr", { name: "data-t3-item", value: "Q2" })).toBeUndefined();
    expect(patch("setAttr", { name: "hidden", value: "" })).toMatchObject({ name: "hidden" });
    expect(patch("addClass", { value: "x y" })).toBeUndefined();
  });
});
