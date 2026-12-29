import { describe, expect, it } from "vite-plus/test";

import { meshRouteHost, parseMeshRouteInfo } from "./mesh-route-data";

describe("mesh route details", () => {
  it("passes the URL host with its port to the native route lookup", () => {
    expect(meshRouteHost("https://pc.lab.ts.net:4488/path")).toBe("pc.lab.ts.net:4488");
    expect(meshRouteHost("http://phone.local:4488/path")).toBeNull();
    expect(meshRouteHost("desktop.ts.net:443")).toBe("desktop.ts.net");
  });

  it("parses route, latency, pin, and refused address details", () => {
    expect(
      parseMeshRouteInfo(
        JSON.stringify({
          kind: "local",
          ip: "192.168.1.20",
          latencyMs: 14.7,
          addresses: [
            { ip: "192.168.1.20", refused: false },
            { ip: "192.168.1.21", refused: true },
          ],
          pin: "server-key",
        }),
      ),
    ).toEqual({
      kind: "local",
      ip: "192.168.1.20",
      latencyMs: 14.7,
      addresses: [
        { ip: "192.168.1.20", refused: false },
        { ip: "192.168.1.21", refused: true },
      ],
      pin: "server-key",
    });
  });

  it("drops invalid response fields and malformed JSON", () => {
    expect(parseMeshRouteInfo("{")).toBeNull();
    expect(parseMeshRouteInfo(JSON.stringify({ kind: "unknown", latencyMs: Infinity }))).toBeNull();
  });
});
