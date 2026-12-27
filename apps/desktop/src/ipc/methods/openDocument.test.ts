import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as DesktopAppIdentity from "../../app/DesktopAppIdentity.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { openDocument } from "./openDocument.ts";

const asset = {
  kind: "asset" as const,
  name: "copy.xlsx",
  url: "https://host/api/assets/token/file",
};

const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const stateDir = yield* fs.makeTempDirectoryScoped();
  const cache = path.join(stateDir, "DocumentCache");
  const fetch = vi.fn(async (_url: string, _options: RequestInit) => new Response("attachment"));
  const openPath = vi.fn((_file: string) => Effect.succeed(true));
  const run = (source: Parameters<typeof openDocument.handler>[0], sender = 1) =>
    openDocument.handler(source, { sender: { id: sender } }).pipe(
      Effect.provideService(DesktopEnvironment.DesktopEnvironment, {
        path,
        stateDir,
        platform,
      } as DesktopEnvironment.DesktopEnvironment["Service"]),
      Effect.provideService(DesktopAppIdentity.DesktopAppIdentity, {
        resolveUserDataPath: Effect.succeed(stateDir),
        configure: Effect.void,
      }),
      Effect.provideService(ElectronShell.ElectronShell, { ...ElectronShell.make, openPath }),
      Effect.provideService(ElectronWindow.ElectronWindow, {
        main: Effect.succeedSome({ webContents: { id: 1, session: { fetch } } }),
      } as unknown as ElectronWindow.ElectronWindow["Service"]),
    );
  return { fs, path, platform, stateDir, cache, fetch, openPath, run };
});

it.effect(
  "restricts original documents to this host and opens signed assets as isolated copies",
  () =>
    Effect.gen(function* () {
      const { fs, path, platform, stateDir, fetch, openPath, run } = yield* setup;
      const file = path.join(stateDir, "报告 #2.pdf");
      yield* fs.writeFileString(file, "original");
      yield* fs.writeFileString(path.join(stateDir, "environment-id"), "host\n");
      const executable = path.join(stateDir, "run.exe");
      yield* fs.writeFileString(executable, "other");
      const local = { kind: "local" as const, environmentId: "host", path: file };
      assert.isFalse(yield* run(local, 2));
      assert.isFalse(yield* run({ ...local, environmentId: "remote" }));
      assert.isFalse(yield* run({ ...local, path: executable }));
      assert.isFalse(yield* run({ ...local, path: "relative.pdf" }));
      if (platform !== "win32") {
        const alias = path.join(stateDir, "alias.docx");
        yield* fs.symlink(executable, alias);
        assert.isFalse(yield* run({ ...local, path: alias }));
      }
      assert.isFalse(yield* run({ ...asset, name: "../copy.xlsx" }));
      assert.isFalse(yield* run({ ...asset, name: "copy:stream.xlsx" }));
      assert.isFalse(yield* run({ ...asset, url: "https://host/admin" }));
      assert.isFalse(yield* run({ ...asset, url: "https://user@host/api/assets/file" }));
      assert.strictEqual(fetch.mock.calls.length, 0);
      assert.strictEqual(openPath.mock.calls.length, 0);
      assert.isTrue(yield* run(local));
      assert.strictEqual(openPath.mock.calls[0]![0], yield* fs.realPath(file));
      assert.isTrue(yield* run(asset));
      const copy = openPath.mock.calls[1]![0];
      assert.strictEqual(path.basename(copy), asset.name);
      assert.strictEqual(yield* fs.readFileString(copy), "attachment");
      assert.strictEqual((yield* fs.stat(copy)).mode & 0o200, 0);
      if (platform === "win32") {
        assert.include(yield* fs.readFileString(copy + ":Zone.Identifier"), "ZoneId=3");
      }
      assert.strictEqual(yield* fs.readFileString(file), "original");
      const [url, options] = fetch.mock.calls[0]!;
      assert.strictEqual(url, asset.url);
      assert.strictEqual(options.credentials, "omit");
      assert.strictEqual(options.redirect, "error");
      assert.isTrue(options.signal?.aborted);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("removes incomplete and rejected copies before returning to the renderer", () =>
  Effect.gen(function* () {
    const { fs, cache, fetch, openPath, run } = yield* setup;
    fetch.mockRejectedValueOnce(new Error("offline"));
    fetch.mockResolvedValueOnce(new Response("missing", { status: 404 }));
    fetch.mockResolvedValueOnce(
      new Response("too large", { headers: { "content-length": "268435457" } }),
    );
    for (let attempt = 0; attempt < 3; attempt++) {
      assert.isFalse(yield* run(asset));
      assert.deepStrictEqual(yield* fs.readDirectory(cache), []);
    }
    assert.strictEqual(openPath.mock.calls.length, 0);
    openPath.mockReturnValueOnce(Effect.succeed(false));
    assert.isFalse(yield* run(asset));
    assert.deepStrictEqual(yield* fs.readDirectory(cache), []);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("expires only old read-only document copies", () =>
  Effect.gen(function* () {
    const { fs, path, cache, run } = yield* setup;
    const old = 1;
    yield* TestClock.adjust("2 days");
    for (const id of ["123456", "123457", "123458"]) {
      const dir = path.join(cache, "copy-" + id);
      yield* fs.makeDirectory(dir, { recursive: true });
      const file = path.join(dir, "old.xlsx");
      yield* fs.writeFileString(file, "data");
      yield* fs.utimes(file, old, old);
      if (id !== "123457") yield* fs.chmod(file, 0o400);
      if (id === "123458") yield* fs.writeFileString(path.join(dir, "notes.txt"), "notes");
      yield* fs.utimes(dir, old, old);
    }
    assert.isTrue(yield* run(asset));
    assert.isFalse(yield* fs.exists(path.join(cache, "copy-123456")));
    assert.isTrue(yield* fs.exists(path.join(cache, "copy-123457", "old.xlsx")));
    assert.isTrue(yield* fs.exists(path.join(cache, "copy-123458", "old.xlsx")));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
