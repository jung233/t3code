import {
  MessageId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2TurnItem,
  ReplyProgress,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import { assert, it } from "vite-plus/test";
import { makeAssistantStreamingFilter, makeReplyProgress } from "./assistantStreaming.ts";

type Step =
  // A snapshot at `at` ms, and the text it delivers at once (null when held back).
  | { readonly at: number; readonly text: string; readonly shows: string | null }
  | { readonly at: number; readonly final: string; readonly hidden?: true }
  | { readonly id: string; readonly at: number; readonly text: string; readonly shows: string }
  // Held snapshots due by `idle` ms, delivered whole.
  | { readonly idle: number; readonly shows: ReadonlyArray<string> }
  | { readonly dueAt: number | null };

const createdAt = DateTime.makeUnsafe(0);
const snapshot = (id: string, text: string, streaming: boolean) =>
  ({
    type: "message.updated",
    driver: ProviderDriverKind.make("codex"),
    message: {
      createdBy: "agent",
      creationSource: "provider",
      id: MessageId.make(id),
      threadId: ThreadId.make("thread"),
      runId: null,
      nodeId: null,
      role: "assistant",
      text,
      attachments: [],
      streaming,
      createdAt,
      updatedAt: createdAt,
    },
  }) satisfies ProviderAdapter.ProviderAdapterEvent;
const reasoning = (id: string, text: string, streaming: boolean) =>
  ({
    type: "turn_item.updated",
    driver: ProviderDriverKind.make("codex"),
    turnItem: {
      id: TurnItemId.make(id),
      threadId: ThreadId.make("thread"),
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: streaming ? "running" : "completed",
      title: null,
      startedAt: createdAt,
      completedAt: null,
      updatedAt: createdAt,
      type: "reasoning",
      text,
      streaming,
    },
  }) satisfies ProviderAdapter.ProviderAdapterEvent;
function replyHarness(driverName: string) {
  const driver = ProviderDriverKind.make(driverName);
  const attempt = {
    id: RunAttemptId.make("attempt"),
    runId: RunId.make("run"),
    providerThreadId: ProviderThreadId.make("root"),
  };
  const samples: ReplyProgress[] = [];
  const tracker = makeReplyProgress(
    attempt,
    (sample) => samples.push(sample),
    () => {},
  );
  const turn = {
    id: ProviderTurnId.make("turn"),
    nodeId: NodeId.make("root"),
    runAttemptId: attempt.id,
    providerThreadId: attempt.providerThreadId,
    nativeTurnRef: null,
    ordinal: 1,
    status: "running",
    startedAt: createdAt,
    completedAt: null,
  } satisfies OrchestrationV2ProviderTurn;
  const update = (
    at: number,
    patch: Partial<OrchestrationV2ProviderTurn>,
    responseUsage?: { outputTokens: number; reasoningTokens: number },
  ) =>
    tracker.sample(
      { type: "provider_turn.updated", driver, providerTurn: { ...turn, ...patch }, responseUsage },
      at,
    );
  const send = (
    at: number,
    item: OrchestrationV2TurnItem,
    outputDelta?: { firstAtMs: number; lastAtMs: number },
  ) => tracker.sample({ type: "turn_item.updated", driver, turnItem: item, outputDelta }, at);
  const thought = (text: string) => ({
    ...reasoning("thought", text, true).turnItem,
    providerTurnId: turn.id,
    providerThreadId: attempt.providerThreadId,
    runId: attempt.runId,
  });
  const answer = (text: string) => ({
    ...thought(text),
    type: "assistant_message" as const,
    id: TurnItemId.make("answer"),
    messageId: MessageId.make("answer"),
  });
  tracker.start(10_000);
  update(10_100, {});
  return { update, send, thought, answer, tracker, latest: () => samples.at(-1) };
}

it("measures the first root delta before buffering and divides matched tokens by model time", () => {
  const { update, send, thought, answer, tracker, latest } = replyHarness("codex");
  send(10_125, thought("   "));
  send(10_150, { ...answer("notice"), delivery: "async" });
  send(10_175, { ...thought("child"), providerTurnId: ProviderTurnId.make("other") });
  send(10_200, { ...thought("nested"), parentItemId: TurnItemId.make("tool") });
  assert.equal(latest()?.timing, null);
  send(10_300, thought("一"));
  assert.equal(latest()?.timing?.firstTextAtMs, 10_300);
  send(10_400, thought("一二"));
  assert.equal(tracker.dueAt(), 10_550);
  tracker.flush(10_550);
  assert.equal(latest()?.timing?.activeMs, 100);
  send(11_300, thought("一二三"));
  update(11_320, {}, { outputTokens: 40, reasoningTokens: 40 });
  update(11_340, {}, { outputTokens: 40, reasoningTokens: 40 });
  assert.equal(latest()?.timing?.outputTokens, 40);
  const tool = {
    ...thought(""),
    type: "command_execution" as const,
    id: TurnItemId.make("tool"),
    input: "test",
  };
  send(11_400, tool);
  send(71_400, { ...tool, status: "completed", output: "tool output".repeat(100) });
  send(73_000, answer("一"));
  send(75_000, answer("一二三四五六七八九十"));
  assert.equal(latest()?.timing?.estimatedTokens, 50);
  assert.isUndefined(latest()?.timing?.outputTokens);
  update(75_050, {}, { outputTokens: 20, reasoningTokens: 0 });
  send(76_000, { ...answer("一二三四五六七八九十"), streaming: false, status: "completed" });
  const result = update(78_000, { status: "completed", completedAt: DateTime.makeUnsafe(78_000) });
  assert.isTrue(result.type === "provider_turn.updated");
  if (result.type !== "provider_turn.updated") return;
  const timing = result.providerTurn.replyTiming!;
  assert.deepEqual(timing, latest()?.timing);
  assert.equal(timing.firstTextAtMs - timing.requestedAtMs!, 300);
  assert.equal(timing.activeMs, 3_000);
  assert.equal(timing.outputTokens, 60);
});

it("keeps an earlier estimate separate when only the last response reports usage", () => {
  const { update, send, answer, latest } = replyHarness("codex");
  send(10_300, answer("一"));
  send(11_300, answer("一二三四五"));
  const next = { ...answer("二"), id: TurnItemId.make("second") };
  send(18_000, next);
  send(19_000, { ...next, text: "二三" });
  update(19_050, {}, { outputTokens: 30, reasoningTokens: 10 });
  assert.equal(latest()?.timing?.activeMs, 2_000);
  assert.equal(latest()?.timing?.estimatedTokens, 25);
  assert.isUndefined(latest()?.timing?.outputTokens);
});

it("removes withdrawn text and times the surviving retry from the original dispatch", () => {
  const { update, send, answer, latest } = replyHarness("claude");
  send(10_100, answer("old"));
  send(11_100, answer("old response"));
  send(11_200, { ...answer(""), status: "cancelled", streaming: false });
  assert.equal(latest()?.timing, null);
  assert.equal(latest()?.requestedAtMs, 10_000);
  const retry = { ...answer("new"), id: TurnItemId.make("retry") };
  send(15_000, retry);
  send(15_500, { ...retry, text: "new response" });
  update(15_800, {}, { outputTokens: 12, reasoningTokens: 0 });
  assert.equal(latest()?.timing?.firstTextAtMs, 15_000);
  assert.equal(latest()?.timing?.activeMs, 500);
  assert.equal(latest()?.timing?.outputTokens, 12);
});

it("keeps buffered tail tokens in the response that reported them", () => {
  const { update, send, answer, latest } = replyHarness("codex");
  send(10_500, answer("first"), { firstAtMs: 10_200, lastAtMs: 10_400 });
  update(10_825, {}, { outputTokens: 18, reasoningTokens: 0 });
  send(
    10_850,
    { ...answer("first and last"), streaming: false },
    { firstAtMs: 10_200, lastAtMs: 10_800 },
  );
  assert.equal(latest()?.timing?.activeMs, 600);
  assert.equal(latest()?.timing?.outputTokens, 18);
});

it("uses the first tool input for TTFT and skips tool-only counts and instantaneous answers", () => {
  const { update, send, thought, answer, latest } = replyHarness("codex");
  const command = {
    ...thought(""),
    type: "command_execution" as const,
    id: TurnItemId.make("tool-only"),
    input: "test",
  };
  send(10_100, { ...command, input: "" });
  send(10_450, command);
  update(10_800, {}, { outputTokens: 100, reasoningTokens: 0 });
  send(50_000, { ...command, status: "completed", output: "result" });
  send(51_000, { ...answer("complete"), streaming: false });
  assert.equal(latest()?.timing?.firstTextAtMs, 10_450);
  assert.equal(latest()?.timing?.activeMs, 0);
  assert.isUndefined(latest()?.timing?.outputTokens);
});

it("uses a complete ACP turn report for streamed reasoning and text, ignoring context counters", () => {
  const { update, send, thought, answer, latest } = replyHarness("acp");
  send(10_400, thought("reason"));
  send(10_900, answer("first"));
  update(11_000, { tokenUsage: { usedTokens: 50_000, outputTokens: 4_000, updatedAt: "now" } });
  assert.isUndefined(latest()?.timing?.outputTokens);
  send(11_400, answer("first answer"));
  const result = update(13_500, {
    status: "completed",
    turnTokenUsage: {
      usageStatus: "complete",
      usageScope: "main_agent",
      inputTokens: 200,
      outputTokens: 32,
      reasoningTokens: 17,
      hasSubagents: false,
    },
  });
  assert.isTrue(result.type === "provider_turn.updated");
  if (result.type !== "provider_turn.updated") return;
  assert.equal(result.providerTurn.replyTiming?.outputTokens, 32);
  assert.equal(result.providerTurn.replyTiming?.activeMs, 1_000);
});

it("keeps the first and last token times of a buffered reply and resets on continuation", () => {
  const { update, send, answer, latest } = replyHarness("codex");
  send(10_800, answer("short reply"), { firstAtMs: 10_200, lastAtMs: 10_280 });
  assert.equal(latest()?.timing?.firstTextAtMs, 10_200);
  assert.equal(latest()?.timing?.activeMs, 80);
  const id = ProviderTurnId.make("continuation");
  update(20_000, { id, ordinal: 2 });
  assert.equal(latest()?.timing, null);
  update(20_010, {}, { outputTokens: 800, reasoningTokens: 0 });
  send(20_025, answer("late reply from previous turn"));
  assert.equal(latest()?.providerTurnId, id);
  assert.equal(latest()?.timing, null);
  send(20_400, { ...answer("next"), providerTurnId: id });
  assert.equal(latest()?.timing?.requestedAtMs, 20_000);
  assert.equal(latest()?.timing?.firstTextAtMs, 20_400);
  assert.equal(latest()?.timing?.activeMs, 0);
});

const shown = (event: ProviderAdapter.ProviderAdapterEvent | null) =>
  event?.type === "message.updated"
    ? event.message.text
    : event?.type === "turn_item.updated" && event.turnItem.type === "reasoning"
      ? event.turnItem.text
      : null;

const paragraphCases: ReadonlyArray<{
  readonly name: string;
  readonly mode?: "turn";
  readonly reasoning?: true;
  readonly steps: ReadonlyArray<Step>;
}> = [
  {
    name: "an unfinished code fence",
    steps: [
      { at: 0, text: "A\n\n```ts\nx()", shows: "A\n\n" },
      { dueAt: 800 },
      { idle: 799, shows: [] },
      { idle: 800, shows: ["A\n\n```ts\nx()"] },
      { dueAt: null },
      { at: 1_300, text: "A\n\n```ts\nx()\n```\n\nB", shows: "A\n\n```ts\nx()\n```\n\n" },
    ],
  },
  {
    name: "a list's partial last item",
    steps: [
      { at: 0, text: "Steps:\n\n- one\n- tw", shows: "Steps:\n\n- one\n" },
      { idle: 800, shows: ["Steps:\n\n- one\n- tw"] },
      { at: 1_300, text: "Steps:\n\n- one\n- two\n- th", shows: "Steps:\n\n- one\n- two\n" },
    ],
  },
  {
    name: "an incomplete table row",
    steps: [
      { at: 0, text: "Intro.\n\n| a | b |\n|---|---|\n| 1 |", shows: "Intro.\n\n" },
      { idle: 800, shows: ["Intro.\n\n| a | b |\n|---|---|\n| 1 |"] },
      {
        at: 1_300,
        text: "Intro.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nAfter",
        shows: "Intro.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n",
      },
    ],
  },
  {
    name: "more of the same paragraph after an idle delivery",
    steps: [
      { at: 0, text: "A\n\nB", shows: "A\n\n" },
      { idle: 800, shows: ["A\n\nB"] },
      { at: 900, text: "A\n\nB more", shows: null },
      { idle: 1_699, shows: [] },
      { idle: 1_700, shows: ["A\n\nB more"] },
      { idle: 5_000, shows: [] },
      // Its only boundary is behind what the idle delivery showed.
      { at: 5_100, text: "A\n\nB more and", shows: null },
      { at: 5_200, text: "A\n\nB more and.\n\nC", shows: "A\n\nB more and.\n\n" },
      { at: 5_300, final: "A\n\nB more and.\n\nC." },
      { idle: 10_000, shows: [] },
    ],
  },
  {
    name: "completion at the idle deadline",
    steps: [
      { at: 0, text: "A\n\nB", shows: "A\n\n" },
      { at: 800, final: "A\n\nB." },
      { idle: 800, shows: [] },
    ],
  },
  {
    name: "completion right after an idle delivery at the same instant",
    steps: [
      { at: 0, text: "A\n\nB", shows: "A\n\n" },
      { idle: 800, shows: ["A\n\nB"] },
      { at: 800, final: "A\n\nB." },
      { idle: 5_000, shows: [] },
    ],
  },
  {
    name: "several fast paragraphs inside the throttle",
    steps: [
      { at: 0, text: "A\n\nB", shows: "A\n\n" },
      { at: 100, text: "A\n\nB\n\nC", shows: null },
      { at: 200, text: "A\n\nB\n\nC\n\nD", shows: null },
      { at: 300, text: "A\n\nB\n\nC\n\nD\n\nE", shows: null },
      { idle: 1_099, shows: [] },
      { idle: 1_100, shows: ["A\n\nB\n\nC\n\nD\n\nE"] },
    ],
  },
  {
    name: "two messages due at different times",
    steps: [
      { id: "a", at: 0, text: "A\n\nx", shows: "A\n\n" },
      { id: "b", at: 300, text: "B\n\ny", shows: "B\n\n" },
      { dueAt: 800 },
      { idle: 800, shows: ["A\n\nx"] },
      { dueAt: 1_100 },
      { idle: 1_100, shows: ["B\n\ny"] },
    ],
  },
  {
    name: "empty text",
    steps: [{ at: 0, text: "", shows: null }, { dueAt: null }],
  },
  {
    name: "whitespace-only text",
    steps: [
      { at: 0, text: " \n", shows: null },
      { idle: 800, shows: [" \n"] },
      { idle: 5_000, shows: [] },
    ],
  },
  {
    // Rewrites replace delivered text: shorter at once, same length after the throttle.
    name: "provider rewrites and truncation",
    steps: [
      { at: 0, text: "Original long paragraph.\n\n", shows: "Original long paragraph.\n\n" },
      { at: 1_000, text: "New.\n\n", shows: "New.\n\n" },
      { at: 1_100, text: "Old.\n\n", shows: null },
      { idle: 1_900, shows: ["Old.\n\n"] },
      { at: 2_500, text: "Old", shows: null },
      { idle: 3_300, shows: ["Old"] },
      { at: 4_000, text: "", shows: null },
      { idle: 4_800, shows: [""] },
    ],
  },
  {
    name: "a rewrite that drops an open code fence",
    steps: [
      { at: 0, text: "Intro\n\n```ts\nx()\n", shows: "Intro\n\n" },
      { at: 400, text: "Retry\n\n- a\n- b", shows: "Retry\n\n- a\n" },
    ],
  },
  {
    name: "paragraphs separated by carriage-return line endings",
    steps: [
      { at: 0, text: "Intro\r\rBody", shows: "Intro\r\r" },
      { dueAt: 800 },
      { idle: 800, shows: ["Intro\r\rBody"] },
      { at: 1_200, text: "Intro\r\rBody\r\rNext", shows: "Intro\r\rBody\r\r" },
    ],
  },
  {
    name: "CRLF split across snapshots",
    steps: [
      { at: 0, text: "Intro\r", shows: null },
      { at: 400, text: "Intro\r\nBody", shows: null },
      { at: 800, text: "Intro\r\nBody\r\n\r", shows: "Intro\r\nBody\r\n\r" },
      { at: 1_200, text: "Intro\r\nBody\r\n\r\nNext", shows: "Intro\r\nBody\r\n\r\n" },
      { idle: 2_000, shows: ["Intro\r\nBody\r\n\r\nNext"] },
    ],
  },
  {
    name: "reasoning that keeps growing without a boundary",
    reasoning: true,
    steps: [
      { at: 0, text: "Checking", shows: null },
      { at: 500, text: "Checking the diff", shows: null },
      { idle: 800, shows: ["Checking the diff"] },
      { at: 900, text: "Checking the diff again", shows: null },
      { dueAt: 1_700 },
    ],
  },
  {
    name: "nothing of a browser-complete marker",
    steps: [
      { at: 0, text: "::browser-", shows: null },
      { at: 100, text: '::browser-complete{title="Checked {a} and', shows: null },
      { idle: 900, shows: [] },
      { at: 1_000, final: '::browser-complete{title="Checked {a} and {b}"}\n', hidden: true },
      { at: 1_300, text: '::browser-complete{title="A"} is', shows: null },
      { idle: 2_100, shows: ['::browser-complete{title="A"} is'] },
      { at: 2_200, final: '::browser-complete{title="A"} is like ::browser-complete{title="B"}' },
    ],
  },
  {
    name: "turn mode",
    mode: "turn",
    steps: [{ at: 0, text: "A\n\nB", shows: null }, { dueAt: null }],
  },
];
it.each(paragraphCases)(
  "paragraph streaming holds and idle-delivers $name",
  ({ mode, reasoning: isReasoning, steps }) => {
    const filter = makeAssistantStreamingFilter(mode ?? "paragraph", 800);
    const item = isReasoning ? reasoning : snapshot;
    for (const step of steps) {
      if ("dueAt" in step) assert.equal(filter.nextIdleFlushAt(), step.dueAt);
      else if ("idle" in step)
        assert.deepEqual(filter.takeIdleFlushes(step.idle).map(shown), [...step.shows]);
      else if ("final" in step)
        assert.equal(
          shown(filter.filter(item("m", step.final, false), step.at)),
          step.hidden ? null : step.final,
        );
      else
        assert.equal(
          shown(filter.filter(item("id" in step ? step.id : "m", step.text, true), step.at)),
          step.shows,
        );
    }
  },
);
