// Keep only the latest alert per thread. The caller rechecks unread state when it runs.
export function createDisplayNotificationQueue() {
  const pending = new Map<string, () => void>();
  let awake = true;
  let allowWake = false;
  const flush = () => {
    if (!awake && !allowWake) return;
    const alerts = [...pending.values()];
    pending.clear();
    for (const deliver of alerts) deliver();
  };
  return {
    power(on: boolean) {
      awake = on;
      flush();
    },
    allowWake(enabled: boolean) {
      allowWake = enabled;
      flush();
    },
    submit(key: string, deliver: () => void) {
      if (awake || allowWake) {
        deliver();
        return;
      }
      pending.set(key, deliver);
    },
    remove(shouldRemove: (key: string) => boolean) {
      for (const key of pending.keys()) {
        if (shouldRemove(key)) pending.delete(key);
      }
    },
    clear: () => pending.clear(),
  };
}
