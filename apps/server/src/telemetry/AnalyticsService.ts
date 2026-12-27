import {
  type ServerSetTelemetryTierInput,
  type ServerTelemetryStatus,
  TelemetryLockedError,
} from "@t3tools/contracts/server";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { TelemetryOwner } from "./Identify.ts";

const status = {
  effectiveTier: "off",
  configuredTier: "off",
  lockedBy: "managed_policy",
  lockDetail: "raymond-branch",
} as const satisfies ServerTelemetryStatus;

export interface AnalyticsErrorReport {
  readonly runtime: "server" | "web" | "desktop";
  readonly source: string;
  readonly errorTag: string;
  readonly appFrames?: ReadonlyArray<string> | undefined;
  readonly provider?: string | undefined;
  readonly rawModel?: string | undefined;
}

export class AnalyticsService extends Context.Service<AnalyticsService, {
  readonly status: Effect.Effect<ServerTelemetryStatus>;
  readonly statusChanges: Stream.Stream<ServerTelemetryStatus>;
  readonly setTier: (
    input: ServerSetTelemetryTierInput,
  ) => Effect.Effect<ServerTelemetryStatus, TelemetryLockedError>;
  readonly recordError: (report: AnalyticsErrorReport) => Effect.Effect<boolean>;
  readonly record: (
    event: string,
    properties?: Readonly<Record<string, unknown>>,
    options?: { readonly anonymous?: boolean },
  ) => Effect.Effect<boolean>;
  readonly flush: Effect.Effect<void>;
  readonly recordOwners: (
    owners: ReadonlyArray<TelemetryOwner>, observedBy: "server" | "client",
  ) => Effect.Effect<void>;
  readonly watchOwners: (
    owners: ReadonlyArray<TelemetryOwner>, observedBy: "server" | "client",
  ) => Effect.Effect<void>;
}>()("t3/telemetry/AnalyticsService") {}

export const make = Effect.succeed(AnalyticsService.of({
  status: Effect.succeed(status),
  statusChanges: Stream.make(status),
  setTier: ({ tier }) =>
    tier === "off"
      ? Effect.succeed(status)
      : Effect.fail(new TelemetryLockedError({
          effectiveTier: status.effectiveTier,
          lockedBy: status.lockedBy,
          lockDetail: status.lockDetail,
        })),
  recordError: () => Effect.succeed(false),
  record: () => Effect.succeed(false),
  flush: Effect.void,
  recordOwners: () => Effect.void,
  watchOwners: () => Effect.void,
}));
export const layer = Layer.effect(AnalyticsService, make);
