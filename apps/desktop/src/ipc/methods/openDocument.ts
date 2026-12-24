import { systemDocumentMimeType } from "@t3tools/shared/fileLinks";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { app, shell, type Session } from "electron";
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import * as path from "node:path";

import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { OPEN_DOCUMENT_CHANNEL } from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";
import { getHostEnvironmentId } from "./localEnvironment.ts";

const MAX_DOCUMENT_BYTES = 256 * 1024 * 1024;
const CACHE_LIFETIME_MS = 24 * 60 * 60 * 1000;

async function clearOldCopies(root: string) {
  const cutoff = Date.now() - CACHE_LIFETIME_MS;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^copy-[a-z0-9]{6}$/i.test(entry.name)) continue;
    const directory = path.join(root, entry.name);
    if ((await stat(directory)).mtimeMs >= cutoff) continue;
    const files = await readdir(directory, { withFileTypes: true });
    const copy = files[0];
    if (files.length !== 1 || !copy?.isFile() || !systemDocumentMimeType(copy.name)) continue;
    const file = path.join(directory, copy.name);
    const info = await stat(file);
    if (info.mtimeMs >= cutoff || (info.mode & 0o200) !== 0) continue;
    await chmod(file, 0o600);
    await unlink(file);
    await rmdir(directory);
  }
}

async function openAsset(session: Session, name: string, url: string) {
  const source = URL.parse(url);
  if (
    !source ||
    !/^https?:$/.test(source.protocol) ||
    source.username ||
    source.password ||
    !source.pathname.startsWith("/api/assets/") ||
    !systemDocumentMimeType(name) ||
    /[\\/]/.test(name) ||
    /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)
  ) {
    return false;
  }

  const root = path.join(app.getPath("userData"), "DocumentCache");
  await mkdir(root, { recursive: true, mode: 0o700 });
  void clearOldCopies(root).catch(() => undefined);
  const directory = await mkdtemp(path.join(root, "copy-"));
  const file = path.join(directory, name);
  const abort = new AbortController();
  let opened = false;
  try {
    // Signed URLs stay in T3. The viewer receives only a local file.
    const response = await session.fetch(source.href, {
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(90_000)]),
    });
    if (response.status !== 200 || !response.body) return false;
    if (Number(response.headers.get("content-length")) > MAX_DOCUMENT_BYTES) return false;
    const handle = await open(file, "wx", 0o600);
    try {
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > MAX_DOCUMENT_BYTES) return false;
        await handle.writeFile(chunk);
      }
    } finally {
      await handle.close();
    }
    if (process.platform === "win32") {
      await writeFile(file + ":Zone.Identifier", "[ZoneTransfer]\r\nZoneId=3\r\n");
    }
    await chmod(file, 0o400);
    opened = (await shell.openPath(file)) === "";
    return opened;
  } finally {
    abort.abort();
    if (!opened) {
      await chmod(file, 0o600).catch(() => undefined);
      await unlink(file).catch(() => undefined);
      await rmdir(directory).catch(() => undefined);
    }
  }
}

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
  handler: Effect.fn("desktop.ipc.openDocument")(function* (input, event) {
    if (!event) return false;
    const window = yield* (yield* ElectronWindow.ElectronWindow).main;
    if (Option.isNone(window) || window.value.webContents.id !== event.sender.id) return false;
    if (input.kind === "asset") {
      const session = window.value.webContents.session;
      return yield* Effect.promise(() =>
        openAsset(session, input.name, input.url).catch(() => false),
      );
    }
    if (!path.isAbsolute(input.path) || !systemDocumentMimeType(input.path)) return false;
    if (input.environmentId !== (yield* getHostEnvironmentId.handler(undefined))) return false;
    return yield* Effect.promise(async () => {
      try {
        const file = await realpath(input.path);
        if (!systemDocumentMimeType(file) || !(await stat(file)).isFile()) return false;
        return (await shell.openPath(file)) === "";
      } catch {
        return false;
      }
    });
  }),
});
