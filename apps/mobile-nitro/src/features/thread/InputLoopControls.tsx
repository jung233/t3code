import {
  inputLoopActive,
  inputLoopLabels,
  inputLoopStatus,
  INPUT_LOOP_MAX,
  type InputLoop,
} from "@t3tools/client-runtime/input-loop";
import { Text, View } from "nitro-ui-renderer";
import { useSyncExternalStore } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

interface ControlsProps {
  readonly loop: InputLoop;
  readonly disabled: boolean;
}

export function InputLoopButton({ loop, disabled }: ControlsProps) {
  const m = useMessages();
  const theme = useTheme();
  const state = useSyncExternalStore(loop.subscribe, loop.getSnapshot);
  const unavailable = disabled && state.phase === "off";
  return (
    <Pressable
      accessibilityTitle={m(inputLoopLabels.name)}
      disabled={unavailable}
      onPress={loop.configure}
      layout={{
        width: 32,
        height: 44,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Icon
        name="arrow.triangle.2.circlepath"
        size={18}
        color={
          unavailable
            ? theme.tertiary
            : inputLoopActive(state)
              ? theme.primaryText
              : theme.secondary
        }
      />
    </Pressable>
  );
}

export function InputLoopBanner({ loop, disabled }: ControlsProps) {
  const m = useMessages();
  const theme = useTheme();
  const state = useSyncExternalStore(loop.subscribe, loop.getSnapshot);
  if (state.phase === "off") return null;
  const active = inputLoopActive(state);
  const configuring = state.phase === "configure";
  return (
    <View layout={{ paddingHorizontal: 12, paddingVertical: 4 }}>
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View layout={{ flex: 1, gap: 2 }}>
          <Text fontSize={13} fontWeight="medium" color={theme.foreground}>
            {configuring
              ? m(inputLoopLabels.name)
              : `${m(inputLoopLabels.name)}  ${state.sent}/${state.limit}`}
          </Text>
          <Text fontSize={12} color={theme.secondary}>
            {m(inputLoopStatus(state))}
          </Text>
        </View>
        <Pressable
          onPress={loop.stop}
          layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 8 }}
        >
          <Text fontSize={14} fontWeight="medium" color={active ? theme.danger : theme.foreground}>
            {m(active ? inputLoopLabels.cancel : inputLoopLabels.close)}
          </Text>
        </Pressable>
      </View>
      {configuring ? (
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <View layout={{ flex: 1 }}>
            <Text fontSize={13} color={theme.secondary}>
              {m(inputLoopLabels.limit)}
            </Text>
          </View>
          <Pressable
            accessibilityTitle={m(inputLoopLabels.less)}
            disabled={state.limit <= 1}
            onPress={() => loop.setLimit(state.limit - 1)}
            layout={{ width: 44, height: 44, justifyContent: "center", alignItems: "center" }}
          >
            <Icon
              name="minus"
              size={16}
              color={state.limit <= 1 ? theme.tertiary : theme.foreground}
            />
          </Pressable>
          <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
            {String(state.limit)}
          </Text>
          <Pressable
            accessibilityTitle={m(inputLoopLabels.more)}
            disabled={state.limit >= INPUT_LOOP_MAX}
            onPress={() => loop.setLimit(state.limit + 1)}
            layout={{ width: 44, height: 44, justifyContent: "center", alignItems: "center" }}
          >
            <Icon
              name="plus"
              size={16}
              color={state.limit >= INPUT_LOOP_MAX ? theme.tertiary : theme.foreground}
            />
          </Pressable>
          <Pressable
            disabled={disabled}
            onPress={loop.start}
            layout={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 8 }}
          >
            <Text
              fontSize={14}
              fontWeight="medium"
              color={disabled ? theme.tertiary : theme.primaryText}
            >
              {m(inputLoopLabels.start)}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
