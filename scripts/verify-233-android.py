"""Verify APK startup and the embedded sign-in screen on a fresh Actions emulator."""
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

if os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted":
    raise SystemExit("Run on a disposable GitHub-hosted Android emulator.")

APP = "com.t3tools.t3code"


def adb(*args, timeout=30):
    return subprocess.check_output(["adb", *args], text=True, timeout=timeout).strip()


def text_of(node):
    return (node.get("content-desc") or node.get("text") or "").strip()


def tap(node):
    left, top, right, bottom = map(int, re.findall(r"\d+", node.get("bounds")))
    adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))


def screen():
    adb("shell", "uiautomator", "dump", "/data/local/tmp/ui.xml")
    return list(ET.fromstring(adb("exec-out", "cat", "/data/local/tmp/ui.xml")).iter("node"))


def verify():
    print("Supported ABIs", adb("shell", "getprop", "ro.product.cpu.abilist"), flush=True)
    print(adb("install", "-r", sys.argv[1], timeout=120), flush=True)
    activity = adb("shell", "cmd", "package", "resolve-activity", "--brief", "-a", "android.intent.action.MAIN",
                   "-c", "android.intent.category.LAUNCHER", APP).splitlines()[-1]
    if not activity.startswith(APP + "/"):
        raise RuntimeError("Launcher activity missing")
    adb("logcat", "-c")
    print(adb("shell", "am", "start", "-W", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER",
              "-n", activity, timeout=90), flush=True)
    end = time.monotonic() + 120
    last_screen = []
    activated = False
    while time.monotonic() < end:
        time.sleep(2)
        if subprocess.run(["adb", "shell", "pidof", APP], stdout=subprocess.DEVNULL).returncode:
            raise RuntimeError("Android process stopped")
        try:
            nodes = screen()
        except (ET.ParseError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
            continue
        labels = [text_of(n) for n in nodes if text_of(n)]
        if labels != last_screen:
            print("Emulator screen", labels[:16], flush=True)
            last_screen = labels
        if activated and any("Sign in to Tailscale" in label for label in labels):
            print("Verified native module, private node startup and sign-in prompt.", flush=True)
            adb("shell", "am", "force-stop", APP)
            return
        switches = [n for n in nodes if "Embedded Tailscale" in text_of(n)
                    and (n.get("checkable") == "true" or "Switch" in n.get("class", ""))]
        if switches and not activated:
            if switches[0].get("checked") == "true":
                raise RuntimeError("Expected a fresh install with opt-in disabled")
            tap(switches[0])
            activated = True
            print("Enabled the embedded node", flush=True)
            continue
        if not activated and "Embedded Tailscale" not in labels:
            for name in ("Connect locally instead", "Add environment", "While using the app",
                         "Only this time", "Allow", "Continue", "Got it", "Skip", "Close app"):
                found = next((n for n in nodes if text_of(n).casefold() == name.casefold()), None)
                if found is not None:
                    if name == "Close app":
                        raise RuntimeError("Android reported a launch error")
                    tap(found)
                    break
    raise RuntimeError("Embedded sign-in prompt was not reached")


try:
    verify()
except Exception:
    report = adb("logcat", "-d", "-b", "all")
    selected = [line[:480] for line in report.splitlines()
                if re.search(r"com\.t3tools\.t3code|FATAL EXCEPTION|Fatal signal|AndroidRuntime:|ReactNativeJS:|NativeBridge|linker :|E SoLoader|libndk_translation|F DEBUG\s|UnsatisfiedLinkError|JNI DETECTED|Caused by:|panic:", line)]
    print(re.sub(r"https?://\S+", "[url]", "\n".join(selected))[-16000:])
    print(adb("shell", "dumpsys", "activity", "exit-info", APP)[:2500])
    raise
