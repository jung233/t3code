<p align="center">
  <a href="https://t3.codes">
    <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="T3 Code logo" />
  </a>
</p>

<h1 align="center">T3 Code · raymond-branch</h1>

<p align="center"><a href="https://github.com/jung233/t3code/releases">Windows x64 EXE · Android ARM64 APK</a> · <a href="./docs/user/embedded-tailscale-233.md">升级与手机接入指南</a></p>

<p align="center">The open-source control plane for coding agents.</p>

<p align="center">
  <a href="https://github.com/jung233/t3code/releases"><strong>Branch releases</strong></a> ·
  <a href="https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824">iOS</a> ·
  <a href="https://github.com/jung233/t3code/releases">Android</a> ·
  <a href="https://app.t3.codes">Web</a> ·
  <a href="./docs/README.md">Docs</a> ·
  <a href="https://discord.gg/jn4EGJjrvv">Discord</a>
</p>

<p align="center">
  <a href="https://t3.codes">
    <img src="./.github/readme/hero.webp" width="100%" alt="T3 Code on desktop with a finished Claude thread, next to the phone app asking to approve a command from Codex" />
  </a>
</p>

T3 Code runs the coding agents on your machine and gives them one fast interface. Start a thread at your desk, then approve the next step from your phone.

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, T3 Code can control it.

## The difference

