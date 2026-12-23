import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it } from "vitest";
import * as Analytics from "./AnalyticsService.ts";

it("discards events even when the environment requests an exporter", () => {
  const service = Effect.runSync(Analytics.make);
  const status = Effect.runSync(service.status);
  expect(status).toMatchObject({ effectiveTier: "off", lockedBy: "managed_policy" });
  expect(Effect.runSync(service.setTier({ tier: "off" }))).toEqual(status);
  expect(Effect.runSync(Effect.flip(service.setTier({ tier: "full", raise: true })))).toMatchObject({
    _tag: "TelemetryLockedError",
    effectiveTier: "off",
  });
  expect(Effect.runSync(service.recordError({
    runtime: "server", source: "test", errorTag: "Error",
  }))).toBe(false);
  expect(Effect.runSync(service.record("feature.used", { feature: "test" }))).toBe(false);
  expect(Effect.runSync(service.record("feedback", {}, { anonymous: true }))).toBe(false);
  Effect.runSync(service.recordOwners([{ source: "device", ownerId: "test" }], "client"));
  Effect.runSync(service.flush);
});

it("publishes the same locked status to subscribed clients", async () => {
  const service = Effect.runSync(Analytics.make);
  expect(await Effect.runPromise(Stream.runCollect(service.statusChanges))).toEqual([
    Effect.runSync(service.status),
  ]);
});
