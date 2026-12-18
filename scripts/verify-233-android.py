"""Verify APK startup and the embedded sign-in screen on a fresh Actions emulator."""
import os
import re
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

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
    for _ in range(5):
        adb("shell", "uiautomator", "dump", "/data/local/tmp/ui.xml")
        nodes = list(ET.fromstring(adb("exec-out", "cat", "/data/local/tmp/ui.xml")).iter("node"))
        if not any("Pixel Launcher isn't responding" in text_of(n) for n in nodes):
            return nodes
        close = next((n for n in nodes if text_of(n) == "Close app"), None)
        if close is not None:
            tap(close)
        time.sleep(1)
    raise RuntimeError("Launcher dialog over the test app")


def expose_arm64_libraries(apk):
    # On translated AVDs SoLoader looks under lib/x86_64 in the archive.
    # Put the signed archive's own arm64 libraries in Android's native library directory.
    with zipfile.ZipFile(apk) as archive:
        if "lib/x86_64/libgojni.so" in archive.namelist():
            print("Using native x86_64 Android binding", flush=True)
            return
    if adb("shell", "getprop", "ro.kernel.qemu") != "1" or adb("shell", "getprop", "ro.product.cpu.abi") != "x86_64":
        return
    print(adb("root"))
    adb("wait-for-device")
    installed = adb("shell", "pm", "path", APP).removeprefix("package:")
    if not re.fullmatch(r"/data/app/[\w=~/-]+/com\.t3tools\.t3code-[\w=~-]+/base\.apk", installed):
        raise RuntimeError("Unexpected emulator APK location " + installed)
    native = installed.removesuffix("/base.apk") + "/lib/arm64"
    adb("shell", "mkdir", "-p", native)
    with tempfile.TemporaryDirectory() as directory, zipfile.ZipFile(apk) as archive:
        for name in archive.namelist():
            if re.fullmatch(r"lib/arm64-v8a/[\w.+-]+\.so", name):
                Path(directory, Path(name).name).write_bytes(archive.read(name))
        for library in ["libreactnative.so", "libgojni.so"]:
            if not Path(directory, library).is_file():
                raise RuntimeError("Missing library " + library)
        print(adb("push", directory + "/.", native + "/", timeout=120))
    adb("shell", "restorecon", "-R", native)
    adb("unroot")
    adb("wait-for-device")
    print("Staged original ARM64 libraries for the translated emulator", flush=True)