[Raymond releases](https://github.com/jung233/t3code/releases) keep the full official version and add an independent branch version. In `0.1.17-nightly.20261218.6399-raymond-branch-0.1`, `0.1.17-nightly.20261218.6399` is the official Nightly and `0.1` is the branch revision. Upstream releases change the first part. New branch features and fixes advance the second.

### Private connections

- **Embedded Tailscale on Windows.** Sign in with an app-specific node and share only T3 Code.
- **Embedded Tailscale on Android.** Pair by QR code and route approved hosts and ports through the app’s private node.
- **Private HTML previews on Android.** Reopening a conversation requests fresh page links from the paired computer. Inline and full-screen previews renew their links when Android restarts the viewer. If a workspace HTML page fails to load, the app requests a fresh link over the current connection and retries once. Tap **Try again** to retry manually.
- **Android attachments.** Photos, screenshots and documents use the paired connection for uploads and downloads. The composer shows upload progress and offers a retry after a failed transfer.
- **Reuse system Tailscale.** Use the PC’s signed-in service and a private TLS certificate pinned by the phone. This works with Tailscale HTTPS certificates turned off.
- **Device access.** Match the eight-character device code, approve each phone and revoke its live sessions from the PC.
- ~~Share a desktop over Tailscale HTTPS Serve.~~ [Upstream supports Serve](https://github.com/pingdotgg/t3code/blob/cacbf8631aae05974a1704935e368571b170fbe0/apps/desktop/src/backend/tailscaleEndpointProvider.ts).
- **Protect existing routes.** Preserve another app’s saved Serve route even while its local server is asleep.
- ~~Probe mobile connections on return to the foreground.~~ [Upstream handles app wakeups](https://github.com/pingdotgg/t3code/blob/cacbf8631aae05974a1704935e368571b170fbe0/apps/mobile/src/connection/app-state-wakeups.ts).
- **Recover private connections.** Restore the saved node and session after a cold start or suspension, refresh changed network routes and retry stalled connections.
- **Automatic LAN or Tailscale.** After pairing, Android checks the computer’s local addresses and Tailscale together. The first verified reply selects the route for chat, history, previews and file transfers.
- **Trusted local connections.** Confirm the computer’s identity once. Local HTTPS uses the paired key and bypasses the phone’s Wi-Fi proxy.
- **LAN access on Windows.** In **Sharing & access**, choose which private IPv4 addresses accept connections. All start enabled. Turning one off disconnects clients on that address.
- **Remember refused addresses.** Android skips a refused address and checks the other routes. After enabling it on Windows, tap **Allow and retry** in that environment’s settings.
- **Connection status.** Android shows **Checking connection…** while it tests routes. Tap **Local** or **Tunnel** at the top of Home to see the IP address and response time.
- **Retry a stalled handshake.** Android retries T3 after a one-second stall and keeps the tunnel open. A slower relay gets an extended attempt every sixth try. Once the WebSocket opens, the app gives the workspace time to sync.
- **Remember private addresses.** Android uses the computer’s MagicDNS name and saves its verified tailnet IP in encrypted storage for fallback.

### Input Loop

Turn on **Suggest next prompt** in Settings. In an existing conversation on desktop, web or Android, clear the message box, select the loop icon, choose a send limit (1–20, default 3) and select **Start**. Input Loop starts off in each conversation.

Each suggested prompt appears in the message box for five seconds before it sends. The counter tracks confirmed sends. Select **Cancel** or edit the text to stop the loop and keep the draft. On desktop and web, **Esc** also cancels the loop.

The loop stops at the limit, when you leave the conversation or the app, when the connection drops, or when the agent needs an approval or an answer. Start it again when you’re ready.

### Mobile side chats

- **Ask about a passage.** Select text in an assistant reply and tap **Ask in side chat**. If the passage appears several times, choose the matching occurrence. Add your question to the quoted draft and tap **Send**. The main conversation keeps its draft.
- **Reopen a side chat.** Tap a title above the main conversation’s message box. Swipe the row to see more titles. After closing the row, choose **More actions → Side chats** to show it again.

### Context window and reply speed

Since [Raymond 0.6 on Nightly 6820](https://github.com/jung233/t3code/releases/tag/v0.1.19-nightly.20261226.6820-raymond-branch-0.6), reply speed appears beside the model picker on desktop and above the message box on Android. In a narrow browser window, tap the ring or speedometer to see the details.

- **Context window.** Hover over or tap the ring beside the model to see how much context the conversation uses, such as `50% used · 249k of 502k tokens`. A dashed ring means the agent reported only the number of tokens used.
- **First token.** The timer starts when the latest request begins running and stops at the first visible reply text. It updates even when T3 Code displays replies a paragraph at a time.
- **Output speed.** TPS updates as the reply streams and stays on the latest turn when it finishes. It counts time spent generating text and skips gaps between replies for tools. `≈` marks a text estimate. A complete token count for a single reply replaces the estimate after subtracting reported reasoning tokens.

T3 Code calculates these metrics locally from messages, timestamps and usage reports that agents already send through [ACP](./docs/user/providers-acp.md) or their supported integrations. Antigravity (AGY) uses its existing ACP session.

### Open links and documents

- **Web links.** Open links from chat in the system browser on Windows and Android. Windows also honors the integrated browser preference.
- **Windows documents.** Open Word, Excel, PowerPoint, PDF, WPS and OpenDocument files in their associated apps from chat, the file tree, search and terminal links. Shift-click a document in chat or choose **Open preview** to view it in T3 Code.
- **Remote files and attachments.** Open a local copy on the viewing device. Use **Save As** to keep edits to a downloaded copy.
- **Android documents.** Tap an attachment or a workspace document to use the phone’s viewer. PDFs fall back to the built-in reader when a viewer is unavailable.

### Privacy and updates

- **Local diagnostics.** Product analytics, device identification, relay trace uploads, mobile crash reporting and automatic agent feedback are disabled. The app also skips the GitHub star prompt and message counter.
- **Windows upgrades.** Keep the Nightly installation, projects, settings, conversations and WSL integration. The built-in updater reads this fork’s releases.
- **Mixed installations.** Official and Raymond hosts compare the full upstream version, including the Nightly date and build number. Two Raymond hosts also compare the branch revision.
- **Sleeping displays on Windows.** Keep thread alerts and sounds pending until the display wakes, or allow immediate delivery in **Settings → General → Notifications**.
- **Android upgrades.** Find the signed ARM64 APK via the desktop welcome QR code. Check for subsequent updates in **Settings → About**.
- **Upstream tracking.** GitHub Actions syncs official changes every 12 hours. The daily release check selects the newest published official Nightly. Each build combines that exact tag with the fork’s changes, even when the branch has already synced newer upstream code. The release workflow verifies the tag before publishing the same version for Windows, Android and the WSL runtime.

[Upgrade and pairing guide / 升级与手机接入指南](docs/user/embedded-tailscale-233.md)

## What you get

- **Your subscriptions.** T3 Code does not resell tokens. It drives the agents you are already signed in to.
- **Every agent in one place.** Change models in the middle of a thread. Let Claude hand a task to Codex.
- **Desktop, web, and phone.** One server, and every client shows the same threads. There are apps for iOS and Android.
- **Remote ready.** Run agents on any machine. Connect over your local network, Tailscale, or [T3 Connect](./docs/user/remote-access.md).
- **Git built in.** Each thread can work in its own worktree. Review the diff, then commit, push, and open a pull request with one button.
- **Fast.** Performance is a feature here. We measure it, and we treat a dropped frame as a bug.
- **Open.** Source code is MIT licensed. If you don't like something, fork it under your own branding (see [Trademarks and forks](#trademarks-and-forks)).

## Upstream installation options

### Desktop app

[Download T3 Code](https://t3.codes/download) for macOS, Windows, or Linux. You can also use a package manager:

| Platform       | Command                                                              |
| -------------- | -------------------------------------------------------------------- |
| macOS          | `brew install --cask t3-code`                                        |
| Windows        | `winget install T3Tools.T3Code` or `scoop install extras/t3code`     |
| Arch Linux     | `yay -S t3code-bin`                                                  |
| Nix            | `nix profile add github:NixOS/nixpkgs/nixos-unstable#t3code`         |
| Debian, Ubuntu | `.deb` from [Releases](https://github.com/pingdotgg/t3code/releases) |

If you haven't added the Extras bucket, run `scoop bucket add extras` before installing with Scoop.

### Command line

This installs the `t3` command. Run `t3` to start the server and open the web app.

```bash
curl -fsSL https://t3.codes/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://t3.codes/install.ps1 | iex
```

To try it once without an install, run `npx t3@latest`.

### Phone

Get the app from the [App Store](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) or [Google Play](https://play.google.com/store/apps/details?id=com.t3tools.t3code). Then follow [remote access](./docs/user/remote-access.md) to connect it to your computer.

### Sign in to an agent

T3 Code needs one agent that is installed and signed in. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`.

[Provider setup](./docs/user/install.md#providers) has the steps for each agent. [Install T3 Code](./docs/user/install.md) covers nightly builds, AppImage, WSL, and NixOS.

## "Wait, what are you selling me?"

Nothing. We built T3 Code because we wanted the best possible development experience with agents. We were inspired by existing solutions like the Codex desktop app, Conductor, Claude Desktop and Cursor Glass, but none met our bar.

We wanted something performant, remote-ready, and truly open. If we ever go the wrong direction, we want you to have everything you need to fork the source code and build the tool that you want, under your own name and branding.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Contributing

We have limited review capacity. Small, focused fixes are the most likely to be merged. Features need an approved discussion first.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Put feature requests in [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas).
- Build from source with the [development runbook](./docs/operations/00_development.md#first-checkout). The [architecture overview](./docs/internals/01_architecture.md) explains how it works.
- Get help in [Discord](https://discord.gg/jn4EGJjrvv).

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks and forks

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress, including the **T3 Code** name, wordmark, logos, and application icons.

If you fork, redistribute, or build on T3 Code's source code:

- **Use your own branding.** Replace the T3 Code name, wordmark, logos, and application icons in any public fork, redistributed build, website, package, or app store listing.
- **Be explicitly clear that your project is unofficial.** Do not use the T3 Code name, wordmark, logo, or branding in your own projects without making it unmistakably clear that your project is unofficial and not affiliated with or endorsed by T3 Tools, Inc.

Using our name, wordmark, logo, or branding in a way that suggests official status or affiliation is trademark infringement and unlawful. **Any project indicating or implying that it is an official version of T3 Code when it is not will be pursued to the full extent of the law.**

See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.
