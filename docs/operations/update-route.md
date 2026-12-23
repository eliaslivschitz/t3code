# How an update reaches each device (fork only)

A feature has no update route of its own. Each of its files has one, and it follows from the kind of file. Nobody picks a route in a conversation, and one release can use several of them.

Ask the code which way a file goes:

```sh
vp run update-route camera         # every file with "camera" in its path
vp run update-route --since main   # everything a branch changes
```

`scripts/lib/update-route.ts` answers. The release planner, its watcher and the `reaches:` line of `vp run check:changed` use the same answer.

## Routes

| Kind of file                                                                       | Reaches the device in                 | Built by                                                                                   | The owner                                  |
| ---------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------ |
| Kotlin, C++, the Android manifest, native dependencies, files packed into the APK  | a new APK of T3Code+, T3 Lite or both | the [watcher](./03_release.md#main-watcher) on the PC, for each commit on its local `main` | taps Install                               |
| Screens, shared TypeScript, and the pages and pictures that the JavaScript carries | a signed `.t3update`                  | the same watcher                                                                           | nothing, it runs after the next cold start |
| The server, and the web app it carries                                             | a new server on the VPS and on the PC | an agent on each machine ([server updates](../internals/07_server-updates.md))             | agrees to the swap                         |
| The Windows app                                                                    | an installer                          | an agent on the PC                                                                         | nothing                                    |

A push to GitHub or a commit on another machine builds nothing for the phone. The work has to land on the PC's local `main`.

## Rules

- **The build is measured, not guessed from file names.** Each release measures the fingerprint of the native inputs that `apps/mobile/fingerprint.config.js` names. The fingerprint of the installed app means a `.t3update`. Another one means an APK, and the release says which native files changed. The rules in `update-route.ts` only leave out files that cannot reach a phone, and tell people what to expect. A native file that the config leaves out also means an APK, and the release names it: add it to the config.
- **Nothing new, nothing sent.** The newest release of an app decides whether a commit brings it anything, even while that release waits on the phone. So a waiting APK is not built again, and a commit that undoes an update is sent. An update that packs to the same content is left out too. A release that the phone cannot get any more, because its file is lost or another native part is installed by now, holds nothing back. One that the phone refused has raised an alert. The next commit that changes the app sends its content again.
- **A release that cannot be measured or packed fails.** It goes the way of every failed build and never turns into an APK. The other app still goes out, and the next attempt does not build it again, also not after the runner was killed.
- **T3 Lite never holds back T3Code+.** Both come from the same commit, T3Code+ first, and each is offered as soon as its own file is ready.
- **The newest release wins**, whatever its kind. An older one that is still waiting is withdrawn.
- **A part never runs in an app that is too old for it.** A `.t3update` loads only on the fingerprint it was built for. A page belongs in the JavaScript bundle beside the code that opens it, so the two cannot differ and a new page is not an APK. The sound studio and the voice timeline are still packed into the APK.

## Exceptions

- **A page that an agent writes to the phone** (`app:/pages/`, `writePage`) opens at once. It is for trying a page without a release, and a release must not depend on it. A copy of the sound studio opens only while it is newer than the packed page.
- **AI models on the phone** are large, so the feature downloads them when it first needs them. The code names the exact model, so a new one arrives with the code.
- **Thread pages, project pages and artifacts** are data that agents write and the server keeps. Only the code that draws them travels by the routes above.
- **Release scripts** run from the PC's checkout, so the next build uses a change. The watcher reads the routes again for each commit, but its own code only after it is restarted.
- **`skills/`** is text that a person copies into the folder of an agent. Nothing sends it.
