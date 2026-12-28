import { requireOptionalNativeModule } from "expo";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Alert } from "react-native";
import { SettingsRow } from "../settings/components/SettingsRow";

const updater = requireOptionalNativeModule<{
  checkBranchUpdate(): Promise<string>;
  installBranchUpdate(version: string): Promise<string>;
}>("MeshNetwork");

export function BranchUpdateRow() {
  const gt = useGT();
  const locked = useRef(false);
  const [status, setStatus] = useState("");
  if (!updater?.checkBranchUpdate) return null;
  const busy = status === gt`Checking…` || status === gt`Downloading…`;
  function check() {
    if (locked.current) return;
    locked.current = true;
    void checkAndInstall()
      .catch(() => setStatus(gt`Update failed`))
      .finally(() => {
        locked.current = false;
      });
  }
  async function checkAndInstall() {
    if (!updater) return;
    setStatus(gt`Checking…`);
    const version = await updater.checkBranchUpdate();
    if (!version) {
      setStatus(gt`Up to date`);
      return;
    }
    setStatus(version);
    const approved = await new Promise<boolean>((resolve) => {
      Alert.alert(
        gt`Update T3 Code`,
        version,
        [
          { text: gt`Cancel`, style: "cancel", onPress: () => resolve(false) },
          { text: gt`Download and install`, onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
      );
    });
    if (!approved) return;
    setStatus(gt`Downloading…`);
    const result = await updater.installBranchUpdate(version);
    setStatus(
      result === "permission"
        ? gt`Allow installs, then check again.`
        : result === "current"
          ? gt`Up to date`
          : gt`Update ready`,
    );
  }
  return (
    <SettingsRow
      label={gt`Check for updates`}
      icon="arrow.down.circle"
      disabled={busy}
      value={status || "jung233/t3code · raymond-branch"}
      onPress={check}
    />
  );
}
