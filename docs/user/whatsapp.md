# Personal WhatsApp

Open **Apps → WhatsApp** to see your linked account in the OpenWA inbox. On mobile you can also use the WhatsApp shortcut in the bottom bar. The inbox shows the conversations approved for your environment’s OpenWA key. Search by chat name or phone number. Select a chat to read messages, page back through history, or send text. If delivery is unconfirmed, check the conversation first. Retrying the pending draft uses the same OpenWA idempotency key.

**Copy chat for agent** copies a reference. Paste it into a T3 thread on the same environment and review the chip before sending. Delete the chip to remove it. The reference identifies the selected conversation even after you open another chat. An authorized agent can read messages and prepare a draft while WhatsApp is closed. **Use agent draft** brings its text into the message field for review.

## Connect an environment

On the machine running the T3 server, place `openwa.json` beside that server’s `settings.json`. Give the server account read access. Use the OpenWA API base URL including `/api`, the session UUID, the expected international phone number and the file containing a session-scoped API key. Use HTTPS for a gateway on another machine. A loopback URL works when OpenWA runs on the T3 host.

```json
{
  "apiUrl": "http://127.0.0.1:2785/api",
  "sessionId": "2766afda-dc04-4f43-a345-be2c34dbf131",
  "phone": "+12025550101",
  "apiKeyFile": "/path/to/openwa-session-key",
  "agentThreadIds": ["your-agent-thread-id"]
}
```

Use a key that can read the session, chats and messages. Sending also needs permission to send text. The gateway must support idempotent sends and cursor pagination.

Permissions are set when a client pairs: in **Settings → Sharing & access**, create a pairing link with **Read WhatsApp** and, for clients used to send messages, **Send WhatsApp messages**. To add either one to a client that is already paired, pair it again with a new link. Agent access is a separate setting. List permitted thread IDs under `agentThreadIds`, or set `allowAgentReadAndDraft` to `true` to authorize agent threads throughout this environment, including threads started by schedules. Remove the grant to revoke agent access. The server rereads the binding on each operation.

## Check and relink the connection

Open **Settings → Apps → OpenWA** to see whether WhatsApp is linked, which account and gateway the environment uses, and what agents may read. When WhatsApp unlinks the session, the page shows a QR code to scan from **Linked devices** on your phone. On the same phone, choose **Get pairing code** and enter the code under **Link with phone number instead**. Return to Settings to see the updated link status. A stopped session has **Start session**. Linking and starting need **Read WhatsApp** and **Manage providers**.

**Open dashboard** signs you in to OpenWA's console for this session using the environment's configured key. The gateway must support browser sign-in handoffs, and the key must be scoped to this session with a non-admin role and no chat allowlist. Opening the console also needs **Send WhatsApp** and **Use terminals**. On desktop and web it needs **Control previews** and **Operate tasks**. On mobile, a gateway on the host's localhost needs the host's preview tunnel.

## Keep the gateway running

When OpenWA runs on the T3 host, add `startCommand` to `openwa.json` so the server brings it up. While the gateway does not answer, the server runs the command, at most once every five minutes. For OpenWA in Docker Desktop with a restart policy on the container:

```json
"startCommand": ["docker", "desktop", "start", "--detach"]
```

The command must ask the gateway's host to start and return right away; the server stops a command that is still running after two minutes, along with anything it started. If the server's `PATH` does not include the program, give its full path. Remove the field to stop the server from starting it.
