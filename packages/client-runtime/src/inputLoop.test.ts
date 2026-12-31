import { MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  createInputLoop,
  INPUT_LOOP_MAX,
  inputLoopTurn,
  type InputLoopContext,
} from "./inputLoop.ts";

const first = RunId.make("run-1");
const second = RunId.make("run-2");
const third = RunId.make("run-3");
const message = MessageId.make("message-1");
const offer = { runId: first, text: "Check the new branch" };
const loops = new Set<ReturnType<typeof createInputLoop>>();

function setup(overrides: Partial<InputLoopContext> = {}, initialText = "") {
  let draft = initialText;
  const send = vi.fn<InputLoopContext["send"]>(async () => message);
  const loop = createInputLoop();
  loops.add(loop);
  let current: InputLoopContext = {
    scope: "environment-a/thread-a",
    latestRun: { runId: first, status: "completed" },
    runs: [],
    blocked: false,
    suggestion: offer,
    readDraft: () => draft,
    writeDraft: (text) => {
      draft = text;
    },
    send,
    ...overrides,
  };
  function update(changes: Partial<InputLoopContext>) {
    current = { ...current, ...changes };
    loop.update(current);
  }
  loop.update(current);
  return {
    loop,
    send,
    update,
    draft: () => draft,
    edit: (value: string) => {
      draft = value;
    },
    start(limit = 3) {
      loop.configure();
      loop.setLimit(limit);
      loop.start();
    },
  };
}

