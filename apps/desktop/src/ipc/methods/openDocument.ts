import { systemDocumentMimeType } from "@t3tools/shared/fileLinks";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { Session } from "electron";

import * as DesktopAppIdentity from "../../app/DesktopAppIdentity.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { OPEN_DOCUMENT_CHANNEL } from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";
import { getHostEnvironmentId } from "./localEnvironment.ts";

const MAX_DOCUMENT_BYTES = 256 * 1024 * 1024;
const CACHE_LIFETIME_MS = 24 * 60 * 60 * 1000;

const removeCopy = Effect.fn("desktop.openDocument.removeCopy")(function* (
  directory: string,
  file: string,
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.chmod(file, 0o600).pipe(Effect.ignore);
  yield* fs.remove(file, { force: true }).pipe(Effect.ignore);
  yield* fs.remove(directory).pipe(Effect.ignore);
});

const clearOldCopies = Effect.fn("desktop.openDocument.clearOldCopies")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const { path } = yield* DesktopEnvironment.DesktopEnvironment;
  const cutoff = (yield* Clock.currentTimeMillis) - CACHE_LIFETIME_MS;
  const expired = (info: FileSystem.File.Info) =>
    Option.isSome(info.mtime) && info.mtime.value.getTime() < cutoff;
  for (const entry of yield* fs.readDirectoryEntries(root)) {
    if (entry.type !== "Directory" || !/^copy-[a-z0-9]{6}$/i.test(entry.name)) continue;
    const directory = path.join(root, entry.name);
    if (!expired(yield* fs.stat(directory))) continue;
    const files = yield* fs.readDirectoryEntries(directory);
    const copy = files[0];
    if (files.length !== 1 || copy?.type !== "File" || !systemDocumentMimeType(copy.name)) continue;
    const file = path.join(directory, copy.name);
    const info = yield* fs.stat(file);
    if (expired(info) && (info.mode & 0o200) === 0) yield* removeCopy(directory, file);
  }
});

class DocumentDownloadError extends Schema.TaggedError<DocumentDownloadError>()(
  "DocumentDownloadError",
  { reason: Schema.Literals(["fetch", "size"]) },
) {}

const download = Effect.fn("desktop.openDocument.download")(function* (
  session: Session,
  url: string,
  file: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const request = yield* Effect.acquireRelease(
    Effect.sync(() => new AbortController()),
    (controller) => Effect.sync(() => controller.abort()),
  );
  // Signed URLs stay in T3. The viewer receives only a local file.
  const failed = () => new DocumentDownloadError({ reason: "fetch" });
  const response = yield* Effect.tryPromise({
    try: () =>
      session.fetch(url, {
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(90_000)]),
      }),
    catch: failed,
  });
  const body = response.body;
  if (response.status !== 200 || !body) return yield* failed();
  if (Number(response.headers.get("content-length")) > MAX_DOCUMENT_BYTES) {
    return yield* new DocumentDownloadError({ reason: "size" });
  }
  const handle = yield* fs.open(file, { flag: "wx", mode: 0o600 });
  let size = 0;
  yield* Stream.fromReadableStream({ evaluate: () => body, onError: failed }).pipe(
    Stream.runForEach((chunk) =>
      Effect.gen(function* () {
        size += chunk.byteLength;
        if (size > MAX_DOCUMENT_BYTES) return yield* new DocumentDownloadError({ reason: "size" });
        yield* handle.writeAll(chunk);
      }),
    ),
  );
}, Effect.scoped);

const openAsset = Effect.fn("desktop.openDocument.openAsset")(function* (
  session: Session,
  name: string,
  url: string,
) {
  const source = URL.parse(url);
  if (
    !source ||
    !/^https?:$/.test(source.protocol) ||
    source.username ||
    source.password ||
    !source.pathname.startsWith("/api/assets/") ||
    !systemDocumentMimeType(name) ||
    /[\\/:]/.test(name) ||
    /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)
  )
    return false;

  const { path, platform } = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const shell = yield* ElectronShell.ElectronShell;
  const userData = yield* (yield* DesktopAppIdentity.DesktopAppIdentity).resolveUserDataPath;
  const root = path.join(userData, "DocumentCache");
  yield* fs.makeDirectory(root, { recursive: true, mode: 0o700 });
  yield* clearOldCopies(root).pipe(Effect.ignore);
  return yield* Effect.acquireUseRelease(
    fs.makeTempDirectory({ directory: root, prefix: "copy-" }),
    (directory) =>
      Effect.gen(function* () {
        const file = path.join(directory, name);
        yield* download(session, source.href, file);
        if (platform === "win32") {
          yield* fs.writeFileString(file + ":Zone.Identifier", "[ZoneTransfer]\r\nZoneId=3\r\n");
        }
        yield* fs.chmod(file, 0o400);
        return yield* shell.openPath(file);
      }),
    (directory, exit) =>
      Exit.isSuccess(exit) && exit.value
        ? Effect.void
        : removeCopy(directory, path.join(directory, name)),
  );
});

export const openDocument = makeIpcMethod({
  channel: OPEN_DOCUMENT_CHANNEL,
  payload: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("local"),
      environmentId: Schema.String,
      path: Schema.String,
    }),
    Schema.Struct({ kind: Schema.Literal("asset"), name: Schema.String, url: Schema.String }),
  ]),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.openDocument")(
    function* (input, event) {
      if (!event) return false;
      const window = yield* (yield* ElectronWindow.ElectronWindow).main;
      if (Option.isNone(window) || window.value.webContents.id !== event.sender.id) return false;
      if (input.kind === "asset") {
        return yield* openAsset(window.value.webContents.session, input.name, input.url);
      }
      const { path } = yield* DesktopEnvironment.DesktopEnvironment;
      if (!path.isAbsolute(input.path) || !systemDocumentMimeType(input.path)) return false;
      if (input.environmentId !== (yield* getHostEnvironmentId.handler(undefined))) return false;
      const fs = yield* FileSystem.FileSystem;
      const file = yield* fs.realPath(input.path);
      if (!systemDocumentMimeType(file) || (yield* fs.stat(file)).type !== "File") return false;
      return yield* (yield* ElectronShell.ElectronShell).openPath(file);
    },
    Effect.orElseSucceed(() => false),
  ),
});
