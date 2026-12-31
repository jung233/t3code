import { useAtomValue } from "@effect/atom-react";
import {
  contextMeterLabels,
  contextMeterTone,
  replySpeedLabel,
  selectComposerContext,
  type ReplySpeed,
} from "@t3tools/client-runtime/state/composer-usage";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react";
import { GaugeIcon } from "lucide-react";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";
import { environmentThreadDetails } from "~/state/threads";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ComposerControl, type ComposerControlSize } from "./ComposerControl";

export function ComposerUsage({
  threadRef,
  size,
}: {
  threadRef: ScopedThreadRef;
  size: ComposerControlSize;
}) {
  const meter = useAtomValue(
    environmentThreadDetails.structureValueAtom(threadRef, selectComposerContext),
  );
  const speed = useAtomValue(environmentThreadDetails.replySpeedAtom(threadRef));
  return <ComposerUsageControl meter={meter} speed={speed} size={size} />;
}

function ComposerUsageControl({
  meter,
  speed,
  size,
}: {
  meter: ReturnType<typeof selectComposerContext>;
  speed: ReplySpeed | null;
  size: ComposerControlSize;
}) {
  const locale = useFormattingLocale();
  const m = useMessages();
  const context = meter && contextMeterLabels(meter, m, locale);
  const rate = speed && replySpeedLabel(speed, m, locale);
  if (!context && !rate) return null;
  const percent = meter?.percent ?? null;
  const tone = contextMeterTone(percent);
  return (
    <div className="flex shrink-0 items-center gap-0.5" data-composer-usage>
      {rate && (
        <span
          aria-hidden
          className="hidden whitespace-nowrap text-xs tabular-nums text-muted-foreground @min-[27rem]/composer-tools:inline"
        >
          {rate}
        </span>
      )}
      <Popover>
        <PopoverTrigger
          openOnHover
          delay={180}
          render={<ComposerControl size={size} className="px-1.5" />}
          aria-label={[context?.label, rate].filter(Boolean).join(" · ")}
        >
          {context ? (
            <svg
              aria-hidden
              data-composer-control-icon
              viewBox="0 0 20 20"
              className={cn(
                "size-4.5 -rotate-90",
                tone === "critical"
                  ? "text-error-foreground"
                  : tone === "warning"
                    ? "text-warning-foreground"
                    : "text-muted-foreground",
              )}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
            >
              <circle
                cx="10"
                cy="10"
                r="7.5"
                strokeOpacity={0.24}
                strokeDasharray={percent === null ? "3 2.24" : undefined}
              />
              {percent !== null && percent > 0 && (
                <circle
                  cx="10"
                  cy="10"
                  r="7.5"
                  pathLength="100"
                  strokeDasharray={`${percent} 100`}
                  strokeLinecap="round"
                />
              )}
            </svg>
          ) : (
            <GaugeIcon aria-hidden className="size-4" />
          )}
        </PopoverTrigger>
        <PopoverPopup side="top" sideOffset={6} padding="compact" tooltipStyle initialFocus={false}>
          <div className="flex max-w-[min(20rem,82vw)] flex-col items-center gap-0.5 text-center tabular-nums">
            {context && (
              <>
                <span className="text-muted-foreground">{context.heading}</span>
                {context.percent && <span className="font-medium">{context.percent}</span>}
                <span>{context.tokens}</span>
              </>
            )}
            {rate && (
              <span
                className={cn(
                  "text-muted-foreground",
                  context && "mt-1 border-t border-border/60 pt-1.5",
                )}
              >
                {rate}
              </span>
            )}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
