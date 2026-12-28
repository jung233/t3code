import type { InputLoop } from "@t3tools/client-runtime/input-loop";
import { MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import type { AppStateStatus } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { useComposerInputLoop } from "./useComposerInputLoop";

function mountComposer() {
  const runId = RunId.make("mobile-run");
  const suggestion = { runId, text: "Check the change" };
  const sent: string[] = [];
  let draft = "";
  const flush = Promise.withResolvers<boolean>();
  let loop!: InputLoop;
  const blur = new Set<() => void>();
  const visibility = new Set<(state: AppStateStatus) => void>();
  const screen = {
    isFocused: () => true,
    addListener: (event: "blur", onBlur: () => void) => {
      blur.add(onBlur);
      return () => {
        blur.delete(onBlur);
      };
    },
  };
  const app = {
    currentState: "active" as const,
    addEventListener: (event: "change", change: (state: AppStateStatus) => void) => {
      visibility.add(change);
      return {
        remove: () => {
          visibility.delete(change);
        },
      };
    },
  };
  function Editor() {
    const owner = useComposerInputLoop(
      {
        scope: "phone/thread",
        blocked: false,
        latestRun: { runId, status: "completed" },
        runs: [],
        suggestion,
        readDraft: () => draft,
        writeDraft: (text) => {
          draft = text;
        },
        flushInput: () => flush.promise,
        send: async (prompt) => {
          sent.push(prompt.text);
          return MessageId.make("sent");
        },
      },
      screen,
      app,
    );
    useLayoutEffect(() => {
      loop = owner;
    }, [owner]);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Editor />));
  loop.configure();
  loop.start();
  return {
    loop,
    flush,
    sent,
    draft: () => draft,
    edit: (text: string) => {
      draft = text;
    },
    leave: () => {
      for (const notify of blur) notify();
    },
    background: () => {
      for (const notify of visibility) notify("background");
    },
    [Symbol.dispose]: () => {
      act(() => root.unmount());
      expect(blur.size + visibility.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it.each(["leave", "background"] as const)(
  "keeps the mobile draft on %s and discards a delayed native flush",
  async (event) => {
    using editor = mountComposer();
    vi.advanceTimersByTime(5_000);
    expect(editor.loop.getSnapshot().phase).toBe("sending");
    editor[event]();
    editor.flush.resolve(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(editor.loop.getSnapshot().phase).toBe("off");
    expect(editor.draft()).toBe("Check the change");
    expect(editor.sent).toEqual([]);
  },
);

it("protects the last native keystroke before posting", async () => {
  using editor = mountComposer();
  vi.advanceTimersByTime(5000);
  editor.edit("My revision");
  editor.flush.resolve(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(editor.draft()).toBe("My revision");
  expect(editor.sent).toEqual([]);
});

it("sends once after the native editor confirms the unchanged draft", async () => {
  using editor = mountComposer();
  vi.advanceTimersByTime(5_000);
  expect(editor.sent).toEqual([]);
  editor.flush.resolve(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(editor.sent).toEqual(["Check the change"]);
});
