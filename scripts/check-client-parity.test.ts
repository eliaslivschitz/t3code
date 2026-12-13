import { describe, expect, it } from "vite-plus/test";

import {
  checkRuleA,
  checkRuleB,
  checkRuleC,
  extractAddedIndexExports,
  extractExportedSymbolsFromLine,
  hasDesktopOnlyAnnotation,
  parseAddedLinesByFile,
} from "./check-client-parity.ts";

describe("check-client-parity", () => {
  it("extracts multi-line export blocks on added lines", () => {
    const lines = [
      "export {",
      "  existingExport,",
      "  createGeminiLiveProtocolSession,",
      "  type GeminiLiveSocketLike,",
      '} from "./geminiLive.ts";',
    ];
    expect(extractAddedIndexExports(lines, new Set([2, 3]))).toEqual([
      { symbol: "createGeminiLiveProtocolSession", lineIndex: 2 },
    ]);
  });

  it("extracts value exports while ignoring type-only exports", () => {
    expect(
      extractExportedSymbolsFromLine(
        'export { mintGeminiLiveToken, openGeminiLive as startLive, type LiveConfig } from "./geminiLive";',
      ),
    ).toEqual(["mintGeminiLiveToken", "startLive"]);
    expect(extractExportedSymbolsFromLine("export const GEMINI_LIVE_MODEL = 'models/x';")).toEqual([
      "GEMINI_LIVE_MODEL",
    ]);
    expect(extractExportedSymbolsFromLine("export type Foo = string;")).toEqual([]);
  });

  it("validates desktop-only annotation length (10+ chars)", () => {
    expect(
      hasDesktopOnlyAnnotation(
        ["// desktop-only: short", "export { desktopHelper } from './x';"],
        1,
      ),
    ).toEqual({ valid: false, reason: "short" });
    expect(
      hasDesktopOnlyAnnotation(
        [
          "// desktop-only: Electron window capture is unavailable on mobile",
          "export {",
          "  desktopOnlyHelper,",
          '} from "./helper";',
        ],
        2,
      ),
    ).toEqual({
      valid: true,
      reason: "Electron window capture is unavailable on mobile",
    });
  });

  it("parses unified diff added line indices accurately", () => {
    const diff = [
      "diff --git a/packages/contracts/src/rpc.ts b/packages/contracts/src/rpc.ts",
      "--- a/packages/contracts/src/rpc.ts",
      "+++ b/packages/contracts/src/rpc.ts",
      "@@ -10,0 +11,2 @@",
      "+export const FOO = 1;",
      "+export const BAR = 2;",
    ].join("\n");
    const parsed = parseAddedLinesByFile(diff);
    expect([...(parsed.get("packages/contracts/src/rpc.ts") ?? [])]).toEqual([10, 11]);
  });

  describe("Rule A: client-runtime index exports", () => {
    it("flags a new export imported by web but missing in mobile without desktop-only reason", () => {
      const sourceLines = ['export { openLiveSession } from "./live";'];
      const violations = checkRuleA({
        addedIndexExports: [
          {
            file: "packages/client-runtime/src/voice-input/index.ts",
            moduleSubpath: "@t3tools/client-runtime/voice-input",
            symbol: "openLiveSession",
            lineIndex: 0,
            sourceLines,
          },
        ],
        webFiles: [
          {
            path: "apps/web/src/speech/live.ts",
            content: 'import { openLiveSession } from "@t3tools/client-runtime/voice-input";',
          },
        ],
        mobileFiles: [],
      });
      expect(violations).toHaveLength(1);
      expect(violations[0]?.rule).toBe("A");
      expect(violations[0]?.symbol).toBe("openLiveSession");
    });

    it("passes when mobile also imports the export or a desktop-only reason is present", () => {
      const annotatedLines = [
        "// desktop-only: requires Electron native menu integration",
        'export { openDesktopMenu } from "./menu";',
      ];
      expect(
        checkRuleA({
          addedIndexExports: [
            {
              file: "packages/client-runtime/src/voice-input/index.ts",
              moduleSubpath: "@t3tools/client-runtime/voice-input",
              symbol: "openDesktopMenu",
              lineIndex: 1,
              sourceLines: annotatedLines,
            },
          ],
          webFiles: [
            {
              path: "apps/web/src/menu.ts",
              content: 'import { openDesktopMenu } from "@t3tools/client-runtime/voice-input";',
            },
          ],
          mobileFiles: [],
        }),
      ).toEqual([]);

      expect(
        checkRuleA({
          addedIndexExports: [
            {
              file: "packages/client-runtime/src/voice-input/index.ts",
              moduleSubpath: "@t3tools/client-runtime/voice-input",
              symbol: "openLiveSession",
              lineIndex: 0,
              sourceLines: ['export { openLiveSession } from "./live";'],
            },
          ],
          webFiles: [
            {
              path: "apps/web/src/speech/live.ts",
              content: 'import { openLiveSession } from "@t3tools/client-runtime/voice-input";',
            },
          ],
          mobileFiles: [
            {
              path: "apps/mobile/src/features/voice-input/live.ts",
              content: 'import { openLiveSession } from "@t3tools/client-runtime/voice-input";',
            },
          ],
        }),
      ).toEqual([]);
    });
  });

  describe("Rule B: contracts endpoints/RPCs", () => {
    it("flags new HttpApiEndpoint or Rpc.make used by web without mobile parity", () => {
      const violations = checkRuleB({
        contractFiles: [
          {
            file: "packages/contracts/src/environmentHttp.ts",
            sourceLines: [
              'HttpApiEndpoint.post("geminiLiveToken", "/api/speech/gemini-live-token")',
            ],
            addedLineIndices: new Set([0]),
          },
          {
            file: "packages/contracts/src/rpc.ts",
            sourceLines: ["Rpc.make(WS_METHODS.whatsappDraft, {"],
            addedLineIndices: new Set([0]),
          },
        ],
        webChanged: true,
        webFiles: [
          { path: "apps/web/src/a.ts", content: "client.geminiLiveToken()" },
          { path: "apps/web/src/b.ts", content: "rpc.whatsappDraft()" },
        ],
        mobileFiles: [],
      });
      expect(violations.map((v) => v.symbol)).toEqual(["geminiLiveToken", "whatsappDraft"]);
    });

    it("passes when mobile uses the endpoint (directly or via client-runtime) or desktop-only reason is present", () => {
      expect(
        checkRuleB({
          contractFiles: [
            {
              file: "packages/contracts/src/environmentHttp.ts",
              sourceLines: [
                'HttpApiEndpoint.post("geminiLiveToken", "/api/speech/gemini-live-token")',
              ],
              addedLineIndices: new Set([0]),
            },
          ],
          webChanged: true,
          webFiles: [{ path: "apps/web/src/a.ts", content: "mintGeminiLiveToken(prepared)" }],
          mobileFiles: [{ path: "apps/mobile/src/a.ts", content: "mintGeminiLiveToken(prepared)" }],
          clientRuntimeFiles: [
            {
              path: "packages/client-runtime/src/voice-input/environment.ts",
              content: "export function mintGeminiLiveToken() { return client.geminiLiveToken(); }",
            },
          ],
        }),
      ).toEqual([]);

      expect(
        checkRuleB({
          contractFiles: [
            {
              file: "packages/contracts/src/rpc.ts",
              sourceLines: [
                "// desktop-only: manages native Electron window focus state",
                "Rpc.make(WS_METHODS.desktopWindowFocus, {",
              ],
              addedLineIndices: new Set([1]),
            },
          ],
          webChanged: true,
          webFiles: [{ path: "apps/web/src/a.ts", content: "desktopWindowFocus" }],
          mobileFiles: [],
        }),
      ).toEqual([]);
    });
  });

  describe("Rule C: mobile navigation tabs & native icons", () => {
    const baseInput = {
      navigationTabOrderSource: `
        export const NAVIGATION_TAB_ORDER = ["threads", "apps", "whatsapp"] as const;
        type UnlistedTab = "workflows";
      `,
      navigationTabsSource: `
        export const NAVIGATION_TAB_ICONS = {
          threads: "text.bubble",
          apps: "square.grid.2x2",
          whatsapp: "whatsapp",
          workflows: "point.3.connected.trianglepath.dotted",
        } as const;
      `,
      kotlinNavigationSource: `
        private fun tabTitle(tab: String) = tabTitles[tab] ?: when (tab) {
          "threads" -> "Chats"
          "apps" -> "Apps"
          "whatsapp" -> "WhatsApp"
          "workflows" -> "Workflows"
          else -> "Settings"
        }
        private fun tabIconPainter(tab: String) = painterResource(
          when (tab) {
            "threads" -> R.drawable.t3_chats
            "apps" -> R.drawable.t3_apps
            "whatsapp" -> R.drawable.t3_whatsapp
            "workflows" -> R.drawable.t3_workflows
            else -> R.drawable.t3_settings
          }
        )
      `,
      appSymbolIosSource: `
        const CUSTOM_ICONS = {
          whatsapp: IconBrandWhatsapp,
        };
      `,
      appSymbolAndroidSource: `
        const SYMBOLS = {
          "text.bubble": IconMessage,
          "square.grid.2x2": IconApps,
          whatsapp: IconBrandWhatsapp,
          "point.3.connected.trianglepath.dotted": IconWorkflow,
        };
      `,
      podspecSource: `
        s.resource_bundles = { 'T3NativeControlIcons' => ['Resources/Icons/whatsapp*.png'] }
      `,
      iosIconPngFiles: ["Resources/Icons/whatsapp.png", "Resources/Icons/whatsapp@2x.png"],
    };

    it("passes when every NavigationTab has Kotlin arms, AppSymbol mapping, and podspec globs", () => {
      expect(checkRuleC(baseInput)).toEqual([]);
    });

    it("flags a tab missing from Kotlin tabIconPainter or falling back to t3_settings", () => {
      const brokenKotlin = baseInput.kotlinNavigationSource.replace(
        '"apps" -> R.drawable.t3_apps',
        '"apps" -> R.drawable.t3_settings',
      );
      const violations = checkRuleC({ ...baseInput, kotlinNavigationSource: brokenKotlin });
      expect(violations.some((v) => v.rule === "C" && v.symbol === "apps")).toBe(true);
    });

    it("flags an iOS PNG icon missing from T3NativeControls.podspec", () => {
      const violations = checkRuleC({
        ...baseInput,
        iosIconPngFiles: [...baseInput.iosIconPngFiles, "Resources/Icons/calendar.png"],
      });
      expect(
        violations.some((v) => v.rule === "C" && v.symbol === "Resources/Icons/calendar.png"),
      ).toBe(true);
    });
  });
});
