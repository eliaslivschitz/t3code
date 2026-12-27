# How an update reaches each device (fork only)

A feature has no update route of its own. Each of its files has one, and it follows from the kind of file. Nobody picks a route in a conversation, and one release can use several of them.

Ask the code which way a file goes:

```sh
vp run update-route camera         # every file with "camera" in its path
vp run update-route --since main   # everything a branch changes
```

`scripts/lib/update-route.ts` answers. The release planner, its watcher and the `reaches:` line of `vp run check:changed` use the same answer.

## Routes

| Kind of file                                                                       | Reaches the device in                 | Built by                                                                                   | The owner                                             |
| ---------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Kotlin, C++, the Android manifest, native dependencies, files packed into the APK  | a new APK of T3Code+, T3 Lite or both | the [watcher](./03_release.md#main-watcher) on the PC, for each commit on its local `main` | taps Install                                          |
| Screens, shared TypeScript, and the pages and pictures that the JavaScript carries | a signed `.t3update`                  | the same watcher                                                                           | nothing, it [starts by itself](#how-an-update-starts) |
| The server, and the web app it carries                                             | a new server on the VPS and on the PC | an agent on each machine ([server updates](../internals/07_server-updates.md))             | agrees to the swap                                    |
| The Windows app                                                                    | an installer                          | an agent on the PC                                                                         | nothing                                               |

A push to GitHub or a commit on another machine builds nothing for the phone. The work has to land on the PC's local `main`.

## Rules

- **The build is measured, not guessed from file names.** Each release measures the fingerprint of the native inputs that `apps/mobile/fingerprint.config.js` names. The fingerprint of the installed app, or of an APK that the phone can still get, means a `.t3update`. Another one means an APK, and the release says which native files changed. So an APK is built once for each native change, however late the owner installs it. The rules in `update-route.ts` only leave out files that cannot reach a phone, and tell people what to expect. A native file that the config leaves out also means an APK, and the release names it: add it to the config.
- **Nothing new, nothing sent.** The newest release of an app decides whether a commit brings it anything, even while that release waits on the phone. So a waiting APK is not built again, and a commit that undoes an update is sent. An update that packs to the same content is left out too. A release that the phone cannot get any more, because its file is lost or another native part is installed by now, holds nothing back. One that the phone refused has raised an alert. The next commit that changes the app sends its content again.
- **A release that cannot be measured or packed fails.** It goes the way of every failed build and never turns into an APK. The other app still goes out, and the next attempt does not build it again, also not after the runner was killed.
- **T3 Lite never holds back T3Code+.** Both come from the same commit, T3Code+ first, and each is offered as soon as its own file is ready.
- **The newest release wins**, whatever its kind. An older one that is still waiting is withdrawn, except the APK that the newest update was built for: the phone gets that APK first, and the update as soon as it is installed.
- **A part never runs in an app that is too old for it.** A `.t3update` loads only on the fingerprint it was built for. A page travels in the update beside the code that opens it, so the two cannot differ and a new page is not an APK. `pack-plus-update.ts` names the pages that open in a native window, such as the sound studio, and the window gets them from `UpdateArchiveImporter.openPage`. The copy in the APK opens while the phone has no update. Only the voice timeline stays in the APK, because its page and the native code that runs it change together.
- **Every build names its commit**, as in `2.6.2+1a2b3c4d5`. A comparison of versions ignores what follows the `+`.

## How an update starts

Expo chooses the version when the app's process starts, and background work can keep that process alive for days. So the app restarts itself into an update that waits:

- **Half a minute after it left the screen**, and only from a chat or one of the main lists, which it can open again, with no other page under it. It waits while the app records, transcribes, plays, uploads, downloads or carries out a command of an agent, while a dialog is open, and while something was typed or chosen but not sent. `UpdateStart.kt` sees the windows and their text fields, and `private-updates.ts` the rest. Text in a web page inside a chat is not seen; closing the chat loses it too. A screen that would lose something else holds `beginForegroundHandoff()` while it does. The home screen and the Sound part of the studio are windows of their own: a restart leaves them alone, and the studio shows its new page the next time it opens.
- **When the owner asks** from Settings → Android integration → Updates. If restarting would interrupt work, the app asks again before reloading.

T3Code+ shows one notice for a build shared by Plus and Lite. It appears in the app while T3Code+ is in use and in Android otherwise. Either opens the Updates screen with the release notes and actions for each app. Opening the notice never starts an installation.

## Which version runs

The phone, the web app and the desktop app show their own version in Settings > About. Every app shows the versions of the phones on the Projects page and those of the servers among the environments.

`scripts/lib/build-commit.ts` adds the commit. `scripts/stage-local-server.ts` uses it for the server on the PC. An agent that builds a server in another way sets `APP_VERSION` to the version with its commit, and gives the script that swaps the server the same text.

The version of a server built here carries `-dev.`, as in `0.1.17-dev.20261227.1+1a2b3c4d5`. That part keeps it away from the public releases: such a server refuses the app's own server update, downloads no release by itself, and a phone shows it as up to date. A server named without it takes the next official release over the fork's build.

## Exceptions

- **A page that an agent writes to the phone** (`app:/pages/`, `writePage`) opens at once. It is for trying a page without a release, and a release must not depend on it. A copy of the sound studio opens only while it is newer than the page that came with the app.
- **AI models on the phone** are large, so the feature downloads them when it first needs them. The code names the exact model, so a new one arrives with the code.
- **Thread pages, project pages and artifacts** are data that agents write and the server keeps. Only the code that draws them travels by the routes above.
- **Release scripts** run from the PC's checkout, so the next build uses a change. The watcher reads the routes again for each commit, but its own code only after it is restarted.
- **`skills/`** is text that a person copies into the folder of an agent. Nothing sends it.
