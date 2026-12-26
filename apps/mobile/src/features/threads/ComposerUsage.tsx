import { useAtomValue } from "@effect/atom-react";
import {
  contextMeterLabels,
  contextMeterTone,
  replySpeedLabel,
  type ContextMeter,
} from "@t3tools/client-runtime/state/composer-usage";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react-native";
import { Pressable } from "react-native";
import Svg, { Circle } from "react-native-svg";

import { AppText } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import type { MobileThemeVariables } from "../../lib/mobileTheme";
import { environmentThreadDetails } from "../../state/threads";

export function ComposerContextMeter({
  meter,
  theme,
}: {
  readonly meter: ContextMeter;
  readonly theme: MobileThemeVariables;
}) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const labels = contextMeterLabels(meter, m, locale);
  const percent = meter.percent;
  const tone = contextMeterTone(percent);
  const color =
    tone === "critical"
      ? theme["--color-danger-foreground"]
      : tone === "warning"
        ? theme["--color-warning-foreground"]
        : theme["--color-icon-muted"];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={labels.label}
      onPress={() =>
        Dialog.alert(labels.heading, [labels.percent, labels.tokens].filter(Boolean).join("\n"))
      }
      className="h-[44px] w-8 shrink-0 items-center justify-center rounded-xl active:bg-subtle"
    >
      <Svg width={19} height={19} viewBox="0 0 20 20" accessible={false}>
        <Circle
          cx={10}
          cy={10}
          r={7.5}
          fill="none"
          stroke={color}
          strokeWidth={2.5}
          strokeOpacity={0.25}
          strokeDasharray={percent === null ? [3, 2.24] : undefined}
        />
        {percent !== null && percent > 0 ? (
          <Circle
            cx={10}
            cy={10}
            r={7.5}
            fill="none"
            stroke={color}
            strokeWidth={2.5}
            transform="rotate(-90 10 10)"
            strokeLinecap="round"
            strokeDasharray={[(Math.PI * 15 * percent) / 100, Math.PI * 15]}
          />
        ) : null}
      </Svg>
    </Pressable>
  );
}

export function ComposerReplySpeed({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const speed = useAtomValue(environmentThreadDetails.replySpeedAtom(threadRef));
  const m = useMessages();
  const locale = useFormattingLocale();
  return speed ? (
    <AppText className="px-4 pb-1 text-right text-2xs tabular-nums text-foreground-muted">
      {replySpeedLabel(speed, m, locale)}
    </AppText>
  ) : null;
}
