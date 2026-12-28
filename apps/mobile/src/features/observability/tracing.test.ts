import { expect, it } from "vite-plus/test";
import * as Layer from "effect/Layer";
import { layer } from "./tracing";

it("keeps the mobile runtime local", () => {
  expect(layer).toBe(Layer.empty);
});
