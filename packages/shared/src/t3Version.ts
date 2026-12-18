import { compareSemverVersions } from "./semver.ts";

const raymondVersion =
  /^(v?\d+\.\d+\.\d+(?:-(?:nightly|preview)\.\d{8}\.\d+)?)-(?:233|raymond-branch(?:-(\d+\.\d+))?)$/;

export function splitT3Version(version: string) {
  const [release = ""] = version.trim().split("+", 1);
  const match = raymondVersion.exec(release);
  return {
    official: match?.[1] ?? release,
    revision: match ? (match[2] ?? "0.0") : null,
  };
}

/** Pairwise update check. Each official build matches every Raymond revision of that build. */
export function compareT3Versions(
  left: string,
  right: string,
  compare = compareSemverVersions,
): number {
  const a = splitT3Version(left);
  const b = splitT3Version(right);
  const upstream = compare(a.official, b.official);
  return upstream === 0 && a.revision !== null && b.revision !== null
    ? compare(a.revision, b.revision)
    : upstream;
}

/** A host installs releases from its own feed. Give official hosts the upstream tag. */
export function t3UpdateTargetForHost(installed: string | undefined, target: string): string {
  const release = splitT3Version(target);
  return installed && release.revision !== null && splitT3Version(installed).revision === null
    ? release.official
    : target;
}
