# Built-in browser

T3 Code includes a built-in preview browser beside your conversation so you and your agents can inspect local dev servers, annotate UI issues, record flows, and test web apps without leaving the thread.

## Open and navigate

- Open the right panel in a thread and choose **Browser** (or click a running dev server in the thread's **Servers** list).
- **Local vs. remote**: On the desktop app, tabs for your local environment run natively. On web, mobile, or remote environments, tabs stream from the host's headless Chromium (~120 MB one-time download; see [Browser host setup](./remote-access.md#browser-host-setup)). On desktop, tabs you open for a remote environment can also load locally over the [preview tunnel](./remote-access.md#browser-on-a-remote-environment).
- **Passkeys**: Streamed tabs can't use passkeys from the device you're viewing on. If nothing answers a passkey sign-in or registration you start, it fails after about 30 seconds. Use another sign-in method or your own browser.
- **Find on page**: Press `mod+f` inside a desktop browser tab (or use its **⋮** menu if the page intercepts `mod+f`).
- **Default browser (macOS)**: You can set the desktop app as your [default web browser](./default-browser.md).
- **From the terminal**: On Linux hosts, pages that commands in a thread's terminal open, like sign-in links, can open as tabs here. On the desktop app this follows **Open links in** ([details](./terminal.md#links-that-open-a-browser)).

## Profiles, viewports, and settings

Configure defaults in **Settings → Browser**:

- **Browser profiles**: Maintain separate cookie/storage profiles and set a **Default browser profile**. Desktop users can copy signed-in cookies from Chrome, Safari, Firefox, Zen, or Helium ([Import browser sessions](./browser-import.md)).
- **Viewport, zoom & appearance**: Set **Default browser viewport** (fill, freeform, or phone/tablet presets with portrait/landscape rotation), **Default browser zoom**, and **Default browser appearance** (system/light/dark).
- **Links & search**: Configure **Open links in** and **Search engine**.

## My Chrome (Windows)

**My Chrome** is a separate Google Chrome window on the Windows computer that runs T3 Code, for pages that need your own accounts. It starts without any sign-ins.

1. Open **Settings → Browser → My Chrome** and choose **Open**.
2. Sign in to the sites you need in that window. The sign-ins stay there.
3. Ask an agent for something that needs one of those accounts, or open a tab with the **My Chrome** profile yourself. You can watch and control the tab from desktop, web, and mobile.

If a site is signed out there, the agent leaves its tab open and asks you to sign in, then carries on when you say so.

Agent tabs open in the background, without bringing the window forward or taking your keyboard. Files they download go to your usual download folder, and T3 Code never moves or deletes them.

Tests, previews, and public pages keep using the built-in browser. **Disconnect** stops agents from using the window and leaves your tabs open.

Agents on another machine, such as a server without a screen, can use the same window over a [link](./remote-access.md#use-my-chrome-from-a-linked-machine).

## Pick elements, annotate, and record

- **Element picker & annotations**: Pick elements or annotate regions on the page to attach them directly into the composer as inline context chips. In a tab you watch as a stream, such as My Chrome or any tab on mobile, choose **Take control** first; the pick then marks one element and never clicks it.
- **Screen recordings**: Record browser interactions directly from the tab toolbar. Configure **Browser recording frame rate**, **Show key presses in recordings**, and **Show mouse presses in recordings** in **Settings → Browser**.

## Agent browser access

Agents can open tabs, navigate, click, type, inspect accessibility snapshots, and take screenshots using T3 Code's `preview_*` tools.

- Toggle **Settings → Browser → Agent browser access** (per environment or project override; takes effect when the next agent session starts). When it is off, T3 Code also stops turning on [Claude in Chrome](./providers-claude.md#claude-in-chrome) automatically. Your own Claude in Chrome settings, such as `--chrome`, still apply.
- **Floating preview**: By default, agent-opened tabs float over chat, and closing the right panel floats its browser tab (**Settings → Browser → Auto-show floating preview**). Turn this off to open agent tabs in the right panel instead and to close the panel without a float.
- **Take control**: Click **Take control** before interacting with an agent's tab, and release control when you want the agent to resume.