def pair_on_private_network(directory, nodes, activity):
    code = next((text_of(n) for n in nodes if re.fullmatch(r"[0-9A-F]{8}", text_of(n))), "")
    if not code:
        raise RuntimeError("Missing device code on Android")
    host = (directory / "origin").read_text()
    token = (directory / "credential").read_text()
    if not re.fullmatch(r"http://[a-z2-7]{52}\.n[0-9a-f]{24}\.t3mesh\.invalid", host):
        raise RuntimeError("Unexpected host origin")
    print("Verified Android device code and private origin format", flush=True)

    def submit():
        actions = [n for n in screen() if text_of(n) == "Add environment" and n.get("enabled") == "true"]
        if not actions:
            raise RuntimeError("Missing pairing confirmation button")
        tap(max(actions, key=lambda n: int(re.findall(r"\d+", n.get("bounds"))[0])))

    for field, value in [("Address", host), ("Code", token)]:
        for _ in range(4):
            fields = [n for n in screen() if text_of(n) == field and n.get("package") == APP]
            if fields:
                break
            adb("shell", "input", "swipe", "520", "1760", "520", "1010", "350")
            time.sleep(1)
        if not fields:
            raise RuntimeError("Missing Android field " + field)
        print("Pairing fixture", field, [(n.get("class"), n.get("bounds")) for n in fields], flush=True)
        tap(max(fields, key=lambda n: (n.get("class") == "android.widget.EditText", int(re.findall(r"\d+", n.get("bounds"))[0]))))
        time.sleep(1)
        adb("shell", "input", "text", value)
        time.sleep(1)
        if "mInputShown=true" in adb("shell", "dumpsys", "input_method"):
            adb("shell", "input", "keyevent", "BACK")
        time.sleep(1)
    submit()
    waiting = True
    end = time.monotonic() + 115
    last = None
    while time.monotonic() < end:
        time.sleep(2)
        if (directory / "websocket").exists():
            print("Verified the app opened an authenticated WebSocket to T3", flush=True)
            # A cold launch exercises Android Keystore, the saved route and session restoration.
            adb("shell", "am", "force-stop", APP)
            (directory / "websocket").unlink()
            (directory / "stall-upgrades").write_text("yes")
            adb("shell", "am", "start", "-W", "-a", "android.intent.action.MAIN", "-c",
                "android.intent.category.LAUNCHER", "-n", activity, timeout=90)
            reconnect = time.monotonic() + 100
            while time.monotonic() < reconnect:
                time.sleep(2)
                if (directory / "websocket").exists():
                    if (directory / "stalled").read_text() != "4":
                        raise RuntimeError("Expected four unanswered WebSocket upgrades")
                    (directory / "stall-upgrades").unlink()
                    print("Verified T3 reconnected after four silent WebSocket upgrades", flush=True)
                    print("Verified Android restored its node, approval and session after a cold start", flush=True)
                    pid = adb("shell", "pidof", APP)
                    adb("shell", "input", "keyevent", "KEYCODE_HOME")
                    # The app suspends its private node after 90 seconds in the background.
                    time.sleep(100)
                    if adb("shell", "pidof", APP) != pid:
                        raise RuntimeError("The emulator evicted the app in the background")
                    (directory / "websocket").unlink(missing_ok=True)
                    adb("shell", "am", "start", "-W", "-a", "android.intent.action.MAIN", "-c",
                        "android.intent.category.LAUNCHER", "-n", activity, timeout=90)
                    for _ in range(45):
                        if (directory / "websocket").exists():
                            if adb("shell", "pidof", APP) != pid:
                                raise RuntimeError("Unexpected app restart during resume")
                            print("Verified Android restored the authenticated socket after suspension in the same process", flush=True)
                            break
                        time.sleep(2)
                    else:
                        raise RuntimeError("The session remained disconnected after foregrounding")
                    return
                if not adb("shell", "pidof", APP):
                    raise RuntimeError("Android process stopped while restoring the session")
            raise RuntimeError("Paired Android app failed to reconnect after a cold start")
        try:
            nodes = screen()
        except (ET.ParseError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
            continue
        labels = [text_of(n) for n in nodes if text_of(n)]
        if labels != last:
            print("Pairing fixture screen", str(labels[:26]).replace(token, "[test-code]"), flush=True)
            last = labels
        allow = next((n for n in nodes if text_of(n).casefold() == "allow host"), None)
        if allow is not None:
            tap(allow)
            continue
        if waiting and (directory / "code").exists():
            if (directory / "code").read_text() != code:
                raise RuntimeError("Phone and computer device codes differ")
            (directory / "approve").write_text(code)
            print("Verified the app requested approval with its matching device code", flush=True)
            waiting = False
        if not waiting and (directory / "approved").exists() and any("Approve this phone" in s for s in labels):
            submit()
    raise RuntimeError("Android did not open its authenticated connection")


def verify():
    print("Supported ABIs", adb("shell", "getprop", "ro.product.cpu.abilist"), flush=True)
    if os.getenv("T3_PAIR_DIR"):
        adb("shell", "wm", "density", "330")
        adb("shell", "settings", "put", "secure", "show_ime_with_hard_keyboard", "0")
    print(adb("install", "-r", sys.argv[1], timeout=120), flush=True)
    expose_arm64_libraries(sys.argv[1])
    activity = adb("shell", "cmd", "package", "resolve-activity", "--brief", "-a", "android.intent.action.MAIN",
                   "-c", "android.intent.category.LAUNCHER", APP).splitlines()[-1]
    if not activity.startswith(APP + "/"):
        raise RuntimeError("Launcher activity missing")
    adb("logcat", "-c")
    print(adb("shell", "am", "start", "-W", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER",
              "-n", activity, timeout=90), flush=True)
    end = time.monotonic() + 180
    last_screen = []
    activated = False
    signing_out = False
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
        if "Wait" in labels and any("responding" in label for label in labels):
            tap(next(n for n in nodes if text_of(n) == "Wait"))
            continue
        if activated and os.getenv("T3_PAIR_DIR") and any(label.startswith("Connected. Scan") for label in labels):
            pair_on_private_network(Path(os.environ["T3_PAIR_DIR"]), nodes, activity)
            return
        if signing_out:
            if "Use a private node for this app." in labels and "Sign out" not in labels:
                print("Verified native sign-out returned the APK to its opt-in state.", flush=True)
                adb("shell", "am", "force-stop", APP)
                return
            continue
        if activated and not os.getenv("T3_PAIR_DIR") and any("Sign in to Tailscale" in label for label in labels):
            print("Verified native module, private node startup and sign-in prompt.", flush=True)
            actions = [n for n in nodes if text_of(n) == "Sign out"]
            if not actions:
                raise RuntimeError("Missing sign-out action")
            tap(max(actions, key=lambda n: n.get("clickable") == "true"))
            signing_out = True
            continue
        switches = [n for n in nodes if "Embedded Tailscale" in text_of(n)
                    and (n.get("checkable") == "true" or "Switch" in n.get("class", "") or n.get("clickable") == "true")]
        if not switches and "Embedded Tailscale" in labels:
            switches = [n for n in nodes if "Switch" in n.get("class", "")][:1]
        if switches and not activated:
            if switches[0].get("checked") == "true":
                raise RuntimeError("Expected a fresh install with opt-in disabled")
            tap(switches[0])
            activated = True
            print("Enabled the embedded node", flush=True)
            continue
        if not activated and "Embedded Tailscale" not in labels:
            for name in ("Connect locally instead", "Add environment", "While using the app",
                         "Only this time", "Allow", "Continue", "Got it", "Skip"):
                found = next((n for n in nodes if text_of(n).casefold() == name.casefold()), None)
                if found is not None:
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
