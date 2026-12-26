import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { vi } from "vite-plus/test";

const { getPath, openPath } = vi.hoisted(() => ({
  getPath: vi.fn<() => string>(),
  openPath: vi.fn(async (_file: string) => ""),
}));
vi.mock("electron", () => ({ app: { getPath }, shell: { openPath } }));

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { openDocument } from "./openDocument.ts";

it.effect("restricts original documents to this host and opens signed assets as isolated copies", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    getPath.mockReturnValue(stateDir);
    const file = path.join(stateDir, "报告 #2.pdf");
    yield* fs.writeFileString(file, "original");
    yield* fs.writeFileString(path.join(stateDir, "environment-id"), "host\n");
    const executable = path.join(stateDir, "run.exe");
    yield* fs.writeFileString(executable, "other");
    const fetch = vi.fn(async () => new Response("attachment"));
    const run = (source: Parameters<typeof openDocument.handler>[0], sender = 1) =>
      openDocument.handler(source, { sender: { id: sender } }).pipe(
        Effect.provideService(DesktopEnvironment.DesktopEnvironment, {
          path,
          stateDir,
        } as DesktopEnvironment.DesktopEnvironment["Service"]),
        Effect.provideService(ElectronWindow.ElectronWindow, {
          main: Effect.succeedSome({ webContents: { id: 1, session: { fetch } } }),
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
      );
    const local = { kind: "local" as const, environmentId: "host", path: file };
    assert.isFalse(yield* run(local, 2));
    assert.isFalse(yield* run({ ...local, environmentId: "remote" }));
    assert.isFalse(yield* run({ ...local, path: executable }));
    if (process.platform !== "win32") {
      const alias = path.join(stateDir, "alias.docx");
      yield* fs.symlink(executable, alias);
      assert.isFalse(yield* run({ ...local, path: alias }));
    }
    const asset = { kind: "asset" as const, name: "copy.xlsx", url: "https://host/api/assets/token/file" };
    assert.isFalse(yield* run({ ...asset, name: "../copy.xlsx" }));
    assert.isFalse(yield* run({ ...asset, url: "https://host/admin" }));
    assert.strictEqual(fetch.mock.calls.length, 0);
    assert.strictEqual(openPath.mock.calls.length, 0);
    assert.isTrue(yield* run(local));
    assert.strictEqual(openPath.mock.calls[0]![0], yield* fs.realPath(file));
    assert.isTrue(yield* run(asset));
    const copy = openPath.mock.calls[1]![0];
    assert.strictEqual(path.basename(copy), asset.name);
    assert.strictEqual(yield* fs.readFileString(copy), "attachment");
    assert.strictEqual(yield* fs.readFileString(file), "original");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
