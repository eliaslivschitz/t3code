import { describe, expect, it } from "vite-plus/test";
import { prependAppContext } from "./appContextPrompt.ts";

describe("prependAppContext", () => {
  it("returns original text when appContext is empty", () => {
    expect(prependAppContext("שלום", [])).toBe("שלום");
    expect(prependAppContext("שלום", undefined)).toBe("שלום");
  });

  it("prepends formatted external blocks for normal prompts", () => {
    const out = prependAppContext("תכתוב סיכום", [
      { key: "t3_memory", text: "- [preference] עברית קצרה", updatedAt: "2026-12-04T10:00:00Z" },
    ]);
    expect(out).toBe(
      '<external_t3_memory updated_at="2026-12-04T10:00:00Z">\n- [preference] עברית קצרה\n</external_t3_memory>\n\nתכתוב סיכום',
    );
  });

  it("leaves slash commands and $skill invocations untouched", () => {
    const ctx = [{ key: "t3_memory", text: "memory", updatedAt: "2026-12-04T10:00:00Z" }];
    expect(prependAppContext("/compact", ctx)).toBe("/compact");
    expect(prependAppContext("  /plan build", ctx)).toBe("  /plan build");
    expect(prependAppContext("$ponytail fix bug", ctx)).toBe("$ponytail fix bug");
  });
});
