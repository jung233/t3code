import type { BrowserWindow } from "electron";
import { DISPLAY_POWER_CHANNEL } from "../ipc/channels.ts";

const WM_POWERBROADCAST = 0x0218;
const PBT_POWERSETTINGCHANGE = 0x8013;
// GUID_SESSION_DISPLAY_STATUS, in Win32 GUID byte order.
const sessionDisplay = Buffer.from("0ec2842b23addf4d93db05ffbd7efca5", "hex");

export function displayPowerEvent(data: Buffer): boolean | undefined {
  if (data.length < 24 || !data.subarray(0, 16).equals(sessionDisplay) || data.readUInt32LE(16) !== 4) {
    return undefined;
  }
  const state = data.readUInt32LE(20);
  return state === 1 ? true : state === 0 || state === 2 ? false : undefined;
}

const pointerValue = (data: Buffer) =>
  data.length >= 8 ? data.readBigUInt64LE() : BigInt(data.readUInt32LE());

function bind(koffi: typeof import("koffi")) {
  const user = koffi.load("user32.dll");
  const kernel = koffi.load("kernel32.dll");
  const self = kernel.func("__stdcall", "GetCurrentProcess", "void *", [])();
  const read = kernel.func("__stdcall", "ReadProcessMemory", "int32", [
    "void *", "uintptr_t", "void *", "size_t", "void *",
  ]);
  const register = user.func("__stdcall", "RegisterPowerSettingNotification", "void *", [
    "uintptr_t", "void *", "uint32",
  ]);
  const unregister = user.func("__stdcall", "UnregisterPowerSettingNotification", "int32", ["void *"]);
  return {
    register: (handle: Buffer) => register(pointerValue(handle), sessionDisplay, 0),
    unregister: (handle: unknown) => unregister(handle),
    readEvent: (param: Buffer) => {
      const data = Buffer.alloc(24);
      // Copy the OS event synchronously while the window procedure owns it.
      return read(self, pointerValue(param), data, data.length, null) ? displayPowerEvent(data) : undefined;
    },
  };
}

let bindings: ReturnType<typeof bind> | undefined;

export async function observeDisplayPower(win: BrowserWindow) {
  const api = bindings ??= bind(await import("koffi"));
  if (win.isDestroyed() || win.isWindowMessageHooked(WM_POWERBROADCAST)) return;
  let awake: boolean | undefined;
  const publish = () => {
    if (awake !== undefined && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(DISPLAY_POWER_CHANNEL, awake);
    }
  };
  win.hookWindowMessage(WM_POWERBROADCAST, (kind, param) => {
    if (kind.readUInt32LE() !== PBT_POWERSETTINGCHANGE) return;
    const next = api.readEvent(param);
    if (next === undefined || next === awake) return;
    awake = next;
    publish();
  });
  const registration = api.register(win.getNativeWindowHandle());
  if (!registration) {
    win.unhookWindowMessage(WM_POWERBROADCAST);
    throw new Error("Windows display power registration failed");
  }
  win.webContents.on("did-finish-load", publish);
  win.once("closed", () => api.unregister(registration));
}
