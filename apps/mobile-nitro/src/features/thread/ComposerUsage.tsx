import { useAtomValue } from "@effect/atom-react";
import {
  contextMeterLabels,
  contextMeterTone,
  replySpeedLabel,
  type ContextMeter,
} from "@t3tools/client-runtime/state/composer-usage";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Image, Text, View } from "nitro-ui-renderer";
import { ImageLoader } from "nitro-ui-renderer/hybrids";
import { useMemo } from "react";

import { useFormattingLocale, useMessages } from "../../i18n/messages.ts";
import { environmentThreadDetails } from "../../state/threads.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { rasterizeSvg, showAlert } from "../../ui/uikit.ts";

function MeterRing({ percent }: { readonly percent: number | null }) {
  const theme = useTheme();
  const tone = contextMeterTone(percent);
  const color =
    tone === "critical"
      ? theme.danger
      : tone === "warning"
        ? theme.warningForeground
        : theme.secondary;
  const image = useMemo(() => {
    const track = percent === null ? 'stroke-dasharray="3 2.24"' : "";
    const arc =
      percent !== null && percent > 0
        ? `<circle cx="10" cy="10" r="7.5" transform="rotate(-90 10 10)" stroke-linecap="round" stroke-dasharray="${(Math.PI * 15 * percent) / 100} ${Math.PI * 15}"/>`
        : "";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="none" stroke="${color}" stroke-width="2.5"><circle cx="10" cy="10" r="7.5" stroke-opacity="0.25" ${track}/>${arc}</svg>`;
    return new ImageLoader(() => rasterizeSvg(svg, 57), { allowCaching: false });
  }, [color, percent]);
  return <Image image={image} resizeMode="contain" layout={{ width: 19, height: 19 }} />;
}

export function ComposerContextMeter({ meter }: { readonly meter: ContextMeter }) {
  const m = useMessages();
  const locale = useFormattingLocale();
  const labels = contextMeterLabels(meter, m, locale);
  return (
    <Pressable
      accessibilityTitle={labels.label}
      onPress={() =>
        void showAlert(labels.heading, [labels.percent, labels.tokens].filter(Boolean).join("\n"))
      }
      layout={{
        width: 32,
        height: 44,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <MeterRing percent={meter.percent} />
    </Pressable>
  );
}

export function ComposerReplySpeed({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const speed = useAtomValue(environmentThreadDetails.replySpeedAtom(threadRef));
  const m = useMessages();
  const locale = useFormattingLocale();
  const theme = useTheme();
  return speed ? (
    <View layout={{ alignItems: "flex-end", paddingRight: 16 }}>
      <Text fontSize={11} color={theme.secondary}>
        {replySpeedLabel(speed, m, locale)}
      </Text>
    </View>
  ) : null;
}
