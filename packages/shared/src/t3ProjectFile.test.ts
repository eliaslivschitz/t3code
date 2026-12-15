import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { buildT3ProjectFileJsonSchema, T3ProjectFileFromJson } from "./t3ProjectFile.ts";

const decodeJson = Schema.decodeUnknownSync(T3ProjectFileFromJson);

describe("T3ProjectFileFromJson", () => {
  it("decodes lenient JSONC with comments and trailing commas", () => {
    const decoded = decodeJson(`{
      // team scripts
      "iconPath": "assets/logo.svg",
      "scripts": [
        { "name": "Dev", "command": "pnpm dev", "stopOnSettle": true, },
      ],
    }`);

    expect(decoded.iconPath).toBe("assets/logo.svg");
    expect(decoded.scripts?.[0]).toEqual({ name: "Dev", command: "pnpm dev", stopOnSettle: true });
  });

  it("accepts only http and https project links", () => {
    const links = (url: string) => JSON.stringify({ links: [{ name: " Grafana ", url }] });

    expect(decodeJson(links("https://grafana.example/d/ops")).links).toEqual([
      { name: "Grafana", url: "https://grafana.example/d/ops" },
    ]);
    for (const url of [
      "javascript:alert(1)",
      "https://",
      "file:///etc/passwd",
      "https://grafana:notaport",
    ]) {
      expect(() => decodeJson(links(url))).toThrow();
    }
    expect(buildT3ProjectFileJsonSchema()).toHaveProperty("properties.links.items");
  });
});
