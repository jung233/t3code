export interface MeshRouteAddress {
  readonly ip: string;
  readonly refused: boolean;
}

export interface MeshRouteInfo {
  readonly kind?: "local" | "tunnel";
  readonly ip?: string;
  readonly latencyMs?: number;
  readonly addresses?: ReadonlyArray<MeshRouteAddress>;
  readonly pin?: string;
}

export function meshRouteHost(url: string | null | undefined): string | null {
  if (!url?.trim()) return null;
  const value = url.trim();
  try {
    const address = new URL(value.includes("://") ? value : "https://" + value);
    return address.hostname.endsWith(".t3mesh.invalid") || address.hostname.endsWith(".ts.net")
      ? address.host
      : null;
  } catch {
    return null;
  }
}

export function parseMeshRouteInfo(value: string): MeshRouteInfo | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const raw = parsed as Record<string, unknown>;
  const addresses = Array.isArray(raw.addresses)
    ? raw.addresses.flatMap((address): MeshRouteAddress[] => {
        if (!address || typeof address !== "object") return [];
        const candidate = address as Record<string, unknown>;
        return typeof candidate.ip === "string" && typeof candidate.refused === "boolean"
          ? [{ ip: candidate.ip, refused: candidate.refused }]
          : [];
      })
    : undefined;
  const info: MeshRouteInfo = {
    ...(raw.kind === "local" || raw.kind === "tunnel" ? { kind: raw.kind } : {}),
    ...(typeof raw.ip === "string" ? { ip: raw.ip } : {}),
    ...(typeof raw.latencyMs === "number" && Number.isFinite(raw.latencyMs)
      ? { latencyMs: raw.latencyMs }
      : {}),
    ...(addresses?.length ? { addresses } : {}),
    ...(typeof raw.pin === "string" ? { pin: raw.pin } : {}),
  };
  return Object.keys(info).length ? info : null;
}
