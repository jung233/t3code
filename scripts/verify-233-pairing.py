"""Run the real Android form, private tsnet fixture and packaged CLI together on Actions."""
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
import urllib.request

if os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
    raise SystemExit("Requires the Actions emulator fixture")

root = Path(os.environ["T3_PAIR_DIR"])
cli = root / "runtime" / "t3"
env = dict(os.environ, T3CODE_HOME=str(root / "home"), T3CODE_TELEMETRY_ENABLED="false")
for name in ("GH_TOKEN", "GITHUB_TOKEN"):
    env.pop(name, None)


def wait_until(test, message, seconds=60):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if test():
            return
        time.sleep(0.5)
    raise RuntimeError(message)


def server_ready():
    try:
        with urllib.request.urlopen("http://127.0.0.1:47700/", timeout=2) as response:
            return response.status == 200
    except OSError:
        return False


def run():
    with (root / "cli.log").open("w") as log:
        server = subprocess.Popen([cli, "serve", "--host", "127.0.0.1", "--port", "47700", "--no-browser"],
                                  cwd=cli.parent, env=env, stdout=log, stderr=log)
        fixture = None
        try:
            wait_until(server_ready, "CLI startup failed")
            issue = subprocess.check_output([cli, "auth", "pairing", "create", "--json"], cwd=cli.parent, env=env, text=True)
            token = json.loads(issue[issue.index("{"):issue.rindex("}") + 1])["credential"]
            if not re.fullmatch(r"[A-Za-z0-9._-]+", token):
                raise RuntimeError("Unexpected test credential format")
            print("::add-mask::" + token, flush=True)
            (root / "credential").write_text(token)
            fixture = subprocess.Popen([root / "phone-fixture", "-test.run=^TestAndroidPairing$", "-test.v"], env=env)
            wait_until(lambda: (root / "origin").exists(), "Private host startup failed")
            for port in (34987, int((root / "derp").read_text())):
                subprocess.run(["adb", "reverse", "tcp:" + str(port), "tcp:" + str(port)], check=True)
            print("Pairing fixture ready with an isolated control server, relay and T3 CLI", flush=True)
            subprocess.run([sys.executable, "scripts/verify-233-android.py", sys.argv[1]], env=env, check=True)
            (root / "finish").write_text("ok")
            if fixture.wait(timeout=20):
                raise RuntimeError("Android fixture failed")
        finally:
            for child in (fixture, server):
                if child is not None and child.poll() is None:
                    child.terminate()
                    child.wait(timeout=10)


run()
