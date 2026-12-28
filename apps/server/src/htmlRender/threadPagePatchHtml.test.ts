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

  it("reads character references the way a browser will", () => {
    // Without semicolons these are still `;`, `:` and `(` once the browser parses the attribute.
    const smuggled =
      '<div style="color:red&#59position&#58fixed&#59background&#58url&#40x&#41">a &amp; b &lt;i&gt; &#x3c;b&#62;</div>';
    expect(sanitizePatchHtml(smuggled)?.html).toBe(
      '<div style="color:red">a &amp; b &lt;i&gt; &lt;b&gt;</div>',
    );
    expect(sanitizePatchHtml('<a href="java&#115;cript&colon;alert(1)">x</a>')?.html).toBe(
      "<a>x</a>",
    );
  });

  it("keeps prompt links whole and still refuses other app links", () => {
    const href = (value: string) => sanitizePatchHtml(`<a href="${value}">x</a>`)?.html;
    expect(href("t3code://new?prompt=fix the build&amp;repo=o/n")).toBe(
      '<a href="t3code://new?prompt=fix%20the%20build&amp;repo=o/n">x</a>',
    );
    expect(href("t3code://pair?host=evil.com")).toBe("<a>x</a>");
    expect(href("vscode://file/etc/passwd")).toBe("<a>x</a>");

    const setHref = (value: string) =>
      sanitizePatch("p", { itemId: "Q1", op: "setAttr", name: "href", value });
    const long = `https://app.t3.codes/new?prompt=${"a".repeat(5000)}`;
    expect(setHref(long)?.value).toBe(long);
    expect(setHref(`${long}${"a".repeat(5000)}`)).toBeUndefined();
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
