import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import "~/index.css";
import { WhatsAppWorkspace } from "./WhatsAppWorkspace";
import { WhatsAppPage } from "./WhatsAppPage";

const fixture = vi.hoisted(() => ({
  account: { sessionId: "2766afda-dc04-4f43-a345-be2c34dbf131", phone: "+12025550101" },
  allowed: true,
  permissionListeners: new Set<() => void>(),
  lists: vi.fn(),
  send: vi.fn(),
  history: vi.fn(),
}));
vi.mock("../../state/primaryEnvironment", async () => {
  const { Atom } = await import("effect/reactivity");
  return { localEnvironmentIdAtom: Atom.make(EnvironmentId.make("fixture")) };
});
vi.mock("../../state/session", async () => {
  const { useSyncExternalStore } = await import("react");
  return { useEnvironmentScope: () => useSyncExternalStore(subscribeScope, () => fixture.allowed) };
  function subscribeScope(listener: () => void) {
    fixture.permissionListeners.add(listener);
    return () => {
      fixture.permissionListeners.delete(listener);
    };
  }
});
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ isSuccess: true, data: fixture.account }),
}));
vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  const canSend = Atom.make(true);
  return {
    serverEnvironment: {
      whatsappAccount: () => null,
      whatsappSend: { permissionAtom: () => canSend },
    },
  };
});
vi.mock("@t3tools/client-runtime/state/openwa-bridge", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@t3tools/client-runtime/state/openwa-bridge")>();
  return {
    ...original,
    executeOpenWaRequest: async (
      _host: unknown,
      request: Parameters<typeof original.executeOpenWaRequest>[1],
    ) => {
      switch (request.operation) {
        case "account":
          return fixture.account;
        case "chats":
          fixture.lists();
          return [{ id: "12025550120@c.us", name: "Fixture conversation", unreadCount: 1 }];
        case "history":
          fixture.history(request.input);
          return [
            {
              id: "message-a",
              chatId: request.input.chatId,
              direction: "incoming",
              body: "Fixture history",
              type: "text",
              createdAt: "2026-01-01T10:00:00Z",
            },
          ];
        case "send":
          fixture.send(request.input);
          return "receipt";
        default:
          return "";
      }
    },
  };
});

it("opens an authorized legacy chat and submits the upstream text composer through its sandbox", async () => {
  const container = document.createElement("div");
  container.style.width = "990px";
  container.style.height = "680px";
  await using screen = await render(<WhatsAppPage />, { container });
  const frame = page.frameLocator(screen.getByTitle("WhatsApp"));
  await frame.getByText("Fixture conversation", { exact: true }).click();
  await vi.waitFor(() =>
    expect(fixture.history).toHaveBeenCalledWith({ chatId: "12025550120@c.us" }),
  );
  await frame.getByRole("textbox").last().fill("Fixture send");
  await frame.getByRole("button", { name: "Send", exact: true }).click();
  await vi.waitFor(() =>
    expect(fixture.send).toHaveBeenCalledWith({ chatId: "12025550120@c.us", text: "Fixture send" }),
  );
});

it("retains the frame, chat, and draft on return and drops them when read permission is revoked while parked", async () => {
  fixture.lists.mockClear();
  const container = document.createElement("div");
  container.style.width = "990px";
  container.style.height = "680px";
  await using screen = await render(<WhatsAppWorkspace visible={false} />, { container });
  expect(container.querySelector("iframe")).toBeNull();
  await screen.rerender(<WhatsAppWorkspace visible />);
  const frame = page.frameLocator(screen.getByTitle("WhatsApp"));
  await frame.getByText("Fixture conversation", { exact: true }).click();
  const composer = frame.getByRole("textbox").last();
  await composer.fill("Unsent note");
  const element = container.querySelector("iframe");
  const count = fixture.lists.mock.calls.length;
  await screen.rerender(<WhatsAppWorkspace visible={false} />);
  expect(container.querySelector("iframe")).toBe(element);
  await screen.rerender(<WhatsAppWorkspace visible />);
  await vi.waitFor(() => expect(element?.getAttribute("aria-hidden")).toBe("false"), {
    timeout: 5000,
  });
  await frame.getByRole("button", { name: "Send", exact: true }).click();
  await vi.waitFor(() =>
    expect(fixture.send).toHaveBeenCalledWith({ chatId: "12025550120@c.us", text: "Unsent note" }),
  );
  expect(container.querySelector("iframe")).toBe(element);
  expect(fixture.lists).toHaveBeenCalledTimes(count + 1);
  await screen.rerender(<WhatsAppWorkspace visible={false} />);
  try {
    await act(() => {
      fixture.allowed = false;
      for (const listener of fixture.permissionListeners) listener();
    });
    expect(container.querySelector("iframe")).toBeNull();
  } finally {
    fixture.allowed = true;
  }
});
