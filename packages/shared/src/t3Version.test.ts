import { describe, expect, it } from "vite-plus/test";

import { acceptsTrackSwitchRelease, cliReleaseChannelOf } from "./cliRelease.ts";
import { compareT3Versions, t3UpdateTargetForHost } from "./t3Version.ts";

const nightly = "0.1.17-nightly.20261218.6418";
const branch = `${nightly}-raymond-branch-0.10`;

describe("T3 release comparisons", () => {
  it.each(["0.1.17", nightly, "0.1.17-preview.20261218.6418"])(
    "matches both editions of %s in either direction",
    (official) => {
      const fork = `${official}-raymond-branch-0.1`;
      expect(compareT3Versions(official, fork)).toBe(0);
      expect(compareT3Versions(fork, official)).toBe(0);
      expect(compareT3Versions(`v${fork}+local`, official)).toBe(0);
      expect(cliReleaseChannelOf(fork)).toBe(cliReleaseChannelOf(official));
    },
  );

  it("orders upstream builds before numeric branch revisions", () => {
    const previous = `${nightly}-raymond-branch-0.9`;
    expect(compareT3Versions(previous, branch)).toBeLessThan(0);
    expect(compareT3Versions(branch, previous)).toBeGreaterThan(0);
    expect(compareT3Versions(branch, `${nightly}-raymond-branch-1.0`)).toBeLessThan(0);
    expect(compareT3Versions(branch, "0.1.17-nightly.20261218.6419")).toBeLessThan(0);
    expect(
      compareT3Versions(branch, "0.1.17-nightly.20261219.1-raymond-branch-0.1"),
    ).toBeLessThan(0);
    expect(compareT3Versions("0.1.17-nightly.20261218.999", branch)).toBeLessThan(0);
    expect(compareT3Versions("0.1.17-rc.1", "0.1.17")).toBeLessThan(0);
    expect(acceptsTrackSwitchRelease(nightly, "nightly", branch)).toBe(true);
    expect(acceptsTrackSwitchRelease(previous, "nightly", branch)).toBe(false);
  });

  it.each(["-233", "-raymond-branch"])("recognizes legacy %s builds", (suffix) => {
    const legacy = nightly + suffix;
    expect(compareT3Versions(legacy, nightly)).toBe(0);
    expect(compareT3Versions(legacy, branch)).toBeLessThan(0);
    expect(t3UpdateTargetForHost(legacy, branch)).toBe(branch);
  });

  it("addresses each machine with a target from its own release line", () => {
    expect(t3UpdateTargetForHost("0.1.16", branch)).toBe(nightly);
    expect(t3UpdateTargetForHost("0.1.16-raymond-branch-0.9", branch)).toBe(branch);
    expect(t3UpdateTargetForHost(branch, nightly)).toBe(nightly);
    expect(t3UpdateTargetForHost(undefined, branch)).toBe(branch);
  });
});
