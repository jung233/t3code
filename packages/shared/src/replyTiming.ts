import type { OrchestrationV2TurnItem, ReplyTiming } from "@t3tools/contracts/orchestrationV2";
import type { TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
import * as DateTime from "effect/DateTime";

// Quarter-token units keep the estimate independent of how the provider chunks a reply.
function textWeight(text: string) {
  let weight = 0;
  for (const char of text) {
    weight += char > "\u02ff" ? 4 : /[a-zA-Z0-9\s]/.test(char) ? 1 : 2;
  }
  return weight;
}

function modelText(item: OrchestrationV2TurnItem) {
  switch (item.type) {
    case "assistant_message":
      return item.delivery === "async" ? undefined : item.text;
    case "reasoning":
      return item.text;
    case "proposed_plan":
      return item.markdown;
  }
}

function isToolInput(item: OrchestrationV2TurnItem): boolean {
  switch (item.type) {
    case "command_execution":
      return item.input.trim().length > 0;
    case "dynamic_tool":
      return (
        !!item.toolName ||
        (typeof item.input === "string"
          ? item.input.trim().length > 0
          : item.input != null &&
            typeof item.input === "object" &&
            Object.keys(item.input).length > 0)
      );
    case "file_search":
      return !!item.pattern?.trim();
    case "web_search":
      return item.patterns?.some((query) => query.trim().length > 0) ?? false;
    case "file_change":
      return !!item.fileName;
    case "subagent":
      return !!item.prompt.trim();
    default:
      return false;
  }
}

interface Block {
  id: string;
  text: string;
  first: number;
  last: number;
  weight: number;
  baseWeight: number;
  reasoning: boolean;
}

interface DecodeWindow {
  blocks: Block[];
  report?: { output: number; reasoning: number };
}

function observedTokens(output: number, reasoning: number | undefined, sawReasoning: boolean) {
  // Some agents report hidden reasoning in output even when only the answer streamed.
  return sawReasoning ? output : Math.max(0, output - (reasoning ?? 0));
}

/** One root provider turn. A tool or request boundary ends a decoding interval. */
export function makeReplyTiming(requestedAtMs?: number) {
  const blocks = new Map<string, Block>();
  const placeholders = new Set<string>();
  const tools = new Set<string>();
  const windows: DecodeWindow[] = [];
  let current: DecodeWindow | undefined;
  let firstToolAt = Infinity;
  let incomplete = false;

  function observe(
    item: OrchestrationV2TurnItem,
    source: number | "history",
    delta?: { readonly firstAtMs: number; readonly lastAtMs: number },
  ) {
    if (item.parentItemId !== null) return false;
    const history = source === "history";
    const now = history ? DateTime.toEpochMillis(item.updatedAt) : (delta?.lastAtMs ?? source);
    const text = modelText(item);
    if (item.status === "cancelled") {
      // A retried stream can withdraw its earlier text with an empty cancelled snapshot.
      if (text?.trim() !== "" || !blocks.delete(item.id)) return false;
      for (const span of windows) {
        if (!span.blocks.some((block) => block.id === item.id)) continue;
        span.blocks = span.blocks.filter((block) => block.id !== item.id);
        delete span.report;
      }
      current = undefined;
      incomplete = true;
      return true;
    }
    if (text === undefined) {
      if (tools.has(item.id)) return false;
      if (isToolInput(item)) {
        tools.add(item.id);
        const at = history && item.startedAt ? DateTime.toEpochMillis(item.startedAt) : now;
        if (!current && !windows.at(-1)?.report) incomplete = true;
        current = undefined;
        if (at >= firstToolAt) return false;
        firstToolAt = at;
        return true;
      }
      if (
        item.type === "approval_request" ||
        item.type === "user_input_request" ||
        item.type === "compaction" ||
        item.type === "error"
      )
        current = undefined;
      return false;
    }

    const previous = blocks.get(item.id);
    if (previous && (now < previous.last || previous.text === text)) return false;
    if (!text.trimStart()) {
      placeholders.add(item.id);
      return false;
    }
    const weight =
      previous && text.startsWith(previous.text)
        ? previous.weight + textWeight(text.slice(previous.text.length))
        : textWeight(text);
    const reasoning = item.type === "reasoning";
    if (previous && delta?.firstAtMs === previous.first) {
      // The coalescer can release the tail of a block after its usage report.
      previous.text = text;
      previous.last = now;
      previous.weight = weight;
      return true;
    }
    const last = current?.blocks.at(-1);
    // A thought followed by a plan or answer is one continuous model response.
    if (!current || (last?.id !== item.id && !last?.reasoning && !reasoning)) {
      current = { blocks: [] };
      windows.push(current);
    }
    if (previous && current.blocks.includes(previous)) {
      previous.text = text;
      previous.last = now;
      previous.weight = weight;
    } else {
      const first = delta
        ? Math.min(now, delta.firstAtMs)
        : history && !previous && item.startedAt && !placeholders.has(item.id)
          ? Math.min(now, DateTime.toEpochMillis(item.startedAt))
          : now;
      const block = {
        id: item.id,
        text,
        weight,
        first,
        last: now,
        reasoning,
        baseWeight: previous?.weight ?? 0,
      };
      current.blocks.push(block);
      blocks.set(item.id, block);
    }
    return true;
  }

  // Each report describes the latest model response. Earlier gaps keep their own estimates.
  function recordResponse(output: number, reasoning = 0) {
    const span = windows.at(-1);
    if (!span?.blocks.length || span.report || output <= 0) return false;
    span.report = { output, reasoning };
    current = undefined;
    return true;
  }

  function snapshot(usage?: TurnTokenUsage): ReplyTiming | null {
    let firstAt = firstToolAt;
    let activeMs = 0;
    let estimate = 0;
    let hasReasoning = false;
    let covered = !incomplete;
    let allReported = true;
    let hidden = 0;
    for (const span of windows) {
      let first = Infinity;
      let last = -Infinity;
      let weight = 0;
      let reasoning = false;
      for (const block of span.blocks) {
        first = Math.min(first, block.first);
        last = Math.max(last, block.last);
        weight += block.weight - block.baseWeight;
        reasoning ||= block.reasoning;
      }
      firstAt = Math.min(firstAt, first);
      if (last <= first || weight <= 0) {
        covered = false;
        continue;
      }
      activeMs += last - first;
      hasReasoning ||= reasoning;
      const report = span.report;
      const count = report ? observedTokens(report.output, report.reasoning, reasoning) : 0;
      if (report) hidden += report.output - count;
      if (!count) allReported = false;
      estimate += count || Math.max(1, Math.round(weight / 4));
    }
    if (!Number.isFinite(firstAt)) return null;
    const complete =
      covered && activeMs > 0 && usage?.usageStatus === "complete" && !usage.localCommand
        ? Math.max(
            0,
            usage.outputTokens - (hasReasoning ? hidden : (usage.reasoningTokens ?? hidden)),
          )
        : 0;
    const outputTokens = allReported ? estimate : complete;
    return {
      ...(requestedAtMs === undefined ? {} : { requestedAtMs }),
      firstTextAtMs: firstAt,
      activeMs,
      estimatedTokens: estimate,
      ...(outputTokens > 0 ? { outputTokens } : {}),
      ...(windows.length === 1 && tools.size === 0 ? { singleReply: true as const } : {}),
      ...(hasReasoning ? { hasReasoning: true as const } : {}),
    };
  }
  return { observe, recordResponse, snapshot };
}
