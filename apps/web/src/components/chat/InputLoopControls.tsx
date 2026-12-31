import {
  inputLoopActive,
  inputLoopLabels,
  inputLoopStatus,
  INPUT_LOOP_MAX,
  type InputLoop,
} from "@t3tools/client-runtime/input-loop";
import { useMessages } from "gt-react";
import { MinusIcon, PlusIcon, Repeat2Icon } from "lucide-react";
import { useSyncExternalStore } from "react";
import { Button } from "../ui/button";
import { ComposerBanner } from "./ComposerBanner";

export function InputLoopButton({ loop, disabled }: { loop: InputLoop; disabled: boolean }) {
  const state = useSyncExternalStore(loop.subscribe, loop.getSnapshot);
  const m = useMessages();
  const active = inputLoopActive(state);
  const label = m(inputLoopLabels.name);
  return (
    <Button
      aria-label={label}
      title={label}
      aria-pressed={active}
      aria-expanded={state.phase !== "off"}
      size="icon-sm"
      variant={active ? "secondary" : "ghost-muted"}
      disabled={disabled && state.phase === "off"}
      onClick={loop.configure}
    >
      <Repeat2Icon />
    </Button>
  );
}

export function InputLoopBanner({ loop, disabled }: { loop: InputLoop; disabled: boolean }) {
  const state = useSyncExternalStore(loop.subscribe, loop.getSnapshot);
  const m = useMessages();
  if (state.phase === "off") return null;
  const configuring = state.phase === "configure";
  const active = inputLoopActive(state);
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root
        variant={state.phase === "failed" ? "error" : "info"}
        density="comfortable"
      >
        <ComposerBanner.Row layout="wrap-actions">
          <ComposerBanner.Icon>
            <Repeat2Icon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content className="flex-wrap gap-x-2 tabular-nums">
            <span className="font-medium">{m(inputLoopLabels.name)}</span>
            {configuring ? (
              <span className="text-muted-foreground">{m(inputLoopLabels.limit)}</span>
            ) : (
              <span dir="ltr" className="text-muted-foreground">
                {state.sent}/{state.limit}
              </span>
            )}
            {configuring ? null : (
              <span role="status" className="font-medium">
                {m(inputLoopStatus(state))}
              </span>
            )}
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            {configuring ? (
              <>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={m(inputLoopLabels.less)}
                  disabled={state.limit <= 1}
                  onClick={() => loop.setLimit(state.limit - 1)}
                >
                  <MinusIcon />
                </Button>
                <span className="min-w-5 text-center font-medium tabular-nums" aria-live="polite">
                  {state.limit}
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={m(inputLoopLabels.more)}
                  disabled={state.limit >= INPUT_LOOP_MAX}
                  onClick={() => loop.setLimit(state.limit + 1)}
                >
                  <PlusIcon />
                </Button>
                <Button size="compact" disabled={disabled} onClick={loop.start}>
                  {m(inputLoopLabels.start)}
                </Button>
              </>
            ) : null}
            {active ? (
              <Button size="compact" variant="destructive-outline" onClick={loop.stop}>
                {m(inputLoopLabels.cancel)}
              </Button>
            ) : (
              <ComposerBanner.Dismiss aria-label={m(inputLoopLabels.close)} onClick={loop.stop} />
            )}
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
        {configuring ? (
          <ComposerBanner.Body className="pb-1 text-muted-foreground">
            {m(inputLoopStatus(state))}
          </ComposerBanner.Body>
        ) : null}
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
