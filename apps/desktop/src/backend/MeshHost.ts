import { spawn, type ChildProcessByStdio } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { safeStorage, shell } from "electron";
import * as Schema from "effect/Schema";
import { MeshStatus, type MeshCommand } from "@t3tools/contracts/ipc";

type Child = ChildProcessByStdio<Writable, Readable, null>;
const off: MeshStatus = { enabled: false, phase: "off", peers: [] };
let state: MeshStatus = { ...off, phase: "unavailable" };
let config: { dir: string; exe: string; url: string; flag: string } | undefined;
let child: Child | undefined;
let queue: Promise<unknown> = Promise.resolve();

function isPrivateIPv4(ip: string) {
  const match = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/u.exec(
    ip,
  );
  if (!match) return false;
  const first = Number(match[1]);
  const second = Number(match[2]);
  const octets = match.slice(1).map(Number);
  if (octets.some((octet) => octet > 255)) return false;
  return (
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168)
  );
}

export function enabled() {
  return state.enabled;
}

function start(system = false) {
  if (!config || child) return;
  mkdirSync(config.dir, { recursive: true, mode: 0o700 });
  if (!safeStorage.isEncryptionAvailable())
    throw new Error("Unlock Windows credential storage to continue.");
  const keyPath = join(config.dir, system ? "system.key" : "network.key");
  if (!existsSync(keyPath)) {
    writeFileSync(keyPath, safeStorage.encryptString(randomBytes(32).toString("base64")), {
      flag: "wx",
      mode: 0o600,
    });
  }
  const key = safeStorage.decryptString(readFileSync(keyPath));
  writeFileSync(config.flag, system ? "system" : "1", { mode: 0o600 });
  state = { enabled: true, system, phase: "starting", peers: [] };
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(systemroot|windir|temp|tmp|localappdata|appdata|userprofile|programdata|homedrive|homepath|path)$/iu.test(
        k,
      ),
    ),
  );
  const proc = spawn(
    config.exe,
    ["--state", config.dir, "--upstream", config.url, ...(system ? ["--system"] : [])],
    {
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
      env,
    },
  );
  child = proc;
  function failed() {
    if (child !== proc) return;
    child = undefined;
    state = {
      ...state,
      phase: "error",
      error: state.error ?? "The private link stopped. Retry to reconnect.",
      ...(state.lan && { lan: state.lan.map((address) => ({ ...address, listening: false })) }),
      peers: [],
    };
  }
  proc.once("error", failed);
  proc.once("exit", failed);
  proc.stdin.on("error", () => {
    if (child === proc) proc.kill();
  });
  proc.stdin.write(key + "\n");
  const lines = createInterface({ input: proc.stdout });
  lines.on("line", (line) => {
    if (child !== proc) return;
    try {
      const reply = Schema.decodeUnknownSync(MeshStatus)({
        ...JSON.parse(line),
        enabled: true,
        system,
      });
      if (
        reply.url &&
        !/^https:\/\/[a-z0-9.-]+\.ts\.net$/u.test(reply.url) &&
        !/^http:\/\/[a-z2-7]{52}\.n[0-9a-f]{24}\.t3mesh\.invalid$/u.test(reply.url)
      )
        throw new Error();
      state = reply;
    } catch {
      proc.kill();
    }
  });
}

export function initialize(
  stateDir: string,
  resources: string,
  port: number,
  systemServe: boolean,
) {
  const dir = join(stateDir, "meshdesk-network");
  const exe = join(resources, "mesh-host.exe");
  if (!existsSync(exe) || !Number.isInteger(port) || port <= 0) return;
  config = { dir, exe, url: `http://127.0.0.1:${port}`, flag: join(dir, "enabled") };
  state = off;
  if (!systemServe && existsSync(config.flag)) {
    try {
      start(readFileSync(config.flag, "utf8").trim() === "system");
    } catch {
      state = { ...off, phase: "error", error: "Check the private network state folder." };
    }
  }
}

async function stop(logout: boolean) {
  const proc = child;
  child = undefined;
  state = off;
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => proc.kill(), logout ? 7500 : 2500);
    proc.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
    proc.stdin.end(JSON.stringify({ action: logout ? "logout" : "stop" }) + "\n");
  });
}

export async function shutdown() {
  await queue;
  config = undefined;
  await stop(false);
}

async function execute(input: MeshCommand, systemServe: boolean): Promise<MeshStatus> {
  if (!config) return state;
  switch (input.action) {
    case "status":
      return state;
    case "enable":
    case "reuse":
      if (systemServe) throw new Error("Turn off system Tailscale HTTPS first.");
      if (state.enabled && Boolean(state.system) !== (input.action === "reuse")) {
        throw new Error("Turn off the active Tailscale mode before switching.");
      }
      if (state.phase === "error") await stop(false);
      start(input.action === "reuse");
      break;
    case "disable":
    case "logout": {
      const system = state.system === true;
      rmSync(config.flag, { force: true });
      await stop(input.action === "logout" && !system);
      if (input.action === "logout") {
        rmSync(join(config.dir, system ? "system" : "node"), { recursive: true, force: true });
        rmSync(join(config.dir, system ? "system.key" : "network.key"), { force: true });
      }
      break;
    }
    case "login": {
      if (state.loginUrl) {
        const url = new URL(state.loginUrl);
        if (url.origin === "https://login.tailscale.com") await shell.openExternal(url.href);
      }
      break;
    }
    case "allow-lan":
    case "deny-lan":
      if (
        !input.id ||
        !isPrivateIPv4(input.id) ||
        !state.lan?.some((address) => address.ip === input.id)
      ) {
        return state;
      }
      child?.stdin.write(JSON.stringify(input) + "\n");
      break;
    default:
      if (!input.id || !state.peers.some((peer) => peer.id === input.id)) return state;
      child?.stdin.write(JSON.stringify(input) + "\n");
  }
  return state;
}

export function command(input: MeshCommand, systemServe: boolean) {
  const next = queue.then(() => execute(input, systemServe));
  queue = next.catch(() => undefined);
  return next;
}
