import type { TunnelProbe, TunnelStatus } from "@t3tools/client-runtime/connection";
import * as Effect from "effect/Effect";
import { requireOptionalNativeModule } from "expo";

const native = requireOptionalNativeModule<{
  isEnabled?(): boolean;
  probe(host: string): Promise<TunnelStatus>;
}>("MeshNetwork");

export const probeMeshTunnel: TunnelProbe = (url) => {
  if (!native) return undefined;
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    return undefined;
  }
  const pinned =
    address.protocol === "http:" && !address.port && address.hostname.endsWith(".t3mesh.invalid");
  const direct = address.protocol === "https:" && address.hostname.endsWith(".ts.net");
  if (!pinned && !direct) return undefined;
  if (direct && native.isEnabled?.() === false) return undefined;
  return Effect.tryPromise({
    try: () => native.probe(address.host),
    catch: () => "ProbeFailed" as const,
  }).pipe(
    Effect.timeout("3 seconds"),
    Effect.orElseSucceed(() => "waiting" as const),
  );
};