describe("Input Loop", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 100_000 });
  });
  afterEach(() => {
    for (const loop of loops) loop.stop();
    loops.clear();
    vi.useRealTimers();
  });

  it("starts disabled and requires a valid limit and an empty text-only draft", () => {
    const f = setup({}, "My draft");
    expect(f.loop.getSnapshot()).toMatchObject({ phase: "off", limit: 3 });
    f.loop.configure();
    for (const invalid of [0, 1.2, -5, INPUT_LOOP_MAX + 1, Number.NaN]) f.loop.setLimit(invalid);
    f.loop.start();
    vi.advanceTimersByTime(30_000);
    expect(f.loop.getSnapshot()).toMatchObject({ phase: "configure", limit: 3 });
    expect(f.draft()).toBe("My draft");
    expect(f.send).not.toHaveBeenCalled();
  });

  it("counts only confirmed turns and gives each new suggestion five full seconds", async () => {
    const f = setup();
    const nextMessage = MessageId.make("message-2");
    f.send.mockResolvedValueOnce(message).mockResolvedValueOnce(nextMessage);
    const ticks: number[] = [];
    const unsubscribe = f.loop.subscribe(() => ticks.push(f.loop.getSnapshot().seconds));
    f.start(2);
    expect(f.draft()).toBe(offer.text);
    vi.advanceTimersByTime(4_999);
    expect(ticks.slice(-5)).toEqual([5, 4, 3, 2, 1]);
    expect(f.send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.loop.getSnapshot()).toMatchObject({ phase: "sending", sent: 0 });
    f.update({ latestRun: { runId: second, status: "running" }, suggestion: null });
    expect(f.draft()).toBe(offer.text);
    f.update({ runs: [{ id: second, userMessageId: message }] });
    expect(f.loop.getSnapshot()).toMatchObject({ phase: "waiting", sent: 1 });
    expect(f.draft()).toBe("");
    f.update({ suggestion: offer });
    vi.advanceTimersByTime(20_000);
    f.update({
      latestRun: { runId: second, status: "completed" },
      suggestion: { runId: second, text: "Next step" },
    });
    vi.advanceTimersByTime(2_000);
    f.update({ suggestion: { runId: second, text: "Next step" } });
    expect(f.draft()).toBe("Next step");
    vi.advanceTimersByTime(2_999);
    expect(f.send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.send).toHaveBeenCalledTimes(2);
    f.update({
      latestRun: { runId: third, status: "completed" },
      runs: [{ id: third, userMessageId: nextMessage }],
      suggestion: { runId: third, text: "More" },
    });
    vi.advanceTimersByTime(30_000);
    expect(f.loop.getSnapshot()).toMatchObject({ phase: "complete", sent: 2 });
    expect(f.draft()).toBe("");
    expect(f.send).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("can start while the current response is running and waits for a matching prediction", () => {
    const f = setup({ latestRun: { runId: first, status: "running" }, suggestion: null });
    f.start();
    vi.advanceTimersByTime(8_000);
    f.update({
      latestRun: { runId: first, status: "completed" },
      suggestion: { runId: second, text: "stale" },
    });
    expect(f.draft()).toBe("");
    f.update({ suggestion: offer });
    expect(f.loop.getSnapshot()).toMatchObject({ phase: "countdown", seconds: 5 });
    expect(f.draft()).toBe(offer.text);
  });

  it.each([
    ["permission, approval, queue, or offline", { blocked: true }],
    ["thread or model changed", { scope: "another/thread" }],
    ["prediction withdrawn", { suggestion: null }],
    ["prediction replaced", { suggestion: { runId: first, text: "Other" } }],
    ["another device started a turn", { latestRun: { runId: second, status: "running" } }],
    ["failed turn", { latestRun: { runId: first, status: "failed" } }],
  ] satisfies [string, Partial<InputLoopContext>][])(
    "stops with the draft intact on %s",
    (_reason, update) => {
      const f = setup();
      f.start();
      vi.advanceTimersByTime(4_999);
      f.update(update);
      vi.advanceTimersByTime(10_000);
      expect(f.loop.getSnapshot().phase).toBe("off");
      expect(f.draft()).toBe(offer.text);
      expect(f.send).not.toHaveBeenCalled();
    },
  );

  it("cancels at the last millisecond and preserves later edits", () => {
    const f = setup();
    f.start();
    vi.advanceTimersByTime(4_999);
    f.loop.stop();
    expect(f.draft()).toBe(offer.text);
    f.edit("Edited");
    vi.advanceTimersByTime(20_000);
    expect(f.draft()).toBe("Edited");
    expect(f.send).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("checks the live editor even before React commits the edit", () => {
    const f = setup();
    f.start();
    vi.advanceTimersByTime(4_999);
    f.edit("typing");
    vi.advanceTimersByTime(1);
    expect(f.loop.getSnapshot().phase).toBe("off");
    expect(f.draft()).toBe("typing");
    expect(f.send).not.toHaveBeenCalled();
  });

  it("invalidates a native input flush immediately on cancellation", async () => {
    let check: (() => boolean) | undefined;
    const f = setup({
      send: async (_, stillCurrent) => {
        check = stillCurrent;
        return message;
      },
    });
    f.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(check?.()).toBe(true);
    f.loop.stop();
    expect(check?.()).toBe(false);
    f.update({
      latestRun: { runId: second, status: "running" },
      runs: [{ id: second, userMessageId: message }],
    });
    expect(f.draft()).toBe(offer.text);
    expect(f.loop.getSnapshot().sent).toBe(0);
  });

  it("stops on a delayed tick after suspension", () => {
    const f = setup();
    f.start();
    vi.advanceTimersByTime(4000);
    vi.setSystemTime(180_000);
    vi.advanceTimersByTime(1000);
    expect(f.loop.getSnapshot().phase).toBe("off");
    expect(f.send).not.toHaveBeenCalled();
  });

  it.each(["", "  ", "/clear", " /fork", "Test "])(
    "rejects empty, altered and command prompts (%j)",
    (text) => {
      const f = setup({ suggestion: { runId: first, text } });
      f.start();
      vi.advanceTimersByTime(6000);
      expect(f.send).not.toHaveBeenCalled();
      expect(f.draft()).toBe("");
    },
  );

  it("stops after a lost acknowledgement and ignores a late success", async () => {
    const pending = Promise.withResolvers<MessageId>();
    const f = setup({ send: () => pending.promise });
    f.start(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.loop.getSnapshot()).toMatchObject({ phase: "failed", sent: 0 });
    pending.resolve(message);
    await pending.promise;
    f.update({
      latestRun: { runId: second, status: "running" },
      runs: [{ id: second, userMessageId: message }],
    });
    expect(f.draft()).toBe(offer.text);
    expect(f.loop.getSnapshot().sent).toBe(0);
  });

  it("matches an early run projection after the receipt arrives", async () => {
    const pending = Promise.withResolvers<MessageId>();
    const f = setup({ send: () => pending.promise });
    f.start(1);
    vi.advanceTimersByTime(5_000);
    f.update({
      latestRun: { runId: second, status: "running" },
      runs: [{ id: second, userMessageId: message }],
    });
    expect(f.loop.getSnapshot().sent).toBe(0);
    pending.resolve(message);
    await pending.promise;
    expect(f.loop.getSnapshot()).toMatchObject({ phase: "complete", sent: 1 });
    expect(f.draft()).toBe("");
  });

  it("deduplicates dispatches per source run and only advances the originating device", async () => {
    const thread = {
      threadId: ThreadId.make("thread-1"),
      runtimeMode: "approval-required",
      interactionMode: "default",
    } as const;
    const a = inputLoopTurn(offer, message, { ...thread, creationSource: "web" });
    const b = inputLoopTurn(offer, MessageId.make("mobile"), {
      ...thread,
      creationSource: "mobile",
    });
    expect(a.commandId).toBe(b.commandId);
    expect(a.message.messageId).not.toBe(b.message.messageId);
    expect(a).toMatchObject({
      expectedLatestRunId: first,
      dispatchMode: "start",
      resendAfterSocketLoss: false,
      waitForSession: false,
      runtimeMode: "approval-required",
    });
    const f = setup();
    const other = setup({ send: async () => b.message.messageId });
    for (const device of [f, other]) device.start();
    await vi.advanceTimersByTimeAsync(5000);
    for (const device of [f, other])
      device.update({
        latestRun: { runId: second, status: "running" },
        runs: [{ id: second, userMessageId: message }],
      });
    expect(f.loop.getSnapshot()).toMatchObject({ phase: "waiting", sent: 1 });
    expect(other.loop.getSnapshot()).toMatchObject({ phase: "off", sent: 0 });
    expect(other.draft()).toBe(offer.text);
  });

  it("keeps the draft and stops after a dispatch error", async () => {
    const f = setup();
    f.send.mockRejectedValueOnce(new Error("disconnected"));
    f.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.draft()).toBe(offer.text);
    expect(f.loop.getSnapshot()).toMatchObject({ phase: "failed", sent: 0 });
  });
});
