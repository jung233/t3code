export type RecoverySample = {
  readonly phase: string;
  readonly desired: boolean;
  readonly network: string;
  readonly stage: string | null;
  readonly lastFailure: {
    readonly reason: string;
    readonly httpStatus?: number | undefined;
  } | null;
};

export function meshRecoveryAction(state: RecoverySample, stalled: boolean) {
  if (!state.desired || state.network === "offline") return "skip";
  if (state.phase === "connected") return "healthy";
  if (state.phase !== "backoff" && state.phase !== "connecting") return "skip";
  if (
    state.stage === "synchronizing" ||
    state.stage === "tunnel-synchronizing" ||
    state.stage === "local-synchronizing"
  )
    return "healthy";
  if (state.stage?.startsWith("tunnel") || state.stage?.startsWith("local")) return "wait";
  const failure = state.lastFailure;
  if (
    failure &&
    ((failure.httpStatus != null && ![502, 503, 504].includes(failure.httpStatus)) ||
      !["network", "transport", "timeout", "remote-unavailable"].includes(failure.reason))
  ) {
    return "skip";
  }
  return state.phase === "backoff" || stalled ? "retry" : "wait";
}

export function usesApprovedRoute(url: string | null, hosts: readonly string[]) {
  if (url === null) return false;
  try {
    const address = new URL(url);
    return (
      hosts.includes(address.host) &&
      ((address.protocol === "https:" && address.hostname.endsWith(".ts.net")) ||
        (address.protocol === "http:" &&
          address.hostname.endsWith(".t3mesh.invalid") &&
          !address.port))
    );
  } catch {
    return false;
  }
}
