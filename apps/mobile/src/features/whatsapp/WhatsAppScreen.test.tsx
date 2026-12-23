import { act, createContext, use, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { WhatsAppScreen } from "./WhatsAppScreen";

vi.mock("./useCheckpointBinding", () => ({ useCheckpointBinding: () => {} }));

const binding = {
  environmentId: "environment-a",
  sessionId: "session-a",
  phone: "+12025550101",
  allowed: true,
};
const BindingContext = createContext(binding);
type Children = { children?: ReactNode };
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  View: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    loading,
    onPress,
  }: {
    label: string;
    disabled?: boolean;
    loading?: boolean;
    onPress: () => void;
  }) => (
    <button type="button" disabled={Boolean(disabled || loading)} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => {
    const state = use(BindingContext);
    return state.allowed
      ? { status: "ready", environmentId: state.environmentId, account: state }
      : { status: "forbidden" };
  },
}));
vi.mock("../../connection/catalog", () => ({ environmentCatalog: {} }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("../../state/presentation", () => ({ environmentPresentations: {} }));
vi.mock("../../state/server", () => ({ serverEnvironment: {} }));
vi.mock("../../state/session", () => ({ environmentSession: {}, sessionHasScope: () => true }));
vi.mock("../layout/workspace/WorkspaceTabsContext", () => ({
  useWorkspaceTabControls: () => ({ bottomClearance: 0 }),
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("../settings/settings-navigation", () => ({ openSettings: vi.fn() }));
vi.mock("./WhatsAppInbox", () => ({ WhatsAppInbox: () => <input aria-label="conversation" /> }));

it("retains the visited inbox and discards it when its permission or binding changes", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const mount = document.createElement("div");
  const root = createRoot(mount);
  const show = (active: boolean, next = binding) =>
    act(async () =>
      root.render(
        <NativeWorkspaceTabActivityContext value={{ active, isActive: () => active }}>
          <BindingContext value={next}>
            <WhatsAppScreen />
          </BindingContext>
        </NativeWorkspaceTabActivityContext>,
      ),
    );
  const input = () => mount.querySelector("input");
  try {
    await show(true);
    const first = input()!;
    first.value = "selected conversation";
    await show(false);
    await show(true);
    expect(input()).toBe(first);
    expect(input()?.value).toBe("selected conversation");
    await show(false, { ...binding, allowed: false });
    expect(input()).toBeNull();
    await show(true);
    expect(input()?.value).toBe("");
    for (const change of [
      { sessionId: "session-b" },
      { phone: "+12025550102" },
      { environmentId: "environment-b" },
    ]) {
      const previous = input();
      await show(true, { ...binding, ...change });
      expect(input()).not.toBe(previous);
    }
  } finally {
    await act(async () => root.unmount());
  }
});
