import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { msg, type M } from "gt-i18n";

import {
  deriveLatestContextWindowSnapshot,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
} from "./contextWindow.ts";
import type { ThreadStructure } from "./models.ts";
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
}

export function replySpeedLabel(speed: ReplySpeed, m: M, locale: string | undefined) {
  const time =
    speed.firstTextMs < 1000
      ? `${speed.firstTextMs} ms`
      : `${formatNumber(speed.firstTextMs / 1000, locale)} s`;
  const first = m(msg`First token ${{ time }}`);
  if (speed.tps === null) return first;
  return `${first} · ${speed.estimated ? "≈" : ""}${formatNumber(speed.tps, locale)} TPS`;
}

// Bound work on long streams. Count wide scripts separately from Latin text and code.
function estimateTokens(text: string) {
  const sample = text.slice(-512);
  let weight = 0;
  for (const char of sample) {
    weight += char > "\u02ff" ? 1 : /[a-zA-Z0-9\s]/.test(char) ? 0.25 : 0.5;
  }
  return sample.length === 0 ? 0 : Math.round((weight * text.length) / sample.length);
}

type Projection = Pick<
  OrchestrationV2ThreadProjection,
  "thread" | "providerTurns" | "attempts" | "runs" | "turnItems"
>;

function replySource(projection: Projection) {
  const activeId = projection.thread.activeProviderThreadId;
  const run = projection.runs.findLast(
    (entry) => entry.status !== "rolled_back" && entry.startedAt !== null,
  );
  if (!run || activeId === null) return null;
  const attempt = projection.attempts.findLast(
    (entry) =>
      entry.runId === run.id &&
      entry.providerThreadId === activeId &&
      entry.status !== "superseded",
  );
  if (!attempt) return null;
  const turn = projection.providerTurns.findLast(
    (entry) => entry.providerThreadId === activeId && entry.runAttemptId === attempt.id,
  );
  if (!turn?.startedAt || turn.promptDropped || turn.turnTokenUsage?.localCommand) return null;
  const start = DateTime.toEpochMillis(turn.startedAt);
  let firstIndex = -1;
  let lastIndex = -1;
  let previousTokens = 0;
  let lastText = "";
  for (let index = 0; index < projection.turnItems.length; index++) {
    const item = projection.turnItems[index]!;
    if (
      item.providerTurnId !== turn.id ||
      item.type !== "assistant_message" ||
      item.delivery === "async" ||
      item.status === "cancelled" ||
      item.startedAt === null ||
      (!item.streaming && !item.text.trim())
    )
      continue;
    if (firstIndex < 0) firstIndex = index;
    previousTokens += estimateTokens(lastText);
    lastText = item.text;
    lastIndex = index;
  }
  if (firstIndex < 0) return null;
  return { firstIndex, start, lastIndex, previousTokens, turn };
}

// Structural changes select the active reply. A text delta reads only its current item.
export function makeReplySpeedSelector() {
  let previous: ThreadStructure | null = null;
  let source: ReturnType<typeof replySource> = null;
  let lastSample = -Infinity;
  let speed: ReplySpeed | null = null;
  let observed: { id: string; first: number | null } | null = null;
  return (projection: Projection | null, structure: ThreadStructure | null): ReplySpeed | null => {
    if (structure !== previous) {
      previous = structure;
      source = projection && replySource(projection);
      lastSample = -Infinity;
      speed = null;
    }
    if (!projection || !source) {
      observed = null;
      return null;
    }
    const { firstIndex, start, lastIndex, previousTokens, turn } = source;
    const initial = projection.turnItems[firstIndex];
    if (initial?.type !== "assistant_message" || !initial.startedAt) return null;
    if (observed?.id !== initial.id) {
      observed = {
        id: initial.id,
        first: initial.text.trimStart() ? DateTime.toEpochMillis(initial.startedAt) : null,
      };
    } else if (observed.first === null && initial.text.trimStart()) {
      // An empty streaming placeholder can precede the first text delta.
      observed.first = DateTime.toEpochMillis(initial.updatedAt);
    }
    const first = observed.first;
    if (first === null || first < start) return null;
    const item = projection.turnItems[lastIndex];
    if (
      item?.type !== "assistant_message" ||
      item.providerTurnId !== turn.id ||
      (!previousTokens && !item.text.trimStart())
    )
      return null;
    const end = DateTime.toEpochMillis(item.completedAt ?? item.updatedAt);
    if (item.streaming && end >= lastSample && end - lastSample < 500) return speed;
    lastSample = end;
    const usage = turn.turnTokenUsage;
    const reported =
      usage?.usageStatus === "complete" && turn.completedAt !== null
        ? usage.outputTokens - (usage.reasoningTokens ?? 0)
        : null;
    const tokens = reported ?? previousTokens + estimateTokens(item.text);
    const elapsed = end - first;
    speed = {
      firstTextMs: first - start,
      tps:
        tokens > 1 && elapsed >= (reported === null ? 500 : 100)
          ? Math.round(((tokens - 1) * 10_000) / elapsed) / 10
          : null,
      estimated: reported === null,
    };
    return speed;
  };
}
