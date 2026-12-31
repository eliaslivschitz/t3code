import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { commitCloudPatch, resolveCloudRepository, takeCloudPatch } from "./cloudRepository.ts";

const setup = Effect.fn("cloudRepositoryTest.setup")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const environment = yield* HostProcess.Environment;
  const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-cloud-repository-" });
  const git = (...args: ReadonlyArray<string>) =>
    spawner.string(ChildProcess.make("git", args, { cwd, env: environment }));
  const write = (name: string, text: string) =>
    fileSystem.writeFileString(path.join(cwd, name), text);
  yield* git("init", "--initial-branch=main");
  yield* git("config", "user.name", "Test");
  yield* git("config", "user.email", "test@example.com");
  yield* git("config", "core.autocrlf", "false");
  yield* write("notes.txt", "one\ntwo\n");
  yield* git("add", "-A");
  yield* git("commit", "-m", "start");
  const base = (yield* git("rev-parse", "HEAD")).trim();
  return { cwd, environment, git, write, base };
});

it.layer(NodeServices.layer)("cloudRepository", (it) => {
  it.effect("stores a returned change on its own branch and refuses a damaged copy", () =>
    Effect.gen(function* () {
      const { cwd, environment, git, write, base } = yield* setup();
      yield* write("notes.txt", "one\nשתיים\n");
      yield* write("added.txt", "new\n");
      yield* git("add", "-A");
      const tree = (yield* git("write-tree")).trim();
      const patch = yield* git("diff", "--cached", "--binary", "--full-index", base);
      yield* git("reset", "--hard", base);
      yield* write("notes.txt", "my own open work\n");

      const answer = takeCloudPatch(
        `I changed two files.\n\n===T3 PATCH base=${base} tree=${tree}===\n${patch}===END T3 PATCH===`,
      );
      assert.equal(answer.text, "I changed two files.");
      const input = {
        cwd,
        environment,
        change: answer.patch!,
        branch: "codex-cloud/test-1",
        subject: "Notes",
        author: "Codex Cloud",
      };
      const damaged = yield* commitCloudPatch({
        ...input,
        change: { ...answer.patch!, patch: answer.patch!.patch.replace("+new", "+nwe") },
      }).pipe(Effect.flip);
      assert.include(damaged.message, "arrived damaged");
      assert.equal((yield* git("branch", "--list", "codex-cloud/*")).trim(), "");

      const stored = yield* commitCloudPatch(input);
      assert.equal(stored.fileCount, 2);
      assert.equal(yield* git("show", "codex-cloud/test-1:notes.txt"), "one\nשתיים\n");
      assert.equal((yield* git("rev-parse", "codex-cloud/test-1^")).trim(), base);
      assert.equal((yield* git("rev-parse", "HEAD")).trim(), base);
      assert.equal(yield* git("status", "--porcelain"), " M notes.txt\n");

      const again = yield* commitCloudPatch(input).pipe(Effect.flip);
      assert.include(again.message, "already exists");
    }),
  );

  it.effect("names only a public GitHub repository at a pushed commit", () =>
    Effect.gen(function* () {
      const { cwd, environment, git, base } = yield* setup();
      const resolveWith = (status: number, started = false) =>
        resolveCloudRepository({ cwd, environment, machine: "Codex Cloud", started }).pipe(
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status }))),
            ),
          ),
        );
      yield* git("remote", "add", "origin", "https://user:token@github.com/owner/project.git");
      assert.include((yield* Effect.flip(resolveWith(200))).message, "only on this computer");

      yield* git("update-ref", "refs/remotes/origin/main", base);
      assert.include((yield* Effect.flip(resolveWith(401))).message, "Nothing was sent");
      assert.deepEqual(yield* resolveWith(200), {
        url: "https://github.com/owner/project",
        commit: base,
        folder: undefined,
        hasUncommittedChanges: false,
      });

      // The machine keeps its own commit, so later local commits must not block the conversation.
      yield* git("commit", "--allow-empty", "-m", "Local only");
      assert.include((yield* Effect.flip(resolveWith(200))).message, "only on this computer");
      assert.include(yield* resolveWith(200, true), { url: "https://github.com/owner/project" });
      assert.include((yield* Effect.flip(resolveWith(401, true))).message, "Nothing was sent");
    }),
  );
});
