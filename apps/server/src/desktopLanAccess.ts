// oxlint-disable effecttsgo/node-builtin-import -- The desktop IP gate checks node:http sockets before the first request.
import * as NodeFS from "node:fs";
import type * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodePath from "node:path";

// The desktop's optional direct listener shares the private gateway's per-IP policy.
export function restrictDesktopLan(server: NodeHttp.Server, stateDir: string) {
  const path = NodePath.join(stateDir, "meshdesk-network", "lan-access.json");
  const active = new Map<NodeNet.Socket, string>();
  function load(): Record<string, unknown> | null {
    try {
      const value: unknown = JSON.parse(NodeFS.readFileSync(path, "utf8"));
      return value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : {};
    }
  }
  function refresh() {
    const policy = load();
    for (const [socket, address] of active) {
      if (policy && policy[address] !== true) socket.destroy();
    }
  }
  const unwatch = () => NodeFS.unwatchFile(path, refresh);
  server.prependListener("connection", (socket) => {
    const address = socket.localAddress?.replace(/^::ffff:/iu, "");
    if (!address || !/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/u.test(address)) return;
    const policy = load();
    if (policy && policy[address] !== true) {
      socket.destroy();
      return;
    }
    if (active.size === 0) {
      NodeFS.watchFile(path, { interval: 500, persistent: false }, refresh);
    }
    active.set(socket, address);
    socket.once("close", () => {
      active.delete(socket);
      if (active.size === 0) unwatch();
    });
  });
  server.once("close", unwatch);
}
