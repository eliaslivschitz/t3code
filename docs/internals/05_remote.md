# Remote architecture

Each connection joins a client to one environment over HTTP and WebSocket. Direct access, Tailscale,
SSH, and T3 Connect change how the client reaches the server; they do not introduce a different
execution model.

## Identity is independent of the route

- An environment keeps its ID across restarts and endpoint changes. Repository identity can
  correlate clones across environments (preferring `upstream` for PR features, grouping forks by
  `origin`), but work never silently crosses environments.
- [Environment ID initialization](../../apps/server/src/environment/ServerEnvironment.ts) publishes
  atomically and retains repair state so concurrent initializers choose the same winner; do not
  sweep that recovery state as temp cleanup.
- **Routes are untrusted hints.** Only the connecting client can prove reachability. Never fall back
  to loopback when a shareable endpoint is unavailable (loopback names the client's own machine).
  Verify a direct or learned route answers as the expected environment before sending credentials,
  and never let a token paired over HTTPS downgrade to plain HTTP.
- Pull request routing trust covers the saved route set: adding or changing a route revokes trust;
  reordering does not.

## Peer links

A [peer link](../../apps/server/src/peer/PeerLinks.ts) lets one environment's agents work in another
by signing in to the target's `/mcp` as an ordinary OAuth client (`t3code-peer-link`). The receiving
side lists and revokes it in Sharing & access like any other session, and owns its expiry/renewal.

- **Mode ceilings always narrow.** Forwarded calls carry the calling agent's modes in
  `T3-Mode-Limit`, which the receiving `/mcp` can only intersect downward with the link's approved
  access.
- **Non-full-access links are fenced by `linkOrigin`.** Threads launched by a peer link (and their
  derived forks, subagents, and spawned threads) carry an immutable `linkOrigin` stamp enforced in
  shared access rules ([`mcp/linkOrigin.ts`](../../apps/server/src/mcp/linkOrigin.ts)). Below full
  access, linked work can mutate only threads with the same origin, cannot touch projects, settings,
  scheduled tasks, or further links, and skips project setup scripts and worktree layout commands
  (in a project that declares a layout, a worktree launch or handoff for such a thread fails;
  restoring a missing folder brings back plain checkouts). Full-access links are not fenced because
  their agents already run as the receiving OS user. Being unfenced only answers who asked: a
  layout command still runs only with a person's approval of its text, and for an agent only from
  a thread in Full access, both checked in
  [`TaskFolders`](../../apps/server/src/workspace/TaskFolders.ts) at every run.
- **Namespace idempotency keys.** All callers on the linking side share one session on the receiving
  side, so idempotency keys must be hashed with the caller's namespace before forwarding.
- **Clients read linked threads as standard thread streams.**
  [`PeerThreadRelay`](../../apps/server/src/peer/PeerThreadRelay.ts) proxies the same stream format
  so there is no second transcript schema to maintain. A client reply goes through the peer's
  existing thread-send tool, which enforces the link fence and mode ceiling. The client never
  receives the link's credential or chooses a tool.
- **A linked My Chrome stays where it is.** The environment with the Chrome owns the tabs and runs
  the operations ([`linkBrowserHttp`](../../apps/server/src/peer/linkBrowserHttp.ts)). The linking
  side ([`LinkedChrome`](../../apps/server/src/peer/LinkedChrome.ts)) only lists them in its own
  threads and passes operations and viewers through. Never forward the Chrome's debug port instead:
  it reaches every tab and cookie, and Disconnect would not stop it. The owner sends its tab list
  whole, so a lost or late message cannot leave the two sides apart.
- **A machine that comes up says so; nothing asks whether it is up.** Clients stop dialling a
  machine that is [away](./09_connection-runtime.md#machines-that-are-away-or-often-offline). Once
  a server is ready, [`PeerPresence`](../../apps/server/src/peer/PeerPresence.ts) tells each
  environment it links to, and that one passes the news to its connected clients as
  `environmentOnline`. The news is a hint to dial: it is sent once per start, never stored or
  replayed, and names an environment the receiver cannot verify, so nothing else may rest on it.
  Links are one-way, so a machine without links of its own announces to nobody.

## Hosted web is a client

The hosted web app stores its connection catalog in the browser and connects directly to each
environment without proxying traffic. A [hosted pairing URL](../../apps/web/src/hostedPairing.ts)
puts the backend target in the query and the pairing secret in the URL fragment so the secret never
reaches the hosted origin, then strips it from history.

## Desktop previews tunnel loopback

A desktop webview for a remote environment keeps `localhost` URLs and tunnels loopback connections
through `/api/preview/tunnel` on the environment's own origin:

- **Fixed SOCKS5 proxy, not PAC.** Chromium ignores PAC scripts for loopback hosts. Use a fixed
  proxy that routes only loopback through the tunnel (excluding link-local addresses) and never
  falls back directly—a failed or disabled tunnel must error rather than silently load the
  reviewer's own localhost.
- **Media tickets and local-owner check.** Desktop main holds no environment credentials, so the
  renderer supplies a media ticket per connection (also tracking route switches). Because Chromium
  cannot authenticate to SOCKS5 and a forwarded port is a plain local port, on Linux and macOS both
  listeners serve only connections the system attributes to the current OS user (`/proc/net/tcp`
  on Linux, `lsof` on macOS), and a connection whose owner cannot be read is refused. On Windows
  the listeners do not check the owner.

## Tailscale runs inside the Android apps

T3Code+ and T3 Lite run a Tailscale node in their own process
([`native/tailnet`](../../apps/mobile/native/tailnet)), with no VPN. Everything reaches it through a
SOCKS5 proxy on 127.0.0.1:

- **Nothing opts in.** A `ProxySelector` for the whole process sends Tailscale addresses to the
  proxy. It is installed before the first HTTP client, because a client keeps the selector it was
  built with. A client with a proxy setting of its own, or native code that opens its own sockets,
  goes around it.
- **All web views share one proxy setting**, also with the tunnel behind **Open on this device**. Set
  it only through
  [`WebViewProxy`](../../apps/mobile/modules/t3-preview-tunnel/android/src/main/java/expo/modules/t3previewtunnel/WebViewProxy.kt).
- **It accepts only this process.** Every app on the phone can reach 127.0.0.1, and a web view cannot
  send a password to a SOCKS proxy, so the proxy looks for the other end of each connection among the
  process's own sockets. The phone's listener for **Open on this device** does the same.
- **It leads only to T3 servers.** Pages that agents write run in these apps, and must not reach the
  other services on the owner's machines. A name is looked up in Tailscale's own network map, only
  the owner's own machines count, and the address has to answer as an environment. Any other
  `*.ts.net` name is a page on the internet. Any other Tailscale address is refused, because outside
  Tailscale the same address is a stranger's.
- **The node comes and goes, the proxy stays.** Tailscale keeps the radio awake, so the node stops a
  while after the last screen and the last connection closed, and the next request starts it again.

## Access and process ownership are separate

- Tailscale supplies an endpoint for normal pairing; auth remains the environment's responsibility.
- [SSH cleanup](../../packages/ssh/src/tunnel.ts) stops a remote server only if the launcher started
  it; a server discovered already running must survive client disconnect.
- Remote servers outlive client releases. Clients negotiate features via advertised capabilities
  rather than assuming version parity. Process replacement uses the
  [update protocol](./07_server-updates.md).
