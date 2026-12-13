/* oxlint-disable t3code/no-mock-soup-in-tests -- the widget imports React Native and Expo UI, which only load on a device */
import { isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

// The widget returns an element tree without rendering it, so the components can be empty.
vi.mock("@expo/ui/jetpack-compose", () => {
  const component = () => null;
  return {
    Box: component,
    Button: component,
    Column: component,
    Image: component,
    Row: component,
    Spacer: component,
    Text: component,
    getMaterialColors: () => ({
      surface: "#000",
      onSurface: "#fff",
      onSurfaceVariant: "#999",
      surfaceVariant: "#333",
      error: "#f00",
    }),
  };
});
vi.mock("@expo/ui/jetpack-compose/modifiers", () => {
  const modifier = () => ({});
  return {
    background: modifier,
    cornerRadius: modifier,
    fillMaxSize: modifier,
    fillMaxWidth: modifier,
    height: modifier,
    padding: modifier,
    paddingAll: modifier,
    size: modifier,
    width: modifier,
  };
});
vi.mock("expo-widgets", () => ({ createWidget: (_name: string, widget: unknown) => widget }));

import { SubscriptionUsage } from "./SubscriptionUsage.android";

const now = Date.parse("2026-09-05T12:00:00.000Z");
const environment = { colorScheme: "dark", width: 320, height: 200 } as never;
const providers = [
  {
    name: "Codex",
    detail: "",
    windows: [{ kind: "session", label: "5 hours", remaining: 60, reset: "Reset soon" }],
    expiresAt: now + 60_000,
    totalWindows: 1,
  },
];

// The widget returns an element tree; its text is whatever strings sit in the children.
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  return isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : "";
}

describe("Android SubscriptionUsage widget", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("words a snapshot stored by an older build, which has no `left` text", () => {
    const stored = {
      providers,
      checkedAt: now,
      text: { refresh: "Open T3 to refresh", used: "used", asOf: "As of {time}", moreInApp: {} },
    } as never;

    const text = textOf(SubscriptionUsage(stored, environment));

    expect(text).not.toContain("undefined");
    expect(text).toContain("used");
  });

  it("keeps the translated words of an older snapshot and fills only `left`", () => {
    const stored = {
      providers: [{ ...providers[0]!, expiresAt: now - 1 }],
      checkedAt: now,
      text: { refresh: "פתחו את T3 לרענון", asOf: "נכון ל-{time}", moreInApp: {} },
    } as never;

    const text = textOf(SubscriptionUsage(stored, environment));

    expect(text).toContain("פתחו את T3 לרענון");
    expect(text).not.toContain("Open T3 to refresh");
  });

  it("keeps the app's own words once the snapshot has them", () => {
    const published = {
      providers,
      checkedAt: now,
      showUsed: true,
      text: { refresh: "", left: "בשימוש", asOf: "", tapToConnect: "", moreInApp: {} },
    } as never;

    expect(textOf(SubscriptionUsage(published, environment))).toContain("בשימוש");
  });
});
