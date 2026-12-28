import {
  inputLoopActive,
  inputLoopLabels,
  inputLoopStatus,
  INPUT_LOOP_MAX,
  type InputLoop,
} from "@t3tools/client-runtime/input-loop";
import { useMessages } from "gt-react-native";
import { useSyncExternalStore } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";

interface ControlsProps {
  readonly loop: InputLoop;
  readonly disabled: boolean;
}

export function InputLoopButton({ loop, disabled }: ControlsProps) {
  const state = useSyncExternalStore(loop.subscribe, loop.getSnapshot);
  const m = useMessages();
  const active = inputLoopActive(state);
  const unavailable = disabled && state.phase === "off";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={m(inputLoopLabels.name)}
      accessibilityState={{
        selected: active,
        expanded: state.phase !== "off",
        disabled: unavailable,
      }}
      disabled={unavailable}
      onPress={loop.configure}
      className="h-[44px] w-8 shrink-0 items-center justify-center rounded-xl active:bg-subtle disabled:opacity-40"
    >
      <SymbolView
        name="arrow.triangle.2.circlepath"
        size={18}
        type="monochrome"
        tintColorClassName={active ? "accent-foreground" : "accent-icon-muted"}
      />
    </Pressable>
  );
}

export function InputLoopBanner({ loop, disabled }: ControlsProps) {
  const state = useSyncExternalStore(loop.subscribe, loop.getSnapshot);
  const m = useMessages();
  if (state.phase === "off") return null;
  const active = inputLoopActive(state);
  const configuring = state.phase === "configure";
  return (
    <View className="mx-1 mb-1 rounded-2xl bg-subtle px-3 py-1">
      <View className="flex-row items-center gap-2">
        <View className="min-w-0 flex-1">
          <Text className="text-foreground font-t3-medium text-sm">
            {m(inputLoopLabels.name)}
            {configuring ? "" : `  ${state.sent}/${state.limit}`}
          </Text>
          <Text className="text-foreground-muted text-xs" accessibilityLiveRegion="polite">
            {m(inputLoopStatus(state))}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          onPress={loop.stop}
          className="min-h-11 justify-center rounded-xl px-2 active:bg-subtle-strong"
        >
          <Text
            className={
              active ? "text-danger-foreground font-t3-bold text-sm" : "text-foreground text-sm"
            }
          >
            {m(active ? inputLoopLabels.cancel : inputLoopLabels.close)}
          </Text>
        </Pressable>
      </View>
      {configuring ? (
        <View className="flex-row flex-wrap items-center gap-1">
          <Text className="text-foreground-muted mr-auto text-sm">{m(inputLoopLabels.limit)}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={m(inputLoopLabels.less)}
            disabled={state.limit <= 1}
            onPress={() => loop.setLimit(state.limit - 1)}
            className="size-11 items-center justify-center rounded-xl active:bg-subtle-strong disabled:opacity-40"
          >
            <SymbolView
              name="minus"
              size={16}
              type="monochrome"
              tintColorClassName="accent-foreground"
            />
          </Pressable>
          <Text
            className="text-foreground text-center text-sm font-t3-bold"
            accessibilityLiveRegion="polite"
          >
            {state.limit}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={m(inputLoopLabels.more)}
            disabled={state.limit >= INPUT_LOOP_MAX}
            onPress={() => loop.setLimit(state.limit + 1)}
            className="size-11 items-center justify-center rounded-xl active:bg-subtle-strong disabled:opacity-40"
          >
            <SymbolView
              name="plus"
              size={16}
              type="monochrome"
              tintColorClassName="accent-foreground"
            />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={disabled}
            onPress={loop.start}
            className="min-h-11 justify-center rounded-xl bg-foreground px-3 active:opacity-70 disabled:opacity-40"
          >
            <Text className="text-background text-sm font-t3-bold">{m(inputLoopLabels.start)}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
