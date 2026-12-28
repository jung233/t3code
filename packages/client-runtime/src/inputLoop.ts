import { CommandId, type MessageId, type RunId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2PromptSuggestion,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import type { StartThreadTurnInput } from "./operations/index.ts";
import { msg } from "gt-i18n";
import { deadlineAfter, deadlineStore } from "./clock.ts";

export const INPUT_LOOP_MAX = 20;
const COUNTDOWN = 5;

export type InputLoopPrompt = NonNullable<OrchestrationV2PromptSuggestion>;

export function inputLoopTurn(
  prompt: InputLoopPrompt,
  messageId: MessageId,
  thread: Pick<
    StartThreadTurnInput,
    "threadId" | "runtimeMode" | "interactionMode" | "modelSelection" | "creationSource"
  >,
): StartThreadTurnInput {
  return {
    ...thread,
    // All devices spend the same command receipt. Only the sender whose message appears continues.
    commandId: CommandId.make(`input-loop:${prompt.runId}`),
    expectedLatestRunId: prompt.runId,
    message: { messageId, role: "user", text: prompt.text, attachments: [] },
    dispatchMode: "start",
    waitForSession: false,
    resendAfterSocketLoss: false,
  };
}

export interface InputLoopContext {
  readonly scope: string;
  readonly blocked: boolean;
  readonly latestRun: {
    readonly runId: RunId;
    readonly status: OrchestrationV2Run["status"];
  } | null;
  readonly runs: readonly Pick<OrchestrationV2Run, "id" | "userMessageId">[];
  readonly suggestion: OrchestrationV2PromptSuggestion;
  /** Read the current editor synchronously. Null means it has other content or lost focus. */
  readonly readDraft: () => string | null;
  readonly writeDraft: (text: string) => void;
  readonly send: (
    prompt: InputLoopPrompt,
    stillCurrent: () => boolean,
  ) => Promise<MessageId | null>;
}

export type InputLoopSource = Pick<InputLoopContext, "runs" | "suggestion" | "blocked" | "send">;

export interface InputLoopState {
  readonly phase: "off" | "configure" | "waiting" | "countdown" | "sending" | "failed" | "complete";
  readonly limit: number;
  readonly sent: number;
  readonly seconds: number;
}

const initial: InputLoopState = { phase: "off", limit: 3, sent: 0, seconds: 0 };

export const inputLoopLabels = {
  name: msg("Input Loop"),
  limit: msg("Send limit"),
  less: msg("Decrease send limit"),
  more: msg("Increase send limit"),
  start: msg("Start"),
  cancel: msg("Cancel"),
  close: msg("Close"),
};

export function inputLoopStatus({ phase, seconds }: InputLoopState) {
  switch (phase) {
    case "countdown":
      return msg`Sending in ${{ seconds }}s`;
    case "sending":
      return msg("Sending…");
    case "waiting":
      return msg("Waiting for a suggestion…");
    case "failed":
      return msg("Send unconfirmed. Check the conversation.");
    case "complete":
      return msg("Loop complete");
    default:
      return msg("Each suggestion sends automatically after 5 seconds.");
  }
}

export function inputLoopActive({ phase }: InputLoopState) {
  return phase === "waiting" || phase === "countdown" || phase === "sending";
}

export function inputLoopAvailable(run: InputLoopContext["latestRun"] | undefined) {
  const status = run?.status;
  return (
    status === "completed" ||
    status === "running" ||
    status === "starting" ||
    status === "preparing"
  );
}

/** One foreground composer owns the clock. Drafts survive cancellation, the clock never persists. */
export function createInputLoop() {
  const listeners = new Set<() => void>();
  let state = initial;
  let host: InputLoopContext | undefined;
  let source: RunId | undefined;
  let pending: InputLoopPrompt | undefined;
  let accepted: MessageId | undefined;
  let unsubscribe: (() => void) | undefined;

  function schedule(ms: number, onDeadline: (deadline: number) => void) {
    unsubscribe?.();
    const deadline = deadlineAfter(ms);
    unsubscribe = deadlineStore(deadline).subscribe(() => onDeadline(deadline));
  }

  function publish(next: InputLoopState) {
    state = next;
    for (const notify of listeners) notify();
  }

  function finish(phase: "off" | "failed" | "complete") {
    unsubscribe?.();
    unsubscribe = undefined;
    pending = undefined;
    accepted = undefined;
    source = undefined;
    if (state.phase !== phase) publish({ ...state, phase, seconds: 0 });
  }

  function stop() {
    finish("off");
  }

  function matches(context: InputLoopContext, offer: InputLoopPrompt) {
    return (
      !context.blocked &&
      context.latestRun?.status === "completed" &&
      context.latestRun.runId === offer.runId &&
      context.suggestion?.runId === offer.runId &&
      context.suggestion.text === offer.text &&
      context.readDraft() === offer.text
    );
  }

  function tick(offer: InputLoopPrompt, deadline: number) {
    if (pending !== offer || state.phase !== "countdown") return;
    // Stop on a missed foreground tick, including a suspended client waking up.
    if (!host || !matches(host, offer) || deadlineAfter(0) - deadline > 1000) return stop();
    if (state.seconds > 1) {
      schedule(1000, (next) => tick(offer, next));
      publish({ ...state, seconds: state.seconds - 1 });
      return;
    }
    publish({ ...state, phase: "sending", seconds: 0 });
    if (pending !== offer) return;
    schedule(15_000, () => finish("failed"));
    void host
      .send(offer, () => pending === offer && !!host && matches(host, offer))
      .then(
        (messageId) => {
          if (pending !== offer) return;
          if (!messageId) return finish("failed");
          accepted = messageId;
          reconcile();
        },
        () => {
          if (pending === offer) finish("failed");
        },
      );
  }

  function reconcile() {
    const current = host;
    if (!current || !source) return;
    const run = current.latestRun;
    if (state.phase === "sending" && pending) {
      if (accepted && run && run.runId !== source) {
        const next = current.runs.findLast((item) => item.id === run.runId);
        if (!next) return;
        if (next.userMessageId !== accepted || current.readDraft() !== pending.text) return stop();
        unsubscribe?.();
        unsubscribe = undefined;
        pending = undefined;
        accepted = undefined;
        source = run.runId;
        current.writeDraft("");
        const sent = state.sent + 1;
        publish({ ...state, phase: "waiting", sent });
        if (sent >= state.limit) return finish("complete");
      } else {
        if (current.blocked || current.readDraft() !== pending.text) stop();
        return;
      }
    }
    if (current.blocked || !inputLoopAvailable(run) || run?.runId !== source) return stop();
    if (pending) {
      if (!matches(current, pending)) stop();
      return;
    }
    if (current.readDraft() !== "") return stop();
    const prediction = current.suggestion;
    if (run.status !== "completed" || prediction?.runId !== source) return;
    const text = prediction.text.trim();
    // Slash commands belong to the interactive composer, including commands that open another thread.
    if (!text || text.startsWith("/") || text !== prediction.text) return stop();
    const offer = { runId: source, text };
    pending = offer;
    current.writeDraft(text);
    schedule(1000, (next) => tick(offer, next));
    publish({ ...state, phase: "countdown", seconds: COUNTDOWN });
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => state,
    update(context: InputLoopContext) {
      if (host?.scope !== context.scope) stop();
      host = context;
      reconcile();
    },
    configure() {
      if (state.phase !== "off" && state.phase !== "complete" && state.phase !== "failed")
        return stop();
      publish({ ...initial, limit: state.limit, phase: "configure" });
    },
    setLimit(limit: number) {
      if (
        state.phase === "configure" &&
        Number.isInteger(limit) &&
        limit >= 1 &&
        limit <= INPUT_LOOP_MAX
      ) {
        publish({ ...state, limit });
      }
    },
    start() {
      if (
        state.phase !== "configure" ||
        !host ||
        host.blocked ||
        !inputLoopAvailable(host.latestRun) ||
        host.readDraft() !== ""
      )
        return;
      source = host.latestRun?.runId;
      publish({ ...state, phase: "waiting" });
      reconcile();
    },
    stop,
  };
}

export type InputLoop = ReturnType<typeof createInputLoop>;
