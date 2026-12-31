import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import { RemoteEnvironmentAuthorization } from "../authorization/service.ts";
import { type RpcSession, RpcSessionFactory } from "../rpc/session.ts";
import { BearerConnectionProfile } from "./catalog.ts";
import { Connectivity } from "./connectivity.ts";
import * as Driver from "./driver.ts";
import { BearerConnectionTarget } from "./model.ts";
import { presentConnectionState } from "./presentation.ts";
import { ConnectionResolver } from "./resolver.ts";
import * as Supervisor from "./supervisor.ts";
import {
  checkTunnel,
  RouteTunnel,
  type TunnelStatus,
  tunnelDialBudget,
  tunnelRetryDelay,
} from "./tunnel.ts";
import { ConnectionWakeups } from "./wakeups.ts";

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
  profile: Option.some(
    new BearerConnectionProfile({
      environmentId: target.environmentId,
      label: target.label,
      connectionId: target.connectionId,
      httpBaseUrl,
      wsBaseUrl,
    }),
  ),
};

function fixture(
  statuses: TunnelStatus[],
  options: {
    readonly prepare?: Effect.Effect<void>;
    readonly opened?: () => Effect.Effect<void>;
    readonly ready?: Effect.Effect<void>;
  } = {},
) {
  const events: string[] = [];
  const stages: string[] = [];
  const driver = Driver.make.pipe(
    Effect.provideService(Connectivity, {
      status: Effect.succeed("online" as const),
      changes: Stream.never,
    }),
    Effect.provideService(ConnectionWakeups, { changes: Stream.never }),
    Effect.provideService(RouteTunnel, (url) =>
      url === httpBaseUrl
        ? Effect.sync(() => {
            const status = statuses.shift() ?? "waiting";
            events.push("ping-" + status);
            return status;
          })
        : undefined,
    ),
    Effect.provideService(ConnectionResolver, {
      prepareForUpdate: () => Effect.die("Unexpected update during connection"),
      prepare: () =>
        Effect.gen(function* () {
          events.push("authorize");
          if (options.prepare) yield* options.prepare;
          return {
            environmentId: target.environmentId,
            label: target.label,
            httpBaseUrl,
            socketUrl: wsBaseUrl + "/ws",
            httpAuthorization: null,
            target,
          };
        }),
    } as ConnectionResolver["Service"]),
    Effect.provideService(RpcSessionFactory, {
      connect: () =>
        Effect.sync(() => {
          events.push("websocket");
          return {
            client: {} as RpcSession["client"],
            subscribeServerConfig: () => Stream.never,
            socketOpened: options.opened?.() ?? Effect.void,
            ready: options.ready ?? Effect.void,
            closed: Effect.never,
            probe: Effect.never,
            initialConfig: Effect.never,
            inboundFrames: Effect.succeed(0),
            awaitingReply: Effect.succeed(false),
            awaitRequest: Effect.never,
          } as RpcSession;
        }),
    }),
    Effect.provideService(
      RemoteEnvironmentAuthorization,
      {} as RemoteEnvironmentAuthorization["Service"],
    ),
    Effect.provideService(HttpClient.HttpClient, {} as HttpClient.HttpClient),
  );
  const connect = Effect.scoped(
    Effect.flatMap(driver, (d) =>
      d.connect(entry, ({ stage }) =>
        Effect.sync(() => {
          stages.push(stage);
        }),
      ),
    ),
  );
  return { connect, driver, events, stages };
}

