import { useIsFocused } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { useSavedRemoteConnection } from "../../state/use-remote-environment-registry";
import { SettingsSection } from "../settings/components/SettingsSection";
import { allowMeshRouteLan, useMeshRouteInfo } from "./mesh-route-info";

export function EnvironmentRouteDetails(props: {
  readonly environmentId: EnvironmentId;
  readonly displayUrl: string;
  readonly connected: boolean;
  readonly onRetry: (environmentId: EnvironmentId) => unknown;
}) {
  const gt = useGT();
  const focused = useIsFocused();
  const saved = useSavedRemoteConnection(props.environmentId);
  const { host, info, refresh } = useMeshRouteInfo(saved?.httpBaseUrl ?? props.displayUrl, focused);
  const [retryingIp, setRetryingIp] = useState<string | null>(null);
  const [retryError, setRetryError] = useState(false);
  if (!host) return null;

  async function allowAndRetry(ip: string) {
    if (!host || retryingIp !== null) return;
    setRetryingIp(ip);
    setRetryError(false);
    try {
      await allowMeshRouteLan(host, ip);
      refresh();
      await props.onRetry(props.environmentId);
    } catch {
      setRetryError(true);
    } finally {
      refresh();
      setRetryingIp(null);
    }
  }

  const label = !props.connected
    ? gt`Offline`
    : info?.kind === "local"
      ? gt`Local network`
      : info?.kind === "tunnel"
        ? gt`Tunnel`
        : gt`Checking connection…`;
  return (
    <SettingsSection title={gt`Connection route`}>
      <View className="gap-1 p-4">
        <Text className="text-base text-foreground">{label}</Text>
        {props.connected && info?.ip ? (
          <Text
            selectable
            className="text-sm text-foreground-muted"
          >{gt`IP: ${{ ip: info.ip }}`}</Text>
        ) : null}
        {props.connected && info?.latencyMs !== undefined ? (
          <Text className="text-sm text-foreground-muted">
            {gt`Latency: ${{ latency: Math.round(info.latencyMs) }} ms`}
          </Text>
        ) : null}
        {info?.pin ? (
          <Text selectable className="text-sm text-foreground-muted">
            {gt`Public key identifier: ${{ pin: info.pin }}`}
          </Text>
        ) : null}
      </View>
      {info?.addresses?.map((address) =>
        address.refused ? (
          <ListActionRow
            key={address.ip}
            icon="wifi.slash"
            label={gt`Allow and retry ${{ ip: address.ip }}`}
            description={gt`Refused by the computer`}
            loading={retryingIp === address.ip}
            disabled={retryingIp !== null}
            onPress={() => void allowAndRetry(address.ip)}
          />
        ) : (
          <ListRowLayout
            key={address.ip}
            icon="wifi"
            label={address.ip}
            description={gt`Local network`}
          />
        ),
      )}
      {retryError ? (
        <Text className="px-4 py-2 text-sm text-danger-foreground">
          {gt`Could not allow this IP address.`}
        </Text>
      ) : null}
    </SettingsSection>
  );
}
