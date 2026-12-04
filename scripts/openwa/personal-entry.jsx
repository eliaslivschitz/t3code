import React from "react";
import { createRoot } from "react-dom/client";
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createChatIndex, createRefresh, mergeNewestPage } from "t3-openwa-refresh";
import { MemoryRouter } from "react-router-dom";
import { Chats } from "./pages/Chats";
import { RoleContext } from "./hooks/useRole";
import { ToastProvider } from "./components/Toast";
import { NumberCheckProvider } from "./components/NumberCheckProvider";
import { contactApi, sessionApi, messageApi } from "./services/api";
import i18n, { i18nReady, rtlLanguages, resolveSupportedLanguage } from "./i18n";
import { setOpenWaDocument, setOpenWaMountOptions } from "./bb-document";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/heebo";
import "@fontsource-variable/noto-sans-arabic";
import "./index.css";
import "./App.css";

const pending = new Map();
let sequence = 0;
let initialized = false;
let visibility = { active: true };
let refresh;
function applyVisibility() {
  const active = visibility.active && !document.hidden;
  focusManager.setFocused(active);
  refresh?.setActive(active, visibility.id);
}
document.addEventListener("visibilitychange", applyVisibility);
function post(value) {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- The native bridge accepts one serialized argument.
  if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(value));
  else window.parent.postMessage(value, "*");
}
function call(operation, input = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("OpenWA request timed out"));
    }, 35000);
    pending.set(id, { resolve, reject, timer });
    post({ type: "openwa-request", id, operation, input });
  });
}
async function readProtected(operation, input) {
  const requestedAt = visibility;
  try {
    return await call(operation, input);
  } catch (error) {
    // A failed refresh can mean that this chat was removed from the gateway grant.
    if (visibility === requestedAt && visibility.active) post({ type: "openwa-error" });
    throw error;
  }
}
window.openwaPost = post;
window.openwaCall = call;
async function mount(options) {
  const { account, lang, theme, canSend } = options;
  window.openwaLabels = options.labels ?? { copy: "Copy chat for agent", draft: "Use agent draft" };
  setOpenWaDocument(document.documentElement);
  setOpenWaMountOptions({ mode: "whatsapp", router: "memory", sessionId: account.sessionId });
  document.documentElement.dataset.theme = theme;
  sessionStorage.setItem("openwa_api_key_id", account.sessionId);

  let supportsSync = false;
  const headTags = new Map();
  function formatMessages(chatId, messages) {
    return messages.map((row) => ({
      ...row,
      body: row.body ?? "",
      from: row.from ?? (row.direction === "incoming" ? chatId : account.phone),
      to: row.to ?? (row.direction === "outgoing" ? chatId : account.phone),
    }));
  }
  async function readHead(chatId, etag) {
    if (!supportsSync) return { messages: await readProtected("history", { chatId }) };
    return readProtected("historyHead", etag ? { chatId, etag } : { chatId });
  }
  async function readChats(input) {
    if (supportsSync) return readProtected("syncChats", input);
    // Older environments only have the scoped, paginated list RPC.
    const upsert = [];
    for (let offset = 0; ; offset += 50) {
      const page = await readProtected("chats", { offset });
      upsert.push(...page);
      if (page.length < 50) return { reset: true, cursor: "legacy", removed: [], upsert };
    }
  }
  const index = createChatIndex(readChats, (removed) => {
    for (const chatId of removed) {
      headTags.delete(chatId);
      client.removeQueries({ queryKey: ["messages", account.sessionId, chatId] });
      client.removeQueries({ queryKey: ["t3-draft", chatId] });
    }
  });
  window.openwaSyncChats = index.sync;
  Object.assign(sessionApi, {
    async list() {
      const current = await call("account");
      supportsSync = current.supportsChatSync === true;
      return [
        { id: current.sessionId, name: current.phone, phone: current.phone, status: "ready" },
      ];
    },
    async getChats(_sessionId, signal) {
      signal?.throwIfAborted?.();
      await index.sync();
      signal?.throwIfAborted?.();
      return index.snapshot();
    },
    async getChatMessages(_sessionId, chatId, limit, offset) {
      let messages;
      if (offset) {
        messages = await readProtected("history", { chatId, after: offset });
      } else {
        const head = await readHead(chatId);
        messages = head.messages;
        headTags.set(chatId, head.etag);
      }
      return { messages: formatMessages(chatId, messages), total: messages.length };
    },
    getChatHistory: async () => [],
  });
  Object.assign(contactApi, {
    profilePictures: async () => ({ pictures: {} }),
    profilePicture: async () => ({ url: null }),
    resolvePhone: async () => ({ phone: null }),
  });
  messageApi.sendText = async (_sessionId, chatId, text) => ({
    messageId: await call("send", { chatId, text }),
    timestamp: Date.now(),
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  refresh = createRefresh({
    async refreshRoom() {
      const room = client
        .getQueryCache()
        .find({ queryKey: ["messages", account.sessionId], exact: false, type: "active" });
      if (!room || !index.has(room.queryKey[2])) return;
      const chatId = room.queryKey[2];
      const head = await readHead(chatId, headTags.get(chatId));
      if (!head.messages) return;
      if (room.state.fetchStatus === "idle" && room.isActive()) {
        const messages = formatMessages(chatId, head.messages);
        client.setQueryData(room.queryKey, (data) => mergeNewestPage(data, messages));
        headTags.set(chatId, head.etag);
      }
    },
    validated(id) {
      requestAnimationFrame(() => {
        if (visibility.active && visibility.id === id) post({ type: "openwa-validated", id });
      });
    },
    failed() {
      post({ type: "openwa-error" });
    },
  });
  window.openwaRegisterList = refresh.registerList;
  applyVisibility();
  const deniedPermissions = [
    "chats:manage",
    "contacts:read",
    "channels:read",
    "status:read",
    "search:read",
    "templates:read",
  ];
  const role = {
    canWrite: canSend,
    role: canSend ? "operator" : "viewer",
    isAdmin: false,
    isOperator: canSend,
    isViewer: !canSend,
    scoped: true,
    apiKeyId: account.sessionId,
    engineType: "baileys",
    deniedPermissions,
  };
  await i18nReady;
  const language = resolveSupportedLanguage(lang);
  await i18n.changeLanguage(language);
  document.documentElement.lang = language;
  document.documentElement.dir = rtlLanguages.includes(language) ? "rtl" : "ltr";
  createRoot(document.getElementById("root")).render(
    <QueryClientProvider client={client}>
      <RoleContext.Provider value={role}>
        <ToastProvider>
          <NumberCheckProvider>
            <MemoryRouter>
              <Chats />
            </MemoryRouter>
          </NumberCheckProvider>
        </ToastProvider>
      </RoleContext.Provider>
    </QueryClientProvider>,
  );
}
function receive(event) {
  if (!window.ReactNativeWebView && event.source !== window.parent) return;
  const value = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
  if (value?.type === "openwa-response") {
    const request = pending.get(value.id);
    if (!request) return;
    pending.delete(value.id);
    clearTimeout(request.timer);
    if (value.ok) request.resolve(value.data);
    else request.reject(new Error(value.error || "OpenWA request failed"));
  } else if (value?.type === "openwa-init" && !initialized) {
    initialized = true;
    if (typeof value.active === "boolean" && visibility.id === undefined)
      visibility = { active: value.active };
    void mount(value).catch(() => post({ type: "openwa-error" }));
  } else if (value?.type === "openwa-active" && typeof value.active === "boolean") {
    visibility = { active: value.active, id: value.id };
    applyVisibility();
  } else if (value?.type === "openwa-back") window.dispatchEvent(new Event("openwa-back"));
}
window.addEventListener("message", receive);
post({ type: "openwa-ready" });
