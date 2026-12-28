import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import * as Dialog from "../../components/ui/Dialog";
import { AppText as Text } from "../../components/ui/AppText";
import { useSavedRemoteConnection } from "../../state/use-remote-environment-registry";
import { useMeshRouteInfo } from "./mesh-route-info";

export function EnvironmentRouteStatusBadge(props: {
  readonly environmentId: EnvironmentId | null;
  readonly displayUrl: string | null;
  readonly connected: boolean;
  readonly active: boolean;
}) {
  const gt = useGT();
  const saved = useSavedRemoteConnection(props.environmentId);
  const { host, info } = useMeshRouteInfo(
    saved?.httpBaseUrl ?? props.displayUrl,
    props.connected && props.active,
  );
  if (!host) return null;
  const label = !props.connected
    ? gt`Offline`
    : info?.kind === "local"
      ? gt`Local`
      : info?.kind === "tunnel"
        ? gt`Tunnel`
        : gt`Checking…`;
  const openDetails = () => {
    const details = [
      info?.kind === "local" ? gt`Local network` : label,
      host,
      ...(info?.ip ? [gt`IP: ${{ ip: info.ip }}`] : []),
      ...(info?.latencyMs !== undefined
        ? [gt`Latency: ${{ latency: Math.round(info.latencyMs) }} ms`]
        : []),
      ...(info?.pin && info.pin !== host ? [gt`Public key identifier: ${{ pin: info.pin }}`] : []),
    ];
    Dialog.alert(gt`Connection route`, details.join("\n"));
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Connection route: ${{ route: label }}`}
      onPress={openDetails}
      className="min-h-10 flex-row items-center rounded-full border border-divider bg-grouped-card px-2.5 active:opacity-70"
    >
      <View
        className={
          info?.kind
            ? "mr-1.5 size-1.5 rounded-full bg-success-foreground"
            : "mr-1.5 size-1.5 rounded-full bg-icon-muted"
        }
      />
      <Text className="text-xs font-t3-bold text-foreground" numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}
