import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it } from "@effect/vitest";
import * as Analytics from "./AnalyticsService.ts";

it.layer(Analytics.layer)("AnalyticsService", (it) => {
  it.effect("discards events even when the environment requests an exporter", () =>
    Effect.gen(function* () {
      const service = yield* Analytics.AnalyticsService;
      const status = yield* service.status;
      expect(status).toMatchObject({ effectiveTier: "off", lockedBy: "managed_policy" });
      expect(yield* service.setTier({ tier: "off" })).toEqual(status);
      expect(yield* Effect.flip(service.setTier({ tier: "full", raise: true }))).toMatchObject({
        _tag: "TelemetryLockedError",
        effectiveTier: "off",
      });
      expect(
        yield* service.recordError({ runtime: "server", source: "test", errorTag: "Error" }),
      ).toBe(false);
      expect(yield* service.record("feature.used", { feature: "test" })).toBe(false);
      expect(yield* service.record("feedback", {}, { anonymous: true })).toBe(false);
      yield* service.recordOwners([{ source: "device", ownerId: "test" }], "client");
      yield* service.flush;
    }),
  );

  it.effect("publishes the same locked status to subscribed clients", () =>
    Effect.gen(function* () {
      const service = yield* Analytics.AnalyticsService;
      const status = yield* service.status;
      expect(yield* Stream.runCollect(service.statusChanges)).toEqual([status]);
    }),
  );
});
