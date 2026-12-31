import type {
  OrchestrationV2ThreadProjection,
  ReplyProgress,
  ReplyTiming,
} from "@t3tools/contracts/orchestrationV2";
import { makeReplyTiming } from "@t3tools/shared/replyTiming";
import * as DateTime from "effect/DateTime";
import { msg, type M } from "gt-i18n";

import {
  deriveLatestContextWindowSnapshot,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
} from "./contextWindow.ts";
import type { ThreadStructure } from "./models.ts";
import { resolveActiveThreadRun } from "./threadWorkflows.ts";
import { formatContextWindowTokens, formatNumber } from "./usageNumbers.ts";

export { formatContextWindowTokens };

export function selectComposerContext(projection: ThreadStructure | null) {
  if (!projection) return null;
  const activeId = projection.thread.activeProviderThreadId;
  const provider = projection.providerThreads.find((entry) => entry.id === activeId);
  const usage = latestProviderTurnTokenUsage(
    keptProviderTurns(projection).filter((turn) => turn.providerThreadId === activeId),
    projection,
    provider,
  );
  const snapshot = deriveLatestContextWindowSnapshot(projection.visibleTurnItems, usage, provider);
  if (snapshot === null) return null;
  const { usedTokens, maxTokens, usedPercentage } = snapshot;
  return {
    usedTokens,
    maxTokens: maxTokens != null && maxTokens > 0 ? maxTokens : null,
    percent: usedPercentage === null ? null : Math.round(usedPercentage),
  };
}

export type ContextMeter = NonNullable<ReturnType<typeof selectComposerContext>>;

export function contextMeterTone(percent: number | null) {
  if (percent !== null && percent >= 90) return "critical";
  if (percent !== null && percent >= 80) return "warning";
  return "normal";
}

export function contextMeterLabels(meter: ContextMeter, m: M, locale: string | undefined) {
  const usedTokens = formatContextWindowTokens(meter.usedTokens, locale);
  const heading = m(msg("Context window"));
  const percent = meter.percent === null ? null : m(msg`${{ used: meter.percent }}% used`);
  const tokens =
    meter.maxTokens === null
      ? m(msg`${{ usedTokens }} tokens used`)
      : m(
          msg`${{ used: usedTokens }} of ${{ max: formatContextWindowTokens(meter.maxTokens, locale) }} tokens`,
        );
  return {
    heading,
    percent,
    tokens,
    label: [heading, percent, tokens].filter(Boolean).join(" · "),
  };
}

export interface ReplySpeed {
  readonly firstTextMs: number;
  readonly tps: number | null;
  readonly estimated: boolean;
  readonly waiting?: true;
}

export function replySpeedLabel(speed: ReplySpeed, m: M, locale: string | undefined) {
  const time =
    speed.firstTextMs < 1000
      ? `${speed.firstTextMs} ms`
      : `${formatNumber(speed.firstTextMs / 1000, locale)} s`;
  const first = m(msg`First token ${{ time }}`);
  if (speed.waiting) return `${first}…`;
  if (speed.tps === null) return first;
  return `${first} · ${speed.estimated ? "≈" : ""}${formatNumber(speed.tps, locale)} TPS`;
}

type Projection = Pick<
  OrchestrationV2ThreadProjection,
  "thread" | "providerTurns" | "attempts" | "runs" | "turnItems"
>;

