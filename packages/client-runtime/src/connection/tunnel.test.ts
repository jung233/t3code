import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import { RemoteEnvironmentAuthorization } from "../authorization/service.ts";
import { type RpcSession, RpcSessionFactory } from "../rpc/session.ts";
import { BearerConnectionProfile } from "./catalog.ts";
import * as Driver from "./driver.ts";
import { BearerConnectionTarget } from "./model.ts";
import { ConnectionResolver } from "./resolver.ts";
import { RouteTunnel, type TunnelStatus, tunnelRetryDelay } from "./tunnel.ts";

const target = new BearerConnectionTarget({
  environmentId: EnvironmentId.make("computer"),
  connectionId: "private",
  label: "PC",
});
const httpBaseUrl = "https://pc.tailnet.ts.net:9443";
const wsBaseUrl = "wss://pc.tailnet.ts.net:9443";
const entry = {
  target,
  enabled: true,
  profile: Option.some(new BearerConnectionProfile({
    environmentId: target.environmentId,
    label: target.label,
    connectionId: target.connectionId,
    httpBaseUrl,
    wsBaseUrl,
  })),
};

function fixture(statuses: TunnelStatus[]) {
  const events: string[] = [];
  const driver = Driver.make.pipe(
    Effect.provideService(RouteTunnel, (url) => url === httpBaseUrl
      ? Effect.sync(() => {
          const status = statuses.shift() ?? "waiting";
          events.push("ping-" + status);
          return status;
        })
      : undefined),
    Effect.provideService(ConnectionResolver, {
      prepare: () => Effect.sync(() => {
        events.push("authorize");
        return {
          environmentId: target.environmentId, label: target.label, httpBaseUrl,
          socketUrl: wsBaseUrl + "/ws", httpAuthorization: null, target,
        };
      }),
    } as ConnectionResolver["Service"]),
    Effect.provideService(RpcSessionFactory, {
      connect: () => Effect.sync(() => {
        events.push("websocket");
        return { ready: Effect.void } as RpcSession;
      }),
    }),
    Effect.provideService(RemoteEnvironmentAuthorization, {} as RemoteEnvironmentAuthorization["Service"]),
    Effect.provideService(HttpClient.HttpClient, {} as HttpClient.HttpClient),
  );
  const connect = Effect.scoped(Effect.flatMap(driver, (d) => d.connect(entry, () => Effect.void)));
  return { connect, events };
}

describe("private route readiness", () => {
  it.effect("gates authorization and rechecks the tunnel before opening the socket", () =>
    Effect.gen(function* () {
      const test = fixture(["waiting", "ready", "waiting", "ready"]);
      const running = yield* Effect.forkChild(test.connect);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(running);
      expect(test.events).toEqual([
        "ping-waiting", "ping-ready", "authorize", "ping-waiting", "ping-ready", "websocket",
      ]);
    }));

  it.effect("stops probing when a connecting environment is closed", () =>
    Effect.gen(function* () {
      const test = fixture(["login", "waiting", "paused"]);
      const running = yield* Effect.forkChild(test.connect);
      yield* TestClock.adjust("1 second");
      yield* Fiber.interrupt(running);
      const stopped = [...test.events];
      yield* TestClock.adjust("1 minute");
      expect(test.events).toEqual(stopped);
      expect(test.events).toEqual(["ping-login", "ping-waiting", "ping-paused"]);
    }));

  it.effect("keeps refused hosts out of T3 and passes ordinary routes through", () =>
    Effect.gen(function* () {
      const denied = fixture(["denied"]);
      const error = yield* Effect.flip(denied.connect);
      expect(error._tag).toBe("ConnectionBlockedError");
      expect(denied.events).toEqual(["ping-denied"]);
      const ordinary = fixture(["bypass"]);
      yield* ordinary.connect;
      expect(ordinary.events).toEqual(["ping-bypass", "authorize", "websocket"]);
    }));

  it("shortens only transient application retries on private routes", () => {
    expect(tunnelRetryDelay("tunnel-opening", { reason: "transport" }, 1, 1800)).toBe(250);
    expect(tunnelRetryDelay("tunnel-ready", { reason: "network" }, 6, 60_000)).toBe(2000);
    expect(tunnelRetryDelay("tunnel", { reason: "approval-pending" }, 1, 1500)).toBe(1500);
    expect(tunnelRetryDelay("opening", { reason: "network" }, 1, 1500)).toBe(1500);
    expect(tunnelRetryDelay("tunnel-ready", { reason: "network", httpStatus: 429 }, 2, 5000)).toBe(5000);
  });
});
