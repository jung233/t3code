import { connectionRoutes, routeHttpBaseUrl } from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import { requireOptionalNativeModule } from "expo";
import * as Network from "expo-network";
import { AppState } from "react-native";
import { appAtomRegistry as registry } from "../state/atom-registry";
import { environmentCatalog as catalog } from "./catalog";
import { meshRecoveryAction, usesApprovedRoute } from "./mesh-recovery-policy";

type MeshStatus = { enabled: boolean; phase: string; port?: number; hosts: string[] };

export function installMeshRecovery() {
  const native = requireOptionalNativeModule<{
    status(): Promise<string>;
    recover(port: number): Promise<string>;
  }>("MeshNetwork");
  if (!native) return () => {};
  let epoch = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let path = "";
  const cancel = () => {
    ++epoch;
    clearTimeout(timer);
  };
  const resume = () => {
    cancel();
    if (AppState.currentState === "background") return;
    const token = epoch;
    const start = Date.now();
    let repaired = false;
    let readyAt: number | undefined;
    let attempt = 0;
    const run = async () => {
      if (token !== epoch || Date.now() - start > 90_000) return;
      const again = (ms: number) => {
        if (token === epoch) timer = setTimeout(() => void run().catch(() => {}), ms);
      };
      const status: MeshStatus = JSON.parse(await native.status());
      if (token !== epoch || !status.enabled || !status.hosts.length || status.phase === "login") return;
      const entries = registry.get(catalog.catalogValueAtom);
      if (!entries.isReady) return again(400);
      const now = Date.now();
      const ids = [];
      let pending = false;
      let healthy = false;
      for (const [id, entry] of entries.entries) {
        if (!entry.enabled || !connectionRoutes(entry).some((route) =>
          usesApprovedRoute(routeHttpBaseUrl(route), status.hosts))) continue;
        const state = AsyncResult.getOrElse(registry.get(catalog.stateAtom(id)), () => null);
        if (state === null || state.phase === "available") {
          pending = true;
          continue;
        }
        const action = meshRecoveryAction(state, readyAt !== undefined && now - readyAt > 18_000);
        if (action === "healthy") healthy = true;
        if (action === "retry") ids.push(id);
        if (action === "wait" || action === "retry") pending = true;
      }
      if (!pending) return;
      if (!repaired && !healthy && (status.phase === "error" ||
        (now - start > 25_000 && (status.phase === "starting" || ids.length > 0)))) {
        repaired = true;
        readyAt = undefined;
        await native.recover(status.port ?? 0);
        return again(250);
      }
      if (status.phase !== "online") return again(now - start < 4000 ? 250 : 1200);
      readyAt ??= now;
      for (const id of ids) {
        if (token !== epoch) return;
        void runAtomCommand(registry, catalog.retryNow, id, { reportFailure: false }).catch(() => {});
      }
      again(Math.min(16_000, 1000 * 2 ** attempt++));
    };
    void run().catch(() => {});
  };
  const app = AppState.addEventListener("change", (state) => {
    if (state === "active") resume();
    if (state === "background") cancel();
  });
  const network = Network.addNetworkStateListener((state) => {
    const next = state.isConnected === false ? "offline" : String(state.type);
    if (path === next) return;
    path = next;
    if (path === "offline") cancel();
    else if (AppState.currentState === "active") resume();
  });
  resume();
  return () => { cancel(); app.remove(); network.remove(); };
}