function replySource(projection: Projection) {
  // Queue reordering can start a lower ordinal after a higher one.
  const run =
    resolveActiveThreadRun(projection) ??
    projection.runs.reduce<Projection["runs"][number] | null>(
      (latest, entry) =>
        entry.status !== "rolled_back" &&
        entry.status !== "queued" &&
        entry.startedAt &&
        (!latest?.startedAt ||
          entry.startedAt.epochMilliseconds >= latest.startedAt.epochMilliseconds)
          ? entry
          : latest,
      null,
    );
  if (!run?.startedAt) return null;
  const activeId = run.providerThreadId ?? projection.thread.activeProviderThreadId;
  const attempt = projection.attempts.findLast(
    (entry) =>
      entry.runId === run.id &&
      (run.activeAttemptId === null || entry.id === run.activeAttemptId) &&
      entry.providerThreadId === activeId &&
      entry.status !== "superseded",
  );
  if (!attempt) return null;
  let turn: Projection["providerTurns"][number] | undefined;
  let continuation = false;
  for (const entry of projection.providerTurns) {
    if (entry.providerThreadId !== activeId || entry.runAttemptId !== attempt.id) continue;
    if (turn) continuation = true;
    if (!turn || entry.ordinal > turn.ordinal) turn = entry;
  }
  if (turn?.promptDropped || turn?.turnTokenUsage?.localCommand) return null;
  // Older servers lack a dispatch timestamp. Continuations share a run attempt.
  const start = DateTime.toEpochMillis(
    (continuation && turn?.startedAt ? turn.startedAt : attempt.startedAt) ?? run.startedAt,
  );
  const running =
    run.status === "running" &&
    attempt.status === "running" &&
    (!turn || turn.status === "running" || turn.status === "pending");
  return { start, turn, running };
}

function speedFromTiming(
  timing: ReplyTiming,
  start: number,
  turn: Projection["providerTurns"][number],
): ReplySpeed | null {
  const firstTextMs = timing.firstTextAtMs - (timing.requestedAtMs ?? start);
  if (firstTextMs < 0) return null;
  const usage = turn.turnTokenUsage;
  // Legacy host snapshots measured visible text only.
  const legacy =
    timing.requestedAtMs === undefined &&
    timing.singleReply &&
    turn.status === "completed" &&
    usage?.usageStatus === "complete" &&
    (!timing.hasReasoning || usage.reasoningTokens !== undefined)
      ? usage.outputTokens - (usage.reasoningTokens ?? 0)
      : 0;
  const reported = timing.outputTokens ?? legacy;
  const estimated = reported <= 0;
  const tokens = estimated ? timing.estimatedTokens : reported;
  return {
    firstTextMs,
    tps:
      tokens > 0 && timing.activeMs > 0
        ? Math.round((tokens * 10_000) / timing.activeMs) / 10
        : null,
    estimated,
  };
}

export function makeReplySpeedSelector() {
  let previous: ThreadStructure | null = null;
  let source: ReturnType<typeof replySource> = null;
  let history = makeReplyTiming();
  let lastIndex = -1;
  return (
    projection: Projection | null,
    structure: ThreadStructure | null,
    progress?: ReplyProgress,
  ): ReplySpeed | { waitingSince: number } | null => {
    const changed = structure !== previous;
    if (changed) {
      previous = structure;
      const previousId = source?.turn?.id;
      source = projection && replySource(projection);
      if (source?.turn?.id !== previousId) history = makeReplyTiming();
    }
    if (!projection || !source) return null;
    const { start, turn, running } = source;
    const sample = turn && progress?.providerTurnId === turn.id ? progress : undefined;
    const waiting = running ? { waitingSince: sample?.requestedAtMs ?? start } : null;
    if (!turn) return null;
    if (turn.replyTiming) return speedFromTiming(turn.replyTiming, start, turn);
    if (sample && running) {
      return sample.timing ? speedFromTiming(sample.timing, start, turn) : waiting;
    }
    // Older hosts and stored turns have only timeline timestamps. Read the current row on a delta.
    if (changed) {
      lastIndex = -1;
      for (let i = 0; i < projection.turnItems.length; i++) {
        const item = projection.turnItems[i]!;
        if (
          item.providerTurnId !== turn.id ||
          (item.type === "assistant_message" && item.delivery === "async")
        )
          continue;
        history.observe(item, "history");
        if ("streaming" in item && item.streaming) lastIndex = i;
      }
    } else {
      const item = projection.turnItems[lastIndex];
      if (item?.providerTurnId === turn.id) history.observe(item, "history");
    }
    const timing = history.snapshot(turn.status === "completed" ? turn.turnTokenUsage : undefined);
    return timing ? speedFromTiming(timing, start, turn) : waiting;
  };
}
