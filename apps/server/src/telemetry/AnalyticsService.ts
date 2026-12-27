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

export class AnalyticsService extends Context.Service<
  AnalyticsService,
  {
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
      owners: ReadonlyArray<TelemetryOwner>,
      observedBy: "server" | "client",
    ) => Effect.Effect<void>;
    readonly watchOwners: (
      owners: ReadonlyArray<TelemetryOwner>,
      observedBy: "server" | "client",
    ) => Effect.Effect<void>;
  }
>()("t3/telemetry/AnalyticsService") {}

export const layer = Layer.succeed(
  AnalyticsService,
  AnalyticsService.of({
    status: Effect.succeed(status),
    statusChanges: Stream.make(status),
    setTier: Effect.fn("AnalyticsService.setTier")(function* ({
      tier,
    }: ServerSetTelemetryTierInput): Effect.fn.Return<ServerTelemetryStatus, TelemetryLockedError> {
      if (tier === "off") return status;
      return yield* new TelemetryLockedError({
        effectiveTier: status.effectiveTier,
        lockedBy: status.lockedBy,
        lockDetail: status.lockDetail,
      });
    }),
    recordError: Effect.fn("AnalyticsService.recordError")(
      (_report: AnalyticsErrorReport): Effect.Effect<boolean> => Effect.succeed(false),
    ),
    record: Effect.fn("AnalyticsService.record")(
      (
        _event: string,
        _properties?: Readonly<Record<string, unknown>>,
        _options?: { readonly anonymous?: boolean },
      ): Effect.Effect<boolean> => Effect.succeed(false),
    ),
    flush: Effect.void,
    recordOwners: Effect.fn("AnalyticsService.recordOwners")(
      (
        _owners: ReadonlyArray<TelemetryOwner>,
        _observedBy: "server" | "client",
      ): Effect.Effect<void> => Effect.void,
    ),
    watchOwners: Effect.fn("AnalyticsService.watchOwners")(
      (
        _owners: ReadonlyArray<TelemetryOwner>,
        _observedBy: "server" | "client",
      ): Effect.Effect<void> => Effect.void,
    ),
  }),
);
