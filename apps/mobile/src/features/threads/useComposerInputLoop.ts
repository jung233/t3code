import { createInputLoop, type InputLoopContext } from "@t3tools/client-runtime/input-loop";
import { useLayoutEffect, useState } from "react";
import type { AppState, AppStateStatus } from "react-native";

interface ComposerScreen {
  readonly isFocused: () => boolean;
  readonly addListener: (event: "blur", stop: () => void) => () => void;
}

interface AppVisibility {
  readonly currentState: typeof AppState.currentState;
  readonly addEventListener: (
    event: "change",
    update: (state: AppStateStatus) => void,
  ) => { remove: () => void };
}

export function useComposerInputLoop(
  context: (InputLoopContext & { readonly flushInput: () => Promise<boolean> }) | null,
  screen: ComposerScreen,
  app: AppVisibility,
) {
  const [loop] = useState(createInputLoop);
  const enabled = context !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish committed editor state to the foreground timer
  useLayoutEffect(() => {
    if (!context) return loop.stop();
    loop.update({
      ...context,
      readDraft: () =>
        app.currentState === "active" && screen.isFocused() ? context.readDraft() : null,
      send: async (offer, stillCurrent) => {
        if (!(await context.flushInput()) || !stillCurrent()) return null;
        return context.send(offer, stillCurrent);
      },
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retire the countdown when its app or screen leaves the foreground
  useLayoutEffect(() => {
    if (!enabled) return;
    const unsubscribe = screen.addListener("blur", loop.stop);
    const subscription = app.addEventListener("change", (state) => {
      if (state !== "active") loop.stop();
    });
    return () => {
      unsubscribe();
      subscription.remove();
      loop.stop();
    };
  }, [screen, app, loop, enabled]);
  return loop;
}
