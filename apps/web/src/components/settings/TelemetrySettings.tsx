import { T, useGT } from "gt-react";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function useTelemetryLockedOffMessage(): string {
  const gt = useGT();
  return gt`Telemetry is off on this computer.`;
}

export function TelemetrySettings() {
  const setting = useSearchableSetting();
  const message = useTelemetryLockedOffMessage();
  return (
    <SettingsRow
      {...setting("telemetry")}
      description={message}
      control={<T>Off</T>}
    />
  );
}
