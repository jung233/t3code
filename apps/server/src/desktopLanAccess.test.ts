// oxlint-disable effecttsgo/node-builtin-import -- The desktop IP gate checks node:http sockets before the first request.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { restrictDesktopLan } from "./desktopLanAccess.ts";

it("applies the desktop IP selection to new and open direct sockets", async () => {
  const state = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "desktop-lan-"));
  const folder = NodePath.join(state, "meshdesk-network");
  const file = NodePath.join(folder, "lan-access.json");
  NodeFS.mkdirSync(folder);
  const server = NodeHttp.createServer();
  server.removeAllListeners("connection");
  restrictDesktopLan(server, state);
  const sockets: NodeNet.Socket[] = [];
  const connect = (ip: string) => {
    const socket = new NodeNet.Socket();
    Object.defineProperty(socket, "localAddress", { value: ip });
    sockets.push(socket);
    server.emit("connection", socket);
    return socket;
  };
  try {
    const live = connect("192.168.2.4");
    expect(live.destroyed).toBe(false);
    NodeFS.writeFileSync(file, JSON.stringify({ "10.0.0.9": true }));
    expect(connect("::ffff:192.168.2.4").destroyed).toBe(true);
    expect(connect("172.20.1.9").destroyed).toBe(true);
    expect(connect("10.0.0.9").destroyed).toBe(false);
    expect(connect("127.0.0.1").destroyed).toBe(false);
    await vi.waitFor(() => expect(live.destroyed).toBe(true), { timeout: 3500 });
    NodeFS.writeFileSync(file, "{");
    expect(connect("10.0.0.9").destroyed).toBe(true);
  } finally {
    for (const socket of sockets) socket.destroy();
    server.emit("close");
    NodeFS.rmSync(state, { recursive: true, force: true });
  }
});
