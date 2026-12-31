import { useMemo, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { requireOptionalNativeModule } from "expo";

import { meshRouteHost, parseMeshRouteInfo, type MeshRouteInfo } from "./mesh-route-data";

interface MeshNetworkRouteModule {
  routeInfo?(host: string): Promise<string>;
  allowLan?(host: string, ip: string): Promise<void>;
}

const meshNetwork = requireOptionalNativeModule<MeshNetworkRouteModule>("MeshNetwork");

export async function allowMeshRouteLan(host: string, ip: string): Promise<void> {
  if (!meshNetwork?.allowLan) throw new Error("MeshNetwork allowLan is unavailable");
  await meshNetwork.allowLan(host, ip);
}

// Read the native route cache while the screen is visible. Polling never initiates a probe.
function observeRoute(host: string | null, enabled: boolean) {
  let info: MeshRouteInfo | null = null;
  let refresh = () => {};
  function subscribe(notify: () => void) {
    if (!enabled || !host || !meshNetwork?.routeInfo) return () => {};
    const address = host;
    let revision = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = async () => {
      const ticket = ++revision;
      clearTimeout(timer);
      if (AppState.currentState !== "active") return;
      const raw = await meshNetwork.routeInfo!(address).catch(() => "{}");
      if (ticket !== revision) return;
      info = parseMeshRouteInfo(raw);
      notify();
      timer = setTimeout(() => void update(), info?.kind ? 10_000 : 2_000);
    };
    refresh = () => void update();
    const listener = AppState.addEventListener("change", refresh);
    refresh();
    return () => {
      revision++;
      clearTimeout(timer);
      listener.remove();
      refresh = () => {};
    };
  }
  return { subscribe, snapshot: () => info, refresh: () => refresh() };
}

export function useMeshRouteInfo(url: string | null | undefined, enabled: boolean) {
  const host = meshNetwork?.routeInfo ? meshRouteHost(url) : null;
  const route = useMemo(() => observeRoute(host, enabled), [host, enabled]);
  const info = useSyncExternalStore(route.subscribe, route.snapshot);
  return { host, info, refresh: route.refresh };
}
