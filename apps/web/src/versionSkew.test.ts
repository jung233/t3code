import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const branding = vi.hoisted(() => ({ APP_VERSION: "0.0.34" }));
vi.mock("./branding", () => branding);
import { manualServerUpdateCommand, resolveVersionMismatch } from "./versionSkew";

const MISMATCH_HINT =
  "Version mismatch. Try syncing the client and server to the same T3 Code version.";

describe("versionSkew", () => {
  it.each(["0.1.17", "0.1.17-nightly.20261218.6418"])(
    "compares branch revisions only between Raymond installations of %s",
    (official) => {
      const first = `${official}-raymond-branch-0.9`;
      const second = `${official}-raymond-branch-0.10`;
      expect(resolveVersionMismatch(official, second)).toBeNull();
      expect(resolveVersionMismatch(second, official)).toBeNull();
      expect(resolveVersionMismatch(second, first)).toBeNull();
      expect(resolveVersionMismatch(first, second)?.clientVersion).toBe(second);
    },
  );

  it("uses the official build as the update target for an older official desktop", () => {
    const official = "0.1.17-nightly.20261218.6418";
    const branch = `${official}-raymond-branch-0.2`;
    expect(resolveVersionMismatch("0.1.17-nightly.20261218.6412", branch)?.clientVersion).toBe(
      official,
    );
    expect(resolveVersionMismatch("0.1.17-nightly.20261218.6419", branch)).toBeNull();
    expect(resolveVersionMismatch(branch, "0.1.17-nightly.20261218.6419")?.clientVersion).toBe(
      "0.1.17-nightly.20261218.6419",
    );
  });

  it("updates only the proven install and safely quotes its paths", () => {
    expect(manualServerUpdateCommand("0.0.45", { kind: "npm-global", prefix: "/opt/node" })).toBe(
      "npm install --global --prefix '/opt/node' t3@0.0.45",
    );
    expect(
      manualServerUpdateCommand("0.0.45", { kind: "npm-global", prefix: "/opt/maria's node" }),
    ).toBe("npm install --global --prefix '/opt/maria'\\''s node' t3@0.0.45");
    expect(
      manualServerUpdateCommand("0.0.45", {
        kind: "t3-launcher",
        launcher: "t3",
        baseDir: "/home/u/.t3",
      }),
    ).toBe("'t3' update --base-dir '/home/u/.t3' 0.0.45");
    expect(
      manualServerUpdateCommand("0.0.45", {
        kind: "t3-launcher",
        launcher: "/opt/maria's bin/t3",
        baseDir: "/data/t3 home",
      }),
    ).toBe("'/opt/maria'\\''s bin/t3' update --base-dir '/data/t3 home' 0.0.45");
  });
  beforeEach(() => {
    branding.APP_VERSION = "0.0.34";
  });

  it("returns a mismatch when the server is behind the client", () => {
    expect(resolveVersionMismatch("0.0.33")).toEqual({
      clientVersion: "0.0.34",
      serverVersion: "0.0.33",
      hint: MISMATCH_HINT,
    });
  });

  it("does not warn when the server is ahead of the client", () => {
    expect(resolveVersionMismatch("0.0.35")).toBeNull();
    expect(resolveVersionMismatch("9.9.9")).toBeNull();
  });

  it.each(["0.0.34-nightly.20260823.1124"])(
    "warns when nightly server %s is behind a nightly client on the same release",
    (serverVersion) => {
      branding.APP_VERSION = "0.0.34-nightly.20260824.1125";

      expect(resolveVersionMismatch(serverVersion)).toEqual({
        clientVersion: "0.0.34-nightly.20260824.1125",
        serverVersion,
        hint: MISMATCH_HINT,
      });
    },
  );
});
