import { describe, expect, it } from "vite-plus/test";
import { displayPowerEvent } from "./WindowsDisplayPower.ts";

describe("Windows session display power", () => {
  it("decodes off, on and dimmed session messages", () => {
    const data = Buffer.from("0ec2842b23addf4d93db05ffbd7efca50400000000000000", "hex");
    expect(displayPowerEvent(data)).toBe(false);
    data.writeUInt32LE(1, 20);
    expect(displayPowerEvent(data)).toBe(true);
    data.writeUInt32LE(2, 20);
    expect(displayPowerEvent(data)).toBe(false);
    data.writeUInt32LE(3, 20);
    expect(displayPowerEvent(data)).toBeUndefined();
    expect(displayPowerEvent(data.subarray(0, 22))).toBeUndefined();
    data.writeUInt32LE(1, 20);
    data.writeUInt32LE(0, 0);
    expect(displayPowerEvent(data)).toBeUndefined();
  });
});
