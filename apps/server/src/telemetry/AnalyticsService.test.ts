import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import * as Analytics from "./AnalyticsService.ts";

it("discards events even when the environment requests an exporter", () => {
  const service = Effect.runSync(Analytics.make);
  expect(Effect.runSync(service.record("feature.used", { feature: "test" }))).toBe(false);
  expect(Effect.runSync(service.record("feedback", {}, { anonymous: true }))).toBe(false);
  Effect.runSync(service.recordOwners([{ source: "device", ownerId: "test" }], "client"));
  Effect.runSync(service.flush);
});
