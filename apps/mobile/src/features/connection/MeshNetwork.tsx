import { requireOptionalNativeModule } from "expo";
import {
  isTunnelReachable,
  type TunnelProgress,
  type TunnelStatus,
} from "@t3tools/client-runtime/connection";
import { useEffect, useState } from "react";
import { Alert, Linking, Pressable, Switch, View } from "react-native";
import { useGT } from "gt-react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { parsePairingUrl } from "./pairing";

type MeshState = {
  enabled: boolean;
  phase: string;
  hosts: string[];
  loginUrl?: string;
  error?: string;
  code?: string;
};

const native = requireOptionalNativeModule<{
  status(): Promise<string>;
  configure(enabled: boolean, hosts: string[]): Promise<string>;
  probe(host: string): Promise<TunnelStatus>;
  refreshLan?(host: string): Promise<void>;
  logout(): Promise<void>;
}>("MeshNetwork");

const snapshot = async (): Promise<MeshState> => JSON.parse(await native!.status());

export async function approveMeshRoute(
  pairingUrl: string,
  progress: (stage: TunnelProgress) => void,
  active: () => boolean,
  approval: {
    readonly title: string;
    readonly message: (host: string) => string;
    readonly cancel: string;
    readonly allow: string;
  },
): Promise<boolean> {
  if (!native) return true;
  const { host } = parsePairingUrl(pairingUrl);
  let address: URL;
  try {
    address = new URL(host);
  } catch {
    return true;
  }
  const pinned =
    address.protocol === "http:" &&
    /^[a-z2-7]{52}\.n[0-9a-f]{24}\.t3mesh\.invalid$/u.test(address.hostname);
  if (!pinned && (address.protocol !== "https:" || !address.hostname.endsWith(".ts.net")))
    return true;
  const state = await snapshot();
  if (pinned && !state.enabled)
    throw new Error("Enable Embedded Tailscale to use this private pairing link.");
  if (!state.enabled) return true;
  if ((pinned && address.port) || address.port === "0" || address.username || address.password) {
    throw new Error("Use the exact Tailscale address from the computer’s pairing link.");
  }
  if (state.phase === "login")
    throw new Error("Finish signing in to Tailscale, then connect again.");
  if (!state.hosts.includes(address.host)) {
    const approved = await new Promise<boolean>((resolve) =>
      Alert.alert(
        approval.title,
        approval.message(address.host),
        [
          { text: approval.cancel, style: "cancel", onPress: () => resolve(false) },
          { text: approval.allow, onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
      ),
    );
    if (!approved || !active()) return false;
    const updated: MeshState = JSON.parse(
      await native.configure(true, [...state.hosts, address.host]),
    );
    if (updated.phase === "error")
      throw new Error(updated.error ?? "Wait for Tailscale, then retry.");
  }
  if (!active()) return false;
  progress("checking");
  const deadline = Date.now() + 30_000;
  for (;;) {
    const reachability = await native.probe(address.host);
    if (!active()) return false;
    if (isTunnelReachable(reachability)) {
      progress(reachability === "local" ? "localConnecting" : "connecting");
      break;
    }
    if (reachability === "login")
      throw new Error("Finish signing in to Tailscale, then connect again.");
    if (reachability === "denied" || reachability === "bypass") {
      throw new Error("Enable Embedded Tailscale and approve this computer.");
    }
    if (Date.now() >= deadline)
      throw new Error(
        "Waiting for the computer to answer on the local network or Tailscale. Check its connection and retry.",
      );
    await new Promise<void>((resolve) => setTimeout(resolve, 350));
    if (!active()) return false;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  const response = await fetch(new URL("/.well-known/t3/environment", address).href, {
    headers: { "Cache-Control": "no-store" },
    redirect: "error",
    signal: controller.signal,
  }).finally(() => clearTimeout(timer));
  if (response.status === 403) {
    throw new Error(
      "Approve this phone under Sharing & access on the computer, then tap Connect again.",
    );
  }
  if (!response.ok) throw new Error("Check the computer’s Tailscale address and try again.");
  if (native.refreshLan) void native.refreshLan(address.host).catch(() => {});
  return true;
}

export function MeshNetworkPanel() {
  const gt = useGT();
  const [state, setState] = useState<MeshState>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sign-in completes in the system browser.
  useEffect(() => {
    if (!native || state?.enabled === false) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      let next: MeshState;
      try {
        next = await snapshot();
      } catch (err) {
        if (active) setError(String(err));
        return;
      }
      if (!active) return;
      setState(next);
      if (next.enabled) timer = setTimeout(read, next.phase === "online" ? 5000 : 1200);
    };
    void read();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [state?.enabled]);
  if (!native || !state) return null;
  const update = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
      setState(await snapshot());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusy(false);
  };
  const button = (label: string, run: () => Promise<unknown>) => (
    <Pressable
      accessibilityRole="button"
      disabled={busy}
      onPress={() => void update(run)}
      className="py-2"
    >
      <Text className="text-sm font-t3-medium text-foreground">{label}</Text>
    </Pressable>
  );
  return (
    <View className="mb-3 gap-1 rounded-2xl bg-surface p-4">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-base font-t3-medium text-foreground">{gt`Embedded Tailscale`}</Text>
        <Switch
          accessibilityLabel={gt`Embedded Tailscale`}
          value={state.enabled}
          disabled={busy}
          onValueChange={(on) => void update(() => native.configure(on, state.hosts))}
        />
      </View>
      <Text className="text-sm text-foreground-muted">
        {error ||
          state.error ||
          (!state.enabled
            ? gt`Use a private node for this app.`
            : state.phase === "online"
              ? gt`Connected. Scan the pairing QR code on your computer.`
              : state.loginUrl
                ? gt`Sign in to the same tailnet as your computer.`
                : gt`Connecting…`)}
      </Text>
      {state.code ? <Text className="text-sm text-foreground-muted">{state.code}</Text> : null}
      {state.enabled && state.loginUrl
        ? button(gt`Sign in to Tailscale`, async () => {
            const url = new URL(state.loginUrl!);
            if (url.origin === "https://login.tailscale.com") await Linking.openURL(url.href);
          })
        : null}
      {state.phase === "error"
        ? button(gt`Retry`, () => native.configure(true, state.hosts))
        : null}
      {state.enabled
        ? state.hosts.map((host) => (
            <View key={host} className="flex-row items-center justify-between gap-2">
              <Text className="flex-1 text-sm text-foreground-muted">
                {host.endsWith(".t3mesh.invalid") ? "Private TLS · " + host.slice(0, 12) : host}
              </Text>
              {button(gt`Remove`, () =>
                native.configure(
                  true,
                  state.hosts.filter((value) => value !== host),
                ),
              )}
            </View>
          ))
        : null}
      {state.enabled ? button(gt`Sign out`, () => native.logout()) : null}
    </View>
  );
}
