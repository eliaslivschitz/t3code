import { describe, expect, it } from "vite-plus/test";
import { markdownWithTextDirection } from "./markdownDocument";
const RLM = "‏";

describe("markdownWithTextDirection", () => {
  it("marks Arabic list items that open with an English name", () => {
    const markdown = [
      "## للنمو والتقوية",
      "",
      "- **Plantur**، Haarserum 100 مل، 14,95 €. سيروم مخصص للشعر الطويل بالكافيين، أغلى واحد في القائمة.",
      "- **Bali Curls**، زيت إكليل الجبل للفروة والشعر، موجه للشعر اللي بيخف.",
    ].join("\n");

    expect(markdownWithTextDirection(markdown)).toBe(
      [
        "## للنمو والتقوية",
        "",
        `- **${RLM}Plantur**، Haarserum 100 مل، 14,95 €. سيروم مخصص للشعر الطويل بالكافيين، أغلى واحد في القائمة.`,
        `- **${RLM}Bali Curls**، زيت إكليل الجبل للفروة والشعر، موجه للشعر اللي بيخف.`,
      ].join("\n"),
    );
  });

  it("skips code and keeps task list checkboxes intact", () => {
    const markdown = "```\nconst a = 'مرحبا';\n```\n\n- [ ] npm تشغيل الأوامر من المجلد الرئيسي";
    expect(markdownWithTextDirection(markdown)).toBe(
      `\`\`\`\nconst a = 'مرحبا';\n\`\`\`\n\n- [ ] ${RLM}npm تشغيل الأوامر من المجلد الرئيسي`,
    );
  });

  it("keeps inline math out of the count only when math renders", () => {
    const list = "- المتغيرات: $a$، $b$، $c$\n- القيم: $x$، $y$، $z$";
    expect(markdownWithTextDirection("المتغيرات $a$، $b$، $c$", true)).toBe(
      "المتغيرات $a$، $b$، $c$",
    );
    expect(markdownWithTextDirection(list, true)).toBe(list);
    const quote = "> الصيغة:\n>\n> $$\\text{total cost} = \\text{base price}$$";
    expect(markdownWithTextDirection(quote, true)).toBe(quote.replace("ال", "\u200eال"));
    expect(markdownWithTextDirection("المتغيرات $a$، $b$، $c$")).toBe("‎المتغيرات $a$، $b$، $c$");
  });

  it("reverses and right-aligns RTL tables without changing LTR tables", () => {
    const hebrew = [
      "| שם | כמות | הערה |",
      "| --- | :---: | :--- |",
      "| דני | 2 | `api` |",
      "| שרה |",
    ].join("\n");
    expect(markdownWithTextDirection(hebrew)).toBe(
      [
        "| הערה | כמות | שם |",
        "| :--- | :---: | ---: |",
        `| ${RLM}\`api\` | 2 | דני |`,
        "|  |  | שרה |",
      ].join("\n"),
    );
    expect(markdownWithTextDirection(hebrew, false, false)).toBe(
      [
        "| שם | כמות | הערה |",
        "| ---: | :---: | :--- |",
        `| דני | 2 | ${RLM}\`api\` |`,
        "| שרה |  |  |",
      ].join("\n"),
    );

    const mixed = "| קובץ | תיאור |\n| --- | --- |\n| app.ts | שרת ראשי |";
    expect(markdownWithTextDirection(mixed)).toBe(
      `| תיאור | קובץ |\n| ---: | ---: |\n| שרת ראשי | ${RLM}app.ts |`,
    );

    const english = "| Name | Count |\n| --- | --- |\n| Alice | 2 |";
    expect(markdownWithTextDirection(english)).toBe(english);

    const englishInHebrewQuote =
      "> סיכום קצר בעברית לפני הטבלה:\n>\n> | Name | Count |\n> | --- | --- |\n> | Alice | 2 |";
    expect(markdownWithTextDirection(englishInHebrewQuote)).toBe(englishInHebrewQuote);
  });
});
