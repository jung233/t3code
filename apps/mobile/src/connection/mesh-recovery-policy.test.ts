import { expect, it } from "vite-plus/test";
import { meshRecoveryAction, usesApprovedRoute } from "./mesh-recovery-policy";

it("resumes only authorized T3 endpoints with their exact port", () => {
  const hosts = ["pc.home.ts.net:9443", "private.t3mesh.invalid"];
  expect(usesApprovedRoute("https://pc.home.ts.net:9443", hosts)).toBe(true);
  expect(usesApprovedRoute("https://pc.home.ts.net", hosts)).toBe(false);
  expect(usesApprovedRoute("http://pc.home.ts.net:9443", hosts)).toBe(false);
  expect(usesApprovedRoute("http://private.t3mesh.invalid", hosts)).toBe(true);
});

it("wakes transient failures and preserves healthy, blocked and disabled sessions", () => {
  const state = {
    phase: "backoff",
    desired: true,
    network: "online",
    stage: null,
    lastFailure: { reason: "network" },
  };
  expect(meshRecoveryAction(state, false)).toBe("retry");
  expect(meshRecoveryAction({ ...state, phase: "connecting" }, false)).toBe("wait");
  expect(meshRecoveryAction({ ...state, phase: "connecting" }, true)).toBe("retry");
  expect(meshRecoveryAction({ ...state, phase: "connected" }, true)).toBe("healthy");
  expect(meshRecoveryAction({ ...state, phase: "connecting", stage: "synchronizing" }, true)).toBe(
    "healthy",
  );
  expect(
    meshRecoveryAction({ ...state, phase: "connecting", stage: "local-synchronizing" }, true),
  ).toBe("healthy");
  for (const stage of [
    "tunnel",
    "tunnel-login",
    "tunnel-ready",
    "tunnel-opening",
    "local-ready",
    "local-opening",
  ]) {
    expect(meshRecoveryAction({ ...state, phase: "connecting", stage }, true)).toBe("wait");
    expect(meshRecoveryAction({ ...state, stage }, false)).toBe("wait");
  }
  expect(meshRecoveryAction({ ...state, desired: false }, true)).toBe("skip");
  expect(meshRecoveryAction({ ...state, network: "offline" }, true)).toBe("skip");
  expect(meshRecoveryAction({ ...state, lastFailure: { reason: "approval-pending" } }, true)).toBe(
    "skip",
  );
  expect(
    meshRecoveryAction({ ...state, lastFailure: { reason: "network", httpStatus: 403 } }, true),
  ).toBe("skip");
  expect(
    meshRecoveryAction({ ...state, lastFailure: { reason: "network", httpStatus: 502 } }, false),
  ).toBe("retry");
});
