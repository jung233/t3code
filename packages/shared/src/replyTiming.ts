import type { OrchestrationV2TurnItem, ReplyTiming } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

// Quarter-token units keep the estimate independent of how the provider chunks a reply.
function textWeight(text: string) {
  let weight = 0;
  for (const char of text) {
    weight += char > "\u02ff" ? 4 : /[a-zA-Z0-9\s]/.test(char) ? 1 : 2;
  }
  return weight;
}

interface Segment {
  readonly first: number;
  readonly last: number;
  readonly text: string;
  readonly weight: number;
  readonly activeMs: number;
  readonly generated: number;
}

/** One root turn. Each continuous stretch of text contributes its own token and time deltas. */
export function makeReplyTiming() {
  const segments = new Map<string, Segment>();
  const placeholders = new Set<string>();
  let current: string | undefined;
  let mixed = false;
  let reasoning = false;
  function observe(item: OrchestrationV2TurnItem, source: "provider" | "history") {
    if (item.type !== "assistant_message") {
      if (item.type === "user_message") return false;
      if (item.type === "reasoning") reasoning = true;
      else mixed = true;
      if (source === "provider") current = undefined;
      return false;
    }
    if (item.delivery === "async" || item.status === "cancelled") {
      mixed = true;
      return segments.delete(item.id);
    }
    const previous = segments.get(item.id);
    if (!item.text.trimStart()) {
      placeholders.add(item.id);
      return segments.delete(item.id);
    }
    const at = DateTime.toEpochMillis(item.updatedAt);
    if (previous && (at < previous.last || previous.text === item.text)) return false;
    // Older snapshots carry only the item's start. A placeholder seen locally gives a better bound.
    const first =
      previous?.first ??
      (source === "history" && item.startedAt && !placeholders.has(item.id)
        ? Math.min(at, DateTime.toEpochMillis(item.startedAt))
        : at);
    const appending = previous && item.text.slice(0, previous.text.length) === previous.text;
    const weight = appending
      ? previous.weight + textWeight(item.text.slice(previous.text.length))
      : textWeight(item.text);
    const tokens = Math.max(1, Math.round(weight / 4));
    const continuing = current === item.id && previous;
    const elapsed = continuing ? at - previous.last : previous ? 0 : at - first;
    // A first packet may already contain several tokens. Its delivery starts the clock.
    const generated = continuing
      ? Math.max(0, previous.generated + tokens - Math.max(1, Math.round(previous.weight / 4)))
      : (previous?.generated ?? (elapsed > 0 ? tokens - 1 : 0));
    segments.set(item.id, {
      first,
      last: at,
      text: item.text,
      weight,
      activeMs: (previous?.activeMs ?? 0) + elapsed,
      generated,
    });
    current = item.id;
    return true;
  }
  function snapshot(): ReplyTiming | null {
    if (segments.size === 0) return null;
    let firstTextAtMs = Infinity;
    let activeMs = 0;
    let estimatedTokens = 0;
    for (const part of segments.values()) {
      firstTextAtMs = Math.min(firstTextAtMs, part.first);
      if (part.activeMs === 0) continue;
      activeMs += part.activeMs;
      estimatedTokens += part.generated;
    }
    return {
      firstTextAtMs,
      activeMs,
      estimatedTokens,
      ...(!mixed && segments.size === 1 ? { singleReply: true as const } : {}),
      ...(reasoning ? { hasReasoning: true as const } : {}),
    };
  }
  return { observe, snapshot };
}
