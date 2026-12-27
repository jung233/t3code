// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-timers -- standalone script with no Effect runtime: spawns the packaged app, prints progress, uses plain deadlines
// Launches a packaged desktop app against a seeded T3 home, opens a thread, and checks its
// messages render. Release jobs run it so a build whose backend or bundle cannot start fails
// before it is published.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import { chromium, type Browser } from "playwright-core";
import type { DesktopBridge } from "@t3tools/contracts/ipc";

// A snapshot from an older build on purpose: the packaged server must migrate it forward, as it
// does for every upgrading user. It holds one project and two threads, nothing else.
const FIXTURE_DB = NodePath.join(import.meta.dirname, "fixtures/desktop-launch/statev2.sqlite");
const THREAD_TITLE = "Release launch check";
const THREAD_MESSAGE = "The release opens and shows this thread.";
const STEP_TIMEOUT_MS = 60_000;
const updateTarget =
  process.env.RUNNER_ENVIRONMENT === "github-hosted"
    ? process.env.T3CODE_CHECK_BRANCH_UPGRADE
    : undefined;

const { values } = NodeUtil.parseArgs({
  options: {
    executable: { type: "string" },
    // An unpackaged app directory for a plain Electron executable, as PR CI runs it.
    app: { type: "string" },
    "artifacts-dir": { type: "string" },
  },
});
const executable = values.executable;
if (!executable)
  throw new Error(
    "Usage: smoke-desktop-app.ts --executable <app> [--app <dir>] [--artifacts-dir <dir>]",
  );
const artifactsDir = NodePath.resolve(values["artifacts-dir"] ?? "desktop-launch-check");

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-desktop-launch-"));
const t3Home = NodePath.join(home, "t3");
NodeFS.mkdirSync(NodePath.join(t3Home, "userdata"), { recursive: true });
NodeFS.copyFileSync(FIXTURE_DB, NodePath.join(t3Home, "userdata/statev2.sqlite"));

// Packaged builds turn off Electron's Node inspector fuse, so Playwright's `_electron.launch`
// (which attaches through `--inspect`) never connects. Chromium's DevTools port still works.
const waitForDevToolsEndpoint = (child: NodeChildProcess.ChildProcess) =>
  new Promise<string>((resolve, reject) => {
    let output = "";
    const onData = (chunk: Buffer) => {
      process.stderr.write(chunk);
      output += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
      if (match?.[1]) {
        clearTimeout(timer);
        child.off("exit", onExit);
        resolve(match[1]);
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      reject(new Error(`The app exited (code ${code}, signal ${signal}) before DevTools opened.`));
    };
    const onError = (error: Error) => {
      clearTimeout(timer);
      child.off("exit", onExit);
      reject(error);
    };
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      reject(new Error(`DevTools did not open within ${STEP_TIMEOUT_MS}ms.`));
    }, STEP_TIMEOUT_MS);
    child.stderr?.on("data", onData);
    child.once("exit", onExit);
    child.once("error", onError);
  });

