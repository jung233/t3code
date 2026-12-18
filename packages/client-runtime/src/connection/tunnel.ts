import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { msg } from "gt-i18n";
import { translatableDetail } from "../errors/translatable.ts";
import { ConnectionBlockedError, ConnectionTransientError } from "./model.ts";

export type TunnelStatus = "bypass" | "waiting" | "paused" | "login" | "denied" | "ready";
export type TunnelProbe = (url: string) => Effect.Effect<TunnelStatus> | undefined;
export type TunnelStage = "tunnel" | "tunnel-login" | "tunnel-ready";

export const RouteTunnel = Context.Reference<TunnelProbe>(
  "@t3tools/client-runtime/connection/RouteTunnel",
  { defaultValue: () => () => undefined },
);

export const checkTunnel = (probe: Effect.Effect<TunnelStatus> | undefined) =>
  probe === undefined
    ? Effect.succeed(true)
    : Effect.map(probe, (status) => status === "ready" || status === "bypass");

// Keep a single route in discovery. In a multi-route environment let another route answer.
export const awaitTunnel = Effect.fnUntraced(function* (
  probe: Effect.Effect<TunnelStatus>,
  report: (stage: TunnelStage) => Effect.Effect<void>,
  soleRoute: boolean,
  recheck = false,
) {
  if (!recheck) yield* report("tunnel");
  let delay = 200;
  for (;;) {
    const status = yield* probe;
    if (status === "bypass" && !recheck) return false;
    if (status === "ready") {
      yield* report("tunnel-ready");
      return true;
    }
    if (status === "denied" || status === "bypass") {
      return yield* new ConnectionBlockedError({
        reason: "configuration",
        ...translatableDetail(msg("Enable Embedded Tailscale and approve this host to connect.")),
      });
    }
    yield* report(status === "login" ? "tunnel-login" : "tunnel");
    if (!soleRoute) {
      return yield* new ConnectionTransientError({
        reason: "network",
        ...translatableDetail(msg("Waiting for the Tailscale peer.")),
      });
    }
    yield* Effect.sleep(status === "paused" ? 2_000 : delay);
    delay = Math.min(delay * 2, 3_000);
  }
});

export function tunnelRetryDelay(
  stage: string | null,
  error: { readonly reason: string; readonly httpStatus?: number },
  failureCount: number,
  normalDelay: number,
) {
  if (
    !stage?.startsWith("tunnel") ||
    !["network", "timeout", "transport", "remote-unavailable", "endpoint-unavailable"].includes(error.reason) ||
    (error.httpStatus !== undefined && ![502, 503, 504].includes(error.httpStatus))
  ) return normalDelay;
  const limit = failureCount > 12 ? 8_000 : Math.min(2_000, 250 * 2 ** Math.max(0, failureCount - 1));
  return Math.min(normalDelay, limit);
}
