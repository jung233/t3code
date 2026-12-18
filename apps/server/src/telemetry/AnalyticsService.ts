import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { TelemetryOwner } from "./Identify.ts";

// Keep the service contract for upstream call sites. All events end here.
export class AnalyticsService extends Context.Service<AnalyticsService, {
  readonly record: (
    event: string,
    properties?: Readonly<Record<string, unknown>>,
    options?: { readonly anonymous?: boolean },
  ) => Effect.Effect<boolean>;
  readonly flush: Effect.Effect<void>;
  readonly recordOwners: (
    owners: ReadonlyArray<TelemetryOwner>, observedBy: "server" | "client",
  ) => Effect.Effect<void>;
}>()("t3/telemetry/AnalyticsService") {}

export const make = Effect.succeed(AnalyticsService.of({
  record: () => Effect.succeed(false),
  flush: Effect.void,
  recordOwners: () => Effect.void,
}));
export const layer = Layer.effect(AnalyticsService, make);
