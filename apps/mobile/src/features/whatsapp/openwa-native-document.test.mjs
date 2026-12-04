import html from "../../../../../packages/shared/assets/openwa-personal.html?raw";
import { expect, it } from "vite-plus/test";

it.each([false, true])(
  "opens a chat and returns on native Back (delta sync %s)",
  async (supportsChatSync) => {
    const account = {
      sessionId: "2766afda-dc04-4f43-a345-be2c34dbf131",
      phone: "+12025550101",
      supportsChatSync,
    };
    const chat = { id: "12025550102@g.us", name: "Mobile fixture", isGroup: true, unreadCount: 1 };
    const message = {
      id: "message",
      chatId: chat.id,
      direction: "incoming",
      body: "Fixture history",
      type: "chat",
      createdAt: "2026-12-03T09:45:00Z",
    };
    const opened = Promise.withResolvers();
    const closed = Promise.withResolvers();
    const resumed = Promise.withResolvers();
    const revoked = Promise.withResolvers();
    const operations = [];
    let denied = false;
    let inRoom = false;
    const frame = document.createElement("iframe");
    document.body.append(frame);
    const window = frame.contentWindow;
    try {
      window.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
      window.matchMedia = () => ({
        matches: false,
        addEventListener() {},
        removeEventListener() {},
      });
      window.HTMLElement.prototype.scrollIntoView = () => {};
      window.HTMLElement.prototype.scrollTo = () => {};
      window.ReactNativeWebView = {
        postMessage(raw) {
          const value = JSON.parse(raw);
          let reply;
          if (value.type === "openwa-ready")
            reply = { type: "openwa-init", account, canSend: false, lang: "en", theme: "dark" };
          if (value.type === "openwa-validated" && value.id === 2) resumed.resolve();
          if (value.type === "openwa-error") revoked.resolve();
          if (value.type === "openwa-request") {
            operations.push(value.operation);
            const data = {
              account,
              chats: [chat],
              history: [message],
              draft: null,
              syncChats: {
                cursor: "cursor",
                reset: !value.input.cursor,
                upsert: value.input.cursor ? [] : [chat],
                removed: [],
              },
              historyHead: { etag: "etag", messages: value.input.etag ? null : [message] },
            }[value.operation];
            reply = {
              type: "openwa-response",
              id: value.id,
              ok: !denied,
              data: denied ? null : data,
            };
          }
          if (value.type === "openwa-view") {
            if (value.conversation) {
              inRoom = true;
              opened.resolve();
            } else if (inRoom) closed.resolve();
          }
          if (reply)
            queueMicrotask(() =>
              window.dispatchEvent(
                new window.MessageEvent("message", { data: reply, source: window }),
              ),
            );
        },
      };
      window.document.open();
      window.document.write(html);
      window.document.close();
      const root = window.document.getElementById("root");
      const whenRendered = (find) =>
        new Promise((resolve) => {
          const observer = new MutationObserver(check);
          function check() {
            const node = find();
            if (node) {
              observer.disconnect();
              resolve(node);
            }
          }
          observer.observe(root, { subtree: true, childList: true, characterData: true });
          check();
        });
      const row = await whenRendered(() => root.querySelector(".chat-item-card"));
      expect(row.textContent).toContain(chat.name);
      const sidebar = root.querySelector(".chats-sidebar");
      const heading = sidebar.querySelector("h1");
      expect(heading?.textContent).toBe("WhatsApp");
      expect(heading?.getAttribute("aria-description")).toBe(account.phone);
      const badge = row.querySelector(".chat-kind-badge.kind-group");
      if (badge) expect(window.getComputedStyle(badge).position).toBe("absolute");
      const tabs = sidebar.querySelector('[role="tablist"]');
      if (tabs) expect(window.getComputedStyle(tabs).display).toBe("none");
      expect(sidebar.querySelector(".chat-search-input input")).not.toBeNull();
      expect(sidebar.textContent).not.toContain(account.phone);
      const room = root.querySelector(".chats-room");
      expect(window.getComputedStyle(sidebar).maxWidth).toBe("none");
      expect(window.getComputedStyle(room).display).toBe("none");
      row.click();
      await opened.promise;
      await whenRendered(() => root.textContent.includes(message.body));
      expect(window.getComputedStyle(sidebar).display).toBe("none");
      expect(window.getComputedStyle(room).display).not.toBe("none");
      expect(window.getComputedStyle(room.querySelector(".room-back")).display).toBe("inline-flex");
      const post = (data) =>
        window.dispatchEvent(new window.MessageEvent("message", { data, source: window }));
      post({ type: "openwa-active", active: false, id: 1 });
      operations.length = 0;
      post({ type: "openwa-active", active: true, id: 2 });
      await resumed.promise;
      expect(operations).toContain(supportsChatSync ? "historyHead" : "history");
      expect(root.textContent).toContain(message.body);
      post({ type: "openwa-back" });
      await closed.promise;
      expect(root.querySelector(".has-active-chat")).toBeNull();
      post({ type: "openwa-active", active: false, id: 3 });
      denied = true;
      post({ type: "openwa-active", active: true, id: 4 });
      await revoked.promise;
    } finally {
      frame.remove();
    }
  },
);
