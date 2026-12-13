import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { expect, it } from "vite-plus/test";

const require = NodeModule.createRequire(import.meta.url);
const mobileDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const { withLiteEntry } = require("./metro.lite-entry.cjs") as {
  withLiteEntry: (config: {
    resolver?: { resolveRequest?: (context: object, name: string, platform: string) => unknown };
  }) => {
    resolver: {
      resolveRequest: (
        context: { originModulePath?: string; resolveRequest: () => unknown },
        name: string,
        platform: string,
      ) => { type?: string; filePath?: string };
    };
  };
};

it("leaves the full app entry alone outside the lite variant", () => {
  const previous = process.env.APP_VARIANT;
  delete process.env.APP_VARIANT;
  const config = { resolver: {} };
  expect(withLiteEntry(config)).toBe(config);
  if (previous === undefined) delete process.env.APP_VARIANT;
  else process.env.APP_VARIANT = previous;
});

it("resolves the mobile entry to the thread app for the lite variant", () => {
  const previous = process.env.APP_VARIANT;
  process.env.APP_VARIANT = "lite";
  const fallback = () => ({ type: "fallback" });
  const resolved = withLiteEntry({
    resolver: { resolveRequest: fallback },
  }).resolver.resolveRequest(
    { originModulePath: NodePath.join(mobileDir, "index.ts"), resolveRequest: fallback },
    "./src/App",
    "android",
  );
  expect(resolved.filePath?.endsWith(`${NodePath.sep}LiteApp.tsx`)).toBe(true);
  const otherIndex = withLiteEntry({
    resolver: { resolveRequest: fallback },
  }).resolver.resolveRequest(
    { originModulePath: NodePath.join(mobileDir, "src", "index.ts"), resolveRequest: fallback },
    "./src/App",
    "android",
  );
  expect(otherIndex).toEqual({ type: "fallback" });
  const passed = withLiteEntry({ resolver: { resolveRequest: fallback } }).resolver.resolveRequest(
    { originModulePath: NodePath.join(mobileDir, "index.ts"), resolveRequest: fallback },
    "react-native",
    "android",
  );
  expect(passed).toEqual({ type: "fallback" });
  if (previous === undefined) delete process.env.APP_VARIANT;
  else process.env.APP_VARIANT = previous;
});
