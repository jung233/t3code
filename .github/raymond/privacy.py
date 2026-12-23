"""Reject a newly introduced first-party exporter before building or publishing."""
from pathlib import Path
import re
import subprocess as sp
import sys
import zipfile

forbidden = re.compile(rb"ingest\.t3\.codes|expo-observe|@sentry/react-native|api\.axiom\.co|app\.posthog\.com|us\.i\.posthog\.com", re.I)

def check(name, data):
    match = forbidden.search(data)
    if match:
        raise SystemExit(f"Review {match.group().decode()} in {name}")

if len(sys.argv) == 1:
    from upstream import REMOVED_TELEMETRY, git

    restored = git("ls-files", "--", *REMOVED_TELEMETRY)
    if restored:
        raise SystemExit("Review restored telemetry modules:\n" + restored)
    files = sp.check_output(["git", "ls-files", "-z", "--", "apps/mobile", "apps/server", "apps/desktop",
                             "apps/web", "packages/shared", "packages/contracts", "packages/client-runtime"]).decode().split("\0")
    for name in files:
        if (not name or ".test." in name or "/test/" in name or "/tests/" in name or
            not name.endswith((".ts", ".tsx", ".js", ".kt", ".swift", "/package.json"))):
            continue
        check(name, Path(name).read_bytes())
    for entry in ("apps/web/src/appInit.tsx", "apps/web/src/components/chat/useComposerSend.ts"):
        if "GitHubStarPrompt" in Path(entry).read_text():
            raise SystemExit("Review prompt counters in " + entry)
    analytics = Path("apps/server/src/telemetry/AnalyticsService.ts").read_text()
    if re.search(r"HttpClient|fetch\(|https?://|Queue\.|forkScoped|node:http|axios", analytics):
        raise SystemExit("Review changes to the local-only analytics service")
    tracer = Path("packages/shared/src/relayTracing.ts").read_text()
    if "OtlpTracer" in tracer or "HttpClient" in tracer:
        raise SystemExit("Review relay trace exports")
    handshake = Path("packages/client-runtime/src/authorization/remote.ts").read_text()
    if "hashTelemetryId" in handshake or "AnalyticsDevice" in handshake:
        raise SystemExit("Review client identification in the WebSocket handshake")
    startup = Path("apps/web/src/appInit.tsx").read_text()
    if "startTelemetry(" in startup or "startClientErrorReporting(" in startup:
        raise SystemExit("Review telemetry startup in the web client")
else:
    for arg in sys.argv[1:]:
        root = Path(arg)
        if root.suffix == ".apk":
            with zipfile.ZipFile(root) as apk:
                for name in apk.namelist():
                    if name.endswith((".dex", ".bundle", "AndroidManifest.xml")):
                        check(name, apk.read(name))
        else:
            scripts = [p for p in root.rglob("*") if p.suffix in (".js", ".cjs", ".mjs")]
            if not scripts:
                raise SystemExit("Expected packaged JavaScript in " + arg)
            for script in scripts:
                check(script, script.read_bytes())
print("Privacy checks passed")