let step = "launching the app";
let child: NodeChildProcess.ChildProcess | undefined;
let browser: Browser | undefined;
try {
  child = NodeChildProcess.spawn(
    executable,
    [
      ...(values.app ? [NodePath.resolve(values.app)] : []),
      // Linux CI runners do not allow the Chromium sandbox's user namespaces.
      "--no-sandbox",
      "--remote-debugging-port=0",
    ],
    {
      stdio: ["ignore", "inherit", "pipe"],
      // HOME stays real: on macOS a fake HOME has no login keychain, and safeStorage blocks the
      // main process on a keychain dialog. macOS keeps its Electron profile in the runner's HOME.
      env: {
        ...process.env,
        XDG_CONFIG_HOME: NodePath.join(home, ".config"),
        XDG_DATA_HOME: NodePath.join(home, ".local/share"),
        T3CODE_HOME: t3Home,
        T3CODE_TELEMETRY_ENABLED: "false",
        T3CODE_DISABLE_AUTO_UPDATE: updateTarget ? "false" : "true",
      },
    },
  );
  const endpoint = await waitForDevToolsEndpoint(child);
  browser = await chromium.connectOverCDP(endpoint, { timeout: STEP_TIMEOUT_MS });
  // A backend that never starts leaves no window, or only the "could not start" window, so the
  // thread wait below fails either way and its screenshot shows the startup error.
  step = "waiting for the first window";
  const context = browser.contexts()[0];
  if (!context) throw new Error("The app exposed no browser context over DevTools.");
  const page =
    context.pages()[0] ?? (await context.waitForEvent("page", { timeout: STEP_TIMEOUT_MS }));
  try {
    step = `finding "${THREAD_TITLE}" in the sidebar`;
    const thread = page.locator("li[data-thread-item]", { hasText: THREAD_TITLE });
    await thread.waitFor({ timeout: STEP_TIMEOUT_MS });
    step = "opening the thread";
    await thread.click();
    await page.getByText(THREAD_MESSAGE).waitFor({ timeout: STEP_TIMEOUT_MS });
    if (updateTarget) {
      step = "checking the packaged update feed";
      const read = () =>
        page.evaluate(() =>
          (window as unknown as { desktopBridge: DesktopBridge }).desktopBridge.getUpdateState(),
        );
      const before = await read();
      console.log(
        "Installed",
        before.currentVersion,
        "channel",
        before.channel,
        "status",
        before.status,
      );
      if (!before.enabled || before.currentVersion !== process.env.T3CODE_CHECK_BRANCH_BASE) {
        throw new Error(before.message ?? "Unexpected initial version");
      }
      await page.evaluate(() =>
        (window as unknown as { desktopBridge: DesktopBridge }).desktopBridge.checkForUpdate(),
      );
      const offered = before.currentVersion.endsWith("-raymond-branch")
        ? updateTarget.replace(/-raymond-branch-\d+\.\d+$/, "-raymond-branch")
        : updateTarget;
      let asked = false;
      const deadline = AbortSignal.timeout(6 * 60_000);
      for (;;) {
        const state = await read();
        if (state.status === "error" || state.status === "disabled" || deadline.aborted) {
          throw new Error(state.status + " " + (state.message ?? "Update unavailable"));
        }
        if (state.availableVersion && state.availableVersion !== offered) {
          throw new Error("Unexpected update " + state.availableVersion);
        }
        if (state.status === "downloaded" && state.downloadedVersion === offered) break;
        if (state.status === "available" && !asked) {
          asked = true;
          step = "downloading the fork release in electron-updater";
          await page.evaluate(() =>
            (window as unknown as { desktopBridge: DesktopBridge }).desktopBridge.downloadUpdate(),
          );
        }
        await NodeTimersPromises.setTimeout(1000);
      }
      console.log("Verified packaged update download", updateTarget);
      step = "installing the downloaded update";
      const exited = new Promise<void>((resolve) => child?.once("exit", () => resolve()));
      const install = page.evaluate(
        (version) =>
          (window as unknown as { desktopBridge: DesktopBridge }).desktopBridge.installUpdate(
            version,
          ),
        offered,
      );
      const closed = install.then(
        (result) => {
          if (!result.accepted) throw new Error(result.state.message ?? "Update declined");
          return exited;
        },
        () => exited,
      );
      await Promise.race([
        closed,
        NodeTimersPromises.setTimeout(90_000, undefined, { ref: false }).then(() => {
          throw new Error("The desktop app did not close for the update");
        }),
      ]);
    }
    if (
      process.env.T3CODE_VERIFY_EMBEDDED === "1" &&
      process.env.RUNNER_ENVIRONMENT === "github-hosted"
    ) {
      step = "checking Windows display power and notification controls";
      await page.evaluate(() => {
        window.location.hash = "/settings/general";
      });
      const wake = page.getByRole("switch", {
        name: "Allow notifications to wake the display",
        exact: true,
      });
      await wake.waitFor({ timeout: STEP_TIMEOUT_MS });
      if (await wake.isChecked())
        throw new Error("Expected sleeping displays to stay asleep by default");
      await wake.click({ timeout: STEP_TIMEOUT_MS });
      await page
        .locator('[aria-label="Allow notifications to wake the display"][aria-checked="true"]')
        .waitFor({ timeout: STEP_TIMEOUT_MS });
      const displayPower = await page.evaluate(() => {
        const bridge = (window as unknown as { desktopBridge: DesktopBridge }).desktopBridge;
        if (!bridge.onDisplayPowerChange) throw new Error("Missing display power listener");
        let power = "waiting for a Windows power event";
        const stop = bridge.onDisplayPowerChange((awake) => {
          power = awake ? "awake" : "sleeping";
        });
        stop();
        return power;
      });
      console.log("Windows session display state:", displayPower);
      await wake.click({ timeout: STEP_TIMEOUT_MS });
      console.log("Packaged Windows notification wake control and power bridge verified.");
      step = "opening the embedded network controls in Sharing & access";
      await page.evaluate(() => {
        window.location.hash = "/settings/access";
      });
      const toggle = page.getByRole("switch", { name: "Embedded Tailscale", exact: true });
      await toggle.waitFor({ timeout: STEP_TIMEOUT_MS });
      const system = page.getByRole("switch", { name: "Reuse system Tailscale", exact: true });
      await system.waitFor({ timeout: STEP_TIMEOUT_MS });
      if (await toggle.isChecked()) throw new Error("Expected opt-in on a new installation");
      await toggle.click({ timeout: STEP_TIMEOUT_MS });
      step = "checking the login prompt and private helper";
      await page
        .getByText("Sign in to your existing tailnet.", { exact: true })
        .waitFor({ timeout: STEP_TIMEOUT_MS });
      if (await system.isEnabled()) throw new Error("Tailscale modes must be exclusive");
      await page
        .getByRole("button", { name: "Sign in", exact: true })
        .first()
        .waitFor({ timeout: STEP_TIMEOUT_MS });
      await page.evaluate(async () => {
        type Bridge = {
          meshCommand: (command: {
            action: "status" | "enable" | "disable";
          }) => Promise<{ phase: string; enabled: boolean; loginUrl?: string; error?: string }>;
        };
        const bridge = (window as unknown as { desktopBridge: Bridge }).desktopBridge;
        const state = await bridge.meshCommand({ action: "status" });
        if (
          !state.enabled ||
          state.phase !== "login" ||
          !state.loginUrl ||
          new URL(state.loginUrl).origin !== "https://login.tailscale.com"
        ) {
          throw new Error("Embedded sign-in state " + state.phase + " " + (state.error ?? ""));
        }
      });
      step = "checking shutdown from Sharing & access";
      await toggle.click({ timeout: STEP_TIMEOUT_MS });
      await page
        .getByText("Use a private node just for this app.", { exact: true })
        .waitFor({ timeout: STEP_TIMEOUT_MS });
      if (await toggle.isChecked()) throw new Error("Expected the private node to stop");
      console.log("Packaged desktop bridge, opt-in, sign-in prompt and shutdown verified.");
    }
  } catch (error) {
    try {
      NodeFS.mkdirSync(artifactsDir, { recursive: true });
      await page.screenshot({ path: NodePath.join(artifactsDir, "window.png"), timeout: 10_000 });
    } catch (artifactError) {
      console.error("Could not save the smoke check screenshot.", artifactError);
    }
    throw error;
  }
  console.log("Desktop launch check passed: the app opened and showed the seeded thread.");
} catch (error) {
  console.error(`Desktop launch check failed while ${step}.`);
  console.error(error instanceof Error ? error.message : error);
  try {
    NodeFS.mkdirSync(artifactsDir, { recursive: true });
    const logs = NodePath.join(t3Home, "userdata/logs");
    if (NodeFS.existsSync(logs)) {
      NodeFS.cpSync(logs, NodePath.join(artifactsDir, "logs"), { recursive: true });
      const serverLog = NodePath.join(logs, "server-child.log");
      if (NodeFS.existsSync(serverLog)) {
        console.error("\nLast backend output (server-child.log):");
        console.error(NodeFS.readFileSync(serverLog, "utf8").split("\n").slice(-20).join("\n"));
      }
    }
  } catch (artifactError) {
    console.error("Could not save smoke check artifacts.", artifactError);
  }
  process.exitCode = 1;
} finally {
  if (child?.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    // Let the app quit cleanly, but a hung app never does; kill it so the job does not wait.
    const exited = new Promise((resolve) => child?.once("exit", resolve));
    child.kill("SIGTERM");
    await Promise.race([exited, NodeTimersPromises.setTimeout(10_000, undefined, { ref: false })]);
    child.kill("SIGKILL");
  }
  // Closing while the app still runs can wait 30s for a reply that never comes.
  await browser?.close().catch(() => {});
  if (!updateTarget) NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
