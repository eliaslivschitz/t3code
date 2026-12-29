import * as NodeModule from "node:module";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

// The BB plugin's build-upstream.mjs prepares OpenWA ec81103a29c669e3983b84dc15d94ddf1325e6a7
// and its locked dashboard dependencies. Pass that prepared dashboard directory to rebuild.
const root = NodePath.resolve(process.argv[2]);
const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const asset = NodePath.resolve(here, "../../packages/shared/assets/openwa-personal.html");
const require = NodeModule.createRequire(NodePath.join(root, "package.json"));
const { build } = await import(NodeURL.pathToFileURL(require.resolve("vite")).href);
const entry = NodePath.join(root, "src/t3-personal.tsx").replaceAll("\\", "/");
const scopedPage = await NodeFSP.readFile(NodePath.join(here, "personal-entry.jsx"), "utf8");
function replace(source, match, replacement) {
  if (!source.includes(match)) throw new Error("OpenWA source changed: " + match);
  return source.replace(match, replacement);
}
const result = await build({
  root,
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  configFile: false,
  publicDir: false,
  logLevel: "warn",
  plugins: [
    {
      name: "t3-personal-chats",
      enforce: "pre",
      resolveId(id) {
        if (id.endsWith("t3-personal.tsx")) return entry;
        if (id === "t3-openwa-refresh") return NodePath.join(here, "refresh.mjs");
      },
      load(id) {
        if (id === entry) return scopedPage;
      },
      transform(source, id) {
        if (id.endsWith("/pages/Chats.tsx")) {
          source = source.replaceAll("\r\n", "\n");
          source = replace(
            source,
            "const { canWrite, engineType } = useRole();",
            "const { engineType } = useRole(); const canWrite = false;",
          );
          source = replace(
            source,
            "  // A send resolves after the await",
            `  useEffect(() => {
            if (!selectedSessionId) return;
            return window.openwaRegisterList(async fresh => {
              const {reset, removed, upsert} = await window.openwaSyncChats(fresh);
              if (!reset && !removed.size && !upsert.length) return true;
              const changed = new Map(upsert.map(row => [row.id, row]));
              setChats(previous => [
                ...(reset ? [] : previous.filter(row => !removed.has(row.id) && !changed.has(row.id))),
                ...upsert,
              ].sort((a,b) => b.timestamp - a.timestamp));
              setActiveChat(previous => !previous || removed.has(previous.id) ? null : changed.get(previous.id) ?? previous);
              return true;
            });
          }, [selectedSessionId]);
          // A send resolves after the await`,
          );
          source = replace(
            source,
            "const openRoomKey =",
            `useEffect(() => {
          window.openwaPost({type: 'openwa-view', conversation: Boolean(activeChat)});
          const back = () => setActiveChat(null);
          window.addEventListener('openwa-back', back);
          return () => window.removeEventListener('openwa-back', back);
        }, [activeChat?.id]);
        const openRoomKey =`,
          );
          source = replace(
            source,
            '<div className="room-menu" ref={roomMenuRef}>',
            `<button type="button" className="icon-btn" aria-label={window.openwaLabels.copy} title={window.openwaLabels.copy} onClick={() => void window.openwaCall("copy", {chatId: activeChat.id, name: activeChatTitle}).catch(() => {})}><Copy size={20}/></button>
          <AgentDraft key={openRoomKey} chatId={activeChat.id} onUse={text => composerHandleRef.current?.restoreDraftIfEmpty(openRoomKey, text)} />
          <div hidden className="room-menu" ref={roomMenuRef}>`,
          );
          source += `\nfunction AgentDraft({chatId,onUse}) {
          const draft = useQuery({queryKey:['t3-draft',chatId],queryFn:()=>window.openwaCall('draft',{chatId}),refetchInterval:10000});
          return draft.data ? <button type="button" className="btn-secondary" onClick={()=>onUse(draft.data)}>{window.openwaLabels.draft}</button> : null;
        }`;
          source = replace(source, "ref={contactToggleRef}", "hidden ref={contactToggleRef}");
          source = replace(source, 'className="room-contact"', 'disabled className="room-contact"');
          source = replace(source, "rowActions,\n", "rowActions: undefined,\n");
          return source;
        }
        if (id.endsWith("/components/chats/ChatSidebar.tsx"))
          return replace(
            source,
            '<div className="chats-tabs" role="tablist"',
            '<div hidden={tabs.length < 2} className="chats-tabs" role="tablist"',
          ).replace(
            /<SessionPicker\s[\s\S]*?\/>/,
            '<h1 className="personal-inbox-title" title={sessions.find(s => s.id === selectedSessionId)?.phone} aria-description={sessions.find(s => s.id === selectedSessionId)?.phone}>WhatsApp</h1>',
          );
        if (id.endsWith("/components/chats/ChatThread.tsx"))
          return replace(source, "const { canWrite } = useRole();", "const canWrite = false;");
        if (id.endsWith("/components/chats/ChatComposer.tsx"))
          return replace(
            replace(
              replace(
                source,
                "if (!draftsRef || !threadKey) return;",
                `if (!draftsRef || !threadKey) return;
            void window.openwaCall("localDraft",{chatId:threadKey.split("\\u0000")[1],text}).catch(()=>{});`,
              ),
              "const attachmentIsAudio =",
              `useEffect(() => {
              let active=true;
              if (activeThreadKey) window.openwaCall("localDraft",{chatId:activeChat.id}).then(text=>{
                if(active && text && !currentInputRef.current) setMessageInput(text);
              }).catch(()=>{});
              return ()=>{active=false;};
            },[activeThreadKey]);
            const attachmentIsAudio =`,
            ),
            "onClick={triggerFileSelect}",
            "hidden onClick={triggerFileSelect}",
          );
        if (id.endsWith("/hooks/useWebSocket.ts"))
          return "const noop=()=>{}; const feed={isConnected:true,connectionFailed:false,reconnect:noop,subscribe:noop,unsubscribe:noop,rejoins:0}; export const useWebSocket=()=>feed;";
        if (id.endsWith("/hooks/useChatMessages.ts"))
          return replace(
            replace(source, "MESSAGE_PAGE_SIZE = 100", "MESSAGE_PAGE_SIZE = 50"),
            "(_lastPage, allPages) => nextMessagePageParam(allPages, MESSAGE_PAGE_SIZE)",
            "(lastPage) => lastPage.fetched < MESSAGE_PAGE_SIZE ? undefined : lastPage.db[0]?.id",
          );
      },
    },
  ],
  build: {
    write: false,
    license: { fileName: "licenses.md" },
    minify: true,
    target: "es2020",
    cssCodeSplit: false,
    modulePreload: false,
    lib: { entry, formats: ["iife"], name: "OpenWaPersonal" },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
const files = (Array.isArray(result) ? result[0] : result).output;
const js = files.find((file) => file.type === "chunk").code.replace(/<\/script/gi, "<\\/script");
const css = files.find((file) => file.fileName.endsWith(".css")).source;
const shell = await NodeFSP.readFile(NodePath.join(here, "personal-shell.html"), "utf8");
await NodeFSP.writeFile(
  asset,
  shell.replace("/* OPENWA_CSS */", () => css).replace("/* OPENWA_JS */", () => js),
);
const upstreamLicense = await NodeFSP.readFile(NodePath.resolve(root, "../LICENSE"), "utf8");
const dependencyLicenses = files.find((file) => file.fileName === "licenses.md").source;
await NodeFSP.writeFile(
  asset.replace(".html", ".LICENSE"),
  upstreamLicense + "\n" + dependencyLicenses,
);
