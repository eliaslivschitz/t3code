import { expect, it, vi } from "vite-plus/test";

import { createKeptRecordings } from "./keptRecordings.ts";

it("shows a recording that the app never got to finish, and deletes its file only once used", () => {
  let stored: string | null = null;
  const storage = {
    read: () => stored,
    write: (value: string) => void (stored = value),
    deleteFile: vi.fn(),
  };
  const first = createKeptRecordings(storage);
  const entry = { ownerKey: "thread", label: "Fix", startedAt: 1 };
  first.begin({ ...entry, id: "a", uri: "file:///a.aac" });
  first.begin({ ...entry, id: "b", uri: "file:///b.aac" });
  expect(first.list()).toEqual([]);
  first.keep("b", 2_000);
  expect(first.list()).toMatchObject([{ id: "b", fromMillis: 2_000 }]);

  const reopened = createKeptRecordings(storage);
  expect(reopened.list().map(({ id }) => id)).toEqual(["a", "b"]);
  reopened.use("a");
  expect(reopened.list().map(({ id }) => id)).toEqual(["b"]);
  expect(storage.deleteFile).not.toHaveBeenCalled();
  reopened.drop("a");
  expect(storage.deleteFile).toHaveBeenCalledWith("file:///a.aac");
  expect(
    createKeptRecordings(storage)
      .list()
      .map(({ id }) => id),
  ).toEqual(["b"]);
});

it("hides the recordings of a signed-out account from the next one, and brings them back", () => {
  let stored: string | null = null;
  const storage = {
    read: () => stored,
    write: (value: string) => void (stored = value),
    deleteFile: vi.fn(),
  };
  const first = createKeptRecordings(storage);
  for (const ownerKey of ["cloud:thread", "home:thread"]) {
    first.begin({ id: ownerKey, ownerKey, label: null, startedAt: 1, uri: `${ownerKey}.aac` });
    first.keep(ownerKey);
  }
  first.signOut("a", (ownerKey) => ownerKey.startsWith("cloud:"));
  const reopened = createKeptRecordings(storage);
  reopened.signIn("b");
  expect(reopened.list().map(({ id }) => id)).toEqual(["home:thread"]);
  reopened.signIn("a");
  expect(reopened.list().map(({ id }) => id)).toEqual(["cloud:thread", "home:thread"]);
  expect(storage.deleteFile).not.toHaveBeenCalled();
});
