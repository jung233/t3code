import { T } from "gt-react";
import { cn } from "~/lib/utils";

import { CommandBlock } from "./CommandBlock";

export function InstallT3Commands({
  command,
  className,
}: {
  readonly command: string;
  readonly className?: string;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      <p className="text-xs text-muted-foreground">Linux x64 · Nightly</p>
      <CommandBlock command="curl -fsSL https://raw.githubusercontent.com/jung233/t3code/meshdesk/scripts/install.sh | T3CODE_CHANNEL=nightly sh" />
      <p className="text-xs text-muted-foreground"><T>Windows x64 · Install the desktop app, then add the t3 command in Settings.</T></p>
      <CommandBlock command="Start-Process https://github.com/jung233/t3code/releases" />
      <p className="text-xs text-muted-foreground">
        <T>Then</T>
      </p>
      <CommandBlock command={command} />
      <p className="text-xs text-muted-foreground">
        <T>
          Skip the install if you already have <code className="font-mono">t3</code>. If{" "}
          <code className="font-mono">t3</code> is not found after installing, add the folder the
          installer names to your PATH.
        </T>
      </p>
    </div>
  );
}