describe("private route readiness", () => {
  it.effect("accepts LAN and Tailscale reachability while keeping waiting unanswered", () =>
    Effect.gen(function* () {
      expect(yield* checkTunnel(Effect.succeed("local"))).toBe(true);
      expect(yield* checkTunnel(Effect.succeed("ready"))).toBe(true);
      expect(yield* checkTunnel(Effect.succeed("waiting"))).toBe(false);
    }),
  );

  it.effect("gates authorization and rechecks the tunnel before opening the socket", () =>
    Effect.gen(function* () {
      const test = fixture(["waiting", "ready", "waiting", "ready"]);
      const running = yield* Effect.forkChild(test.connect);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(running);
      expect(test.events).toEqual([
        "ping-waiting",
        "ping-ready",
        "authorize",
        "ping-waiting",
        "ping-ready",
        "websocket",
      ]);
    }),
  );

  it.effect("uses LAN readiness through the application handshake", () =>
    Effect.gen(function* () {
      const test = fixture(["waiting", "local", "local"]);
      const running = yield* Effect.forkChild(test.connect);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(running);
      expect(test.events).toEqual([
        "ping-waiting",
        "ping-local",
        "authorize",
        "ping-local",
        "websocket",
      ]);
      expect(test.stages).toEqual([
        "tunnel",
        "local-ready",
        "local-ready",
        "local-opening",
        "local-synchronizing",
      ]);
    }),
  );

  it.effect("rechecks after a local probe reports waiting and uses the newest route status", () =>
    Effect.gen(function* () {
      const test = fixture(["waiting", "local", "waiting", "ready"]);
      const running = yield* Effect.forkChild(test.connect);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(running);
      expect(test.events).toEqual([
        "ping-waiting",
        "ping-local",
        "authorize",
        "ping-waiting",
        "ping-ready",
        "websocket",
      ]);
      expect(test.stages).toEqual([
        "tunnel",
        "local-ready",
        "tunnel",
        "tunnel-ready",
        "tunnel-opening",
        "tunnel-synchronizing",
      ]);
    }),
  );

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
    }),
  );

  it.effect("keeps refused hosts out of T3 and passes ordinary routes through", () =>
    Effect.gen(function* () {
      const denied = fixture(["denied"]);
      const error = yield* Effect.flip(denied.connect);
      expect(error._tag).toBe("ConnectionBlockedError");
      expect(denied.events).toEqual(["ping-denied"]);
      const ordinary = fixture(["bypass"]);
      yield* ordinary.connect;
      expect(ordinary.events).toEqual(["ping-bypass", "authorize", "websocket"]);
    }),
  );

  it.effect(
    "starts the one-second clock after Ping and shares it across auth and the actual upgrade",
    () =>
      Effect.gen(function* () {
        const test = fixture(["waiting", "waiting", "waiting", "ready", "ready"], {
          prepare: Effect.sleep("600 millis"),
          opened: () => Effect.never,
        });
        const running = yield* Effect.forkChild(Effect.flip(test.connect));
        yield* TestClock.adjust("2100 millis");
        expect(test.stages.at(-1)).toBe("tunnel-opening");
        expect(running.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("300 millis");
        expect((yield* Fiber.join(running)).reason).toBe("timeout");
        expect(test.stages).not.toContain("tunnel-synchronizing");
      }),
  );

  it.effect.each(["ready", "local"] as const)(
    "retries four silent handshakes and protects a slow config on the fifth socket (%s)",
    (status) =>
      Effect.scoped(
        Effect.gen(function* () {
          let attempts = 0;
          let canceled = 0;
          const test = fixture(Array<TunnelStatus>(10).fill(status), {
            opened: () =>
              ++attempts <= 4
                ? Effect.never.pipe(
                    Effect.onInterrupt(() =>
                      Effect.sync(() => {
                        canceled++;
                      }),
                    ),
                  )
                : Effect.void,
            ready: Effect.sleep("3 seconds"),
          });
          const driver = yield* test.driver;
          const supervisor = yield* Supervisor.make(entry, { initiallyDesired: true }).pipe(
            Effect.provideService(Driver.ConnectionDriver, driver),
            Effect.provideService(Connectivity, {
              status: Effect.succeed("online" as const),
              changes: Stream.never,
            }),
            Effect.provideService(ConnectionWakeups, { changes: Stream.never }),
          );
          yield* TestClock.adjust("999 millis");
          expect(attempts).toBe(1);
          expect((yield* SubscriptionRef.get(supervisor.state)).stage).toBe(
            status === "local" ? "local-opening" : "tunnel-opening",
          );
          yield* TestClock.adjust("3201 millis");
          expect(attempts).toBe(5);
          expect(canceled).toBe(4);
          const syncing = yield* SubscriptionRef.get(supervisor.state);
          expect(syncing.stage).toBe(
            status === "local" ? "local-synchronizing" : "tunnel-synchronizing",
          );
          expect(presentConnectionState(syncing).tunnel).toBe(
            status === "local" ? "localConnecting" : "syncing",
          );
          yield* TestClock.adjust("3 seconds");
          expect((yield* SubscriptionRef.get(supervisor.state)).phase).toBe("connected");
          expect(test.events.filter((e) => e === "websocket")).toHaveLength(5);
        }),
      ),
  );

  it("keeps independently paired routes and isolates addresses learned from private credentials", () => {
    const route = (id: string, learned: boolean) => ({
      target: new BearerConnectionTarget({ ...target, connectionId: id }),
      profile: Option.some(
        new BearerConnectionProfile({
          connectionId: id,
          label: target.label,
          environmentId: target.environmentId,
          httpBaseUrl: "https://office.example/",
          wsBaseUrl: "wss://office.example/",
          ...(learned ? { learned: true as const } : {}),
        }),
      ),
    });
    const stale = route("learned:computer:https://office.example@private", true);
    const saved = route("office", false);
    const multi = { ...stale, enabled: true, alternateRoutes: [entry, saved] };
    const active = Driver.routesForDial(multi, (r) => r.target === target);
    expect(active.map((r) => r.target)).toEqual([target, saved.target]);
    expect(Driver.routesForDial(multi, () => false)).toHaveLength(3);
  });

  it("shortens only transient application retries on private routes", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(tunnelDialBudget)).toEqual([
      1000, 1000, 1000, 1000, 1000, 4000, 1000,
    ]);
    expect(tunnelRetryDelay("tunnel-opening", { reason: "timeout" }, 4, 5000)).toBe(0);
    expect(tunnelRetryDelay("tunnel-opening", { reason: "transport" }, 1, 1800)).toBe(250);
    expect(tunnelRetryDelay("local-opening", { reason: "timeout" }, 4, 5000)).toBe(0);
    expect(tunnelRetryDelay("local-ready", { reason: "network" }, 6, 60_000)).toBe(1000);
    expect(tunnelRetryDelay("tunnel-ready", { reason: "network" }, 6, 60_000)).toBe(1000);
    expect(tunnelRetryDelay("tunnel-ready", { reason: "network" }, 30, 300_000)).toBe(1000);
    expect(tunnelRetryDelay("tunnel", { reason: "approval-pending" }, 1, 1500)).toBe(1500);
    expect(tunnelRetryDelay("opening", { reason: "network" }, 1, 1500)).toBe(1500);
    expect(tunnelRetryDelay("tunnel-ready", { reason: "network", httpStatus: 429 }, 2, 5000)).toBe(
      5000,
    );
  });
});
