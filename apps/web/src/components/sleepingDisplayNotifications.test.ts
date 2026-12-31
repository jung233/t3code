import { describe, expect, it, vi } from "vite-plus/test";
import { createDisplayNotificationQueue } from "./sleepingDisplayNotifications";

describe("Windows thread notifications", () => {
  it("holds the newest unread alert for each thread until the display wakes", () => {
    const queue = createDisplayNotificationQueue();
    const notify = vi.fn();
    queue.power(false);
    queue.submit("one", () => notify(1));
    queue.submit("one", () => notify(2));
    queue.submit("archived", () => notify(3));
    queue.remove((key) => key === "archived");
    queue.submit("two", () => notify(4));
    expect(notify).not.toHaveBeenCalled();
    queue.power(true);
    queue.power(true);
    expect(notify.mock.calls).toEqual([[2], [4]]);
  });

  it("honors opt-in and drops pending alerts when notifications are disabled", () => {
    const queue = createDisplayNotificationQueue();
    const notify = vi.fn();
    queue.submit("one", notify);
    queue.power(false);
    queue.submit("two", notify);
    queue.clear();
    queue.allowWake(true);
    expect(notify).toHaveBeenCalledTimes(1);
    queue.submit("three", notify);
    expect(notify).toHaveBeenCalledTimes(2);
    queue.allowWake(false);
    queue.submit("four", notify);
    expect(notify).toHaveBeenCalledTimes(2);
    queue.allowWake(true);
    expect(notify).toHaveBeenCalledTimes(3);
  });
});
