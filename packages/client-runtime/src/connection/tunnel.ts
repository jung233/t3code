import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { msg } from "gt-i18n";
import { translatableDetail } from "../errors/translatable.ts";
import { ConnectionBlockedError, ConnectionTransientError } from "./model.ts";

export type TunnelStatus = "bypass" | "waiting" | "paused" | "login" | "denied" | "local" | "ready";
export type TunnelProbe = (url: string) => Effect.Effect<TunnelStatus> | undefined;
export type TunnelRouteKind = "local" | "ready";
export type TunnelStage = "tunnel" | "tunnel-login" | "tunnel-ready" | "local-ready";

export const isTunnelReachable = (status: TunnelStatus): status is TunnelRouteKind =>
  status === "local" || status === "ready";

export const TUNNEL_DIAL_MS = 1_000;

// Give a high-latency relay an occasional longer attempt after five fast retries.
export const tunnelDialBudget = (attempt: number) =>
  attempt > 0 && attempt % 6 === 0 ? 4 * TUNNEL_DIAL_MS : TUNNEL_DIAL_MS;

export const withinTunnelDial = <A, E, R>(task: Effect.Effect<A, E, R>, budgetMs: number) =>
  task.pipe(
    Effect.timeoutOrElse({
      duration: Math.max(0, budgetMs),
      orElse: () =>
        Effect.fail(
          new ConnectionTransientError({
            reason: "timeout",
            ...translatableDetail(msg("T3 connection timed out after the tunnel opened.")),
          }),
        ),
    }),
  );

export const RouteTunnel = Context.Reference<TunnelProbe>(
  "@t3tools/client-runtime/connection/RouteTunnel",
  { defaultValue: () => () => undefined },
);

export const checkTunnel = (probe: Effect.Effect<TunnelStatus> | undefined) =>
  probe === undefined
    ? Effect.succeed(true)
    : Effect.map(probe, (status) => isTunnelReachable(status) || status === "bypass");

// Keep a single route in discovery. In a multi-route environment let another route answer.
export const awaitTunnel = Effect.fnUntraced(function* (
  probe: Effect.Effect<TunnelStatus>,
  report: (stage: TunnelStage) => Effect.Effect<void>,
  soleRoute: boolean,
  recheck = false,
) {
  let lastStage: TunnelStage | undefined = recheck ? undefined : "tunnel";
  if (lastStage) yield* report(lastStage);
  let delay = 200;
  for (;;) {
    const status = yield* probe;
    if (status === "bypass" && !recheck) return false;
    if (isTunnelReachable(status)) {
      yield* report(status === "local" ? "local-ready" : "tunnel-ready");
      return status;
    }
    if (status === "denied" || status === "bypass") {
      return yield* new ConnectionBlockedError({
        reason: "configuration",
        ...translatableDetail(msg("Enable Embedded Tailscale and approve this host to connect.")),
      });
    }
    const stage = status === "login" ? "tunnel-login" : "tunnel";
    if (stage !== lastStage) yield* report(stage);
    lastStage = stage;
    if (!soleRoute) {
      return yield* new ConnectionTransientError({
        reason: "network",
        ...translatableDetail(msg("Waiting for the Tailscale peer.")),
      });
    }
    yield* Effect.sleep(status === "paused" ? 2_000 : delay);
    delay = Math.min(delay * 2, TUNNEL_DIAL_MS);
  }
});

export function tunnelRetryDelay(
  stage: string | null,
  error: { readonly reason: string; readonly httpStatus?: number },
  failureCount: number,
  normalDelay: number,
) {
  if (
    !(stage?.startsWith("tunnel") || stage?.startsWith("local")) ||
    !["network", "timeout", "transport", "remote-unavailable", "endpoint-unavailable"].includes(
      error.reason,
    ) ||
    (error.httpStatus !== undefined && ![502, 503, 504].includes(error.httpStatus))
  )
    return normalDelay;
  // The handshake deadline already paced this retry.
  if (
    error.reason === "timeout" &&
    (stage === "tunnel-ready" ||
      stage === "tunnel-opening" ||
      stage === "local-ready" ||
      stage === "local-opening")
  ) {
    return 0;
  }
  const limit = Math.min(TUNNEL_DIAL_MS, 250 * 2 ** Math.max(0, failureCount - 1));
  return Math.min(normalDelay, limit);
}
