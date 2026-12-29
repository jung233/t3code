import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  mobileThreadAccessory,
  openMobileSideChatDraft,
  resolveSideThreadOpenTarget,
  sideThreadKindOf,
  sideThreadOpenIntentOf,
} from "./sideThread.ts";

const parentThreadId = ThreadId.make("parent");

describe("mobile side chats", () => {
  it("shows previous chats on load and restores them when background work closes", () => {
    expect(mobileThreadAccessory(null, false, true)).toBeNull();
    expect(mobileThreadAccessory(null, true, true)).toBe("side-chats");
    expect(mobileThreadAccessory("background", true, true)).toBe("background");
    expect(mobileThreadAccessory("background", true, false)).toBe("side-chats");
    expect(mobileThreadAccessory("collapsed", true, true)).toBe("collapsed");
    expect(mobileThreadAccessory("side-chats", false, false)).toBeNull();
  });

  const environmentId = EnvironmentId.make("local");
  const source = { environmentId, threadId: parentThreadId };
  const target = { environmentId, threadId: ThreadId.make("side") };
  const citation = {
    version: 1 as const,
    ...source,
    messageId: MessageId.make("reply"),
    text: "第二段",
    start: 6,
    end: 9,
    prefix: "第二段，选中",
    suffix: "结束",
  };
  const scenario = () => {
    const calls: string[] = [];
    const input: Parameters<typeof openMobileSideChatDraft>[0] = {
      source,
      target,
      citation,
      fork: async (ref) => {
        calls.push("fork:" + ref.threadId);
        return true;
      },
      insert: (ref, quote) => {
        calls.push("quote:" + ref.threadId);
        expect(quote).toEqual(citation);
        return true;
      },
      waitForShell: async (ref) => {
        calls.push("shell:" + ref.threadId);
        return true;
      },
      stillOnSource: () => true,
      open: (ref) => {
        calls.push("open:" + ref.threadId);
      },
    };
    return { calls, input };
  };

  it("keeps the exact occurrence in the new composer and opens only once on a double tap", async () => {
    const { calls, input } = scenario();
    await Promise.all([openMobileSideChatDraft(input), openMobileSideChatDraft(input)]);
    expect(calls).toEqual(["fork:side", "quote:side", "shell:side", "open:side"]);
  });

  it("rejects stale selections, a different host and the parent's own composer", async () => {
    const { calls, input } = scenario();
    await openMobileSideChatDraft({
      ...input,
      citation: { ...citation, threadId: target.threadId },
    });
    await openMobileSideChatDraft({
      ...input,
      target: { ...target, environmentId: EnvironmentId.make("other") },
    });
    await openMobileSideChatDraft({ ...input, target: source });
    expect(calls).toEqual([]);
  });

  it("keeps an unsent draft for a delayed shell and respects navigation away", async () => {
    const { calls, input } = scenario();
    expect(await openMobileSideChatDraft({ ...input, waitForShell: async () => false })).toBe(
      "delayed",
    );
    expect(calls).toEqual(["fork:side", "quote:side"]);
    const next = scenario();
    await openMobileSideChatDraft({ ...next.input, stillOnSource: () => false });
    expect(next.calls).toEqual(["fork:side", "quote:side", "shell:side"]);
  });

  it("releases the source after unsuccessful creation or an oversized quote", async () => {
    const { calls, input } = scenario();
    await openMobileSideChatDraft({ ...input, fork: async () => false });
    expect(calls).toEqual([]);
    expect(await openMobileSideChatDraft({ ...input, insert: () => false })).toBe("quote-failed");
    expect(calls).toEqual(["fork:side"]);
    await openMobileSideChatDraft(input);
    expect(calls.at(-1)).toBe("open:side");
  });
});

const lineage = (
  overrides: Partial<{
    parentThreadId: ThreadId | null;
    relationshipToParent: "fork" | "subagent" | null;
    sideChat: boolean;
  }>,
) => ({
  lineage: {
    rootThreadId: parentThreadId,
    parentThreadId,
    relationshipToParent: null,
    forkedFrom: null,
    ...overrides,
  },
});

describe("sideThreadKindOf", () => {
  it.each([
    ["a side chat", lineage({ relationshipToParent: "fork", sideChat: true }), "side-chat"],
    ["an app subagent", { ...lineage({ relationshipToParent: "subagent" }) }, "subagent"],
    [
      "a provider's own subagent",
      { ...lineage({ relationshipToParent: "subagent" }), creationSource: "provider" as const },
      "provider-subagent",
    ],
    ["a fork", lineage({ relationshipToParent: "fork" }), null],
  ])("classifies %s", (_name, thread, kind) => {
    expect(sideThreadKindOf(thread as Parameters<typeof sideThreadKindOf>[0])).toBe(kind);
  });
});

describe("resolveSideThreadOpenTarget", () => {
  it.each([
    // preference, intent, panelAvailable, target
    ["panel", "primary", true, "panel"],
    ["panel", "alternate", true, "main"],
    // The context menu names a place, whatever the preference.
    ["panel", "main", true, "main"],
    // With no panel to open in, every way of asking lands on the main view.
    ["panel", "primary", false, "main"],
  ] as const)(
    "prefers %s, asked %s, panel %s: opens in %s",
    (preference, intent, panelAvailable, target) => {
      expect(resolveSideThreadOpenTarget({ preference, intent, panelAvailable })).toBe(target);
    },
  );
});

describe("sideThreadOpenIntentOf", () => {
  const plain = { metaKey: false, ctrlKey: false, button: 0 };

  it("takes the platform's modifier and the middle button as the other place", () => {
    expect(sideThreadOpenIntentOf(plain, true)).toBe("primary");
    expect(sideThreadOpenIntentOf({ ...plain, metaKey: true }, true)).toBe("alternate");
    expect(sideThreadOpenIntentOf({ ...plain, ctrlKey: true }, false)).toBe("alternate");
    expect(sideThreadOpenIntentOf({ ...plain, button: 1 }, false)).toBe("alternate");
    // A key press has no button.
    expect(sideThreadOpenIntentOf({ metaKey: true, ctrlKey: false }, true)).toBe("alternate");
  });
});
