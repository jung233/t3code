"""Keep the official release name intact and count published fork revisions independently."""
import datetime as dt
import re

INITIAL_REVISION = "0.1"
FIRST_NIGHTLY = "2026-12-18T01:50:19Z"
OFFICIAL = re.compile(r"v\d+\.\d+\.\d+(?:-nightly\.\d{8}\.\d+)?")
RELEASE = re.compile(rf"(?P<official>{OFFICIAL.pattern})-raymond-branch-(?P<revision>(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))")

def release_history(fetch_page, *, upstream=False):
    """Keep older official tags visible when fork-only releases fill a page."""
    page = 1
    seen = set()
    while True:
        batch = fetch_page(page)
        for release in batch:
            if release["id"] not in seen:
                seen.add(release["id"])
                yield release
        if len(batch) < 100:
            return
        if upstream and all(r["published_at"] and r["published_at"] < FIRST_NIGHTLY for r in batch):
            return
        page += 1

def product_path(path):
    if re.search(r"(^|/)(__tests__|tests?|fixtures|docs)(/|$)|(?:\.test|\.spec|_test)\.\w+$|\.md$", path):
        return False
    if path.startswith(("scripts/verify-", "scripts/smoke-")):
        return False
    return path.startswith(("apps/", "packages/", "native/", "scripts/", "patches/")) or path in {
        "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "vite.config.ts", "turbo.json",
    }

def advance(revision):
    major, minor = revision.split(".")
    return f"{int(major)}.{int(minor) + 1}"

def plan(upstream, published, state, changed):
    eligible = sorted((r for r in upstream if not r["draft"] and r["published_at"] and
                       r["published_at"] >= FIRST_NIGHTLY and OFFICIAL.fullmatch(r["tag_name"])),
                      key=lambda r: (r["published_at"], r["id"]))
    if not eligible:
        return None
    released = set()
    for tag in published:
        match = RELEASE.fullmatch(tag)
        if match:
            released.add(match["official"])
        elif tag.endswith("-raymond-branch"):
            released.add(tag.removesuffix("-raymond-branch"))
    next_official = next((r for r in eligible if r["tag_name"] not in released), None)
    if next_official is None:
        if state and not changed:
            return None
        next_official = next((r for r in reversed(eligible) if "-nightly." in r["tag_name"]), eligible[-1])
    revision = state["branchVersion"] if state else INITIAL_REVISION
    if state and changed:
        revision = advance(revision)
    tag = next_official["tag_name"] + "-raymond-branch-" + revision
    if tag in published:
        return None
    if not RELEASE.fullmatch(tag):
        raise ValueError("Unexpected official or branch version")
    timestamp = dt.datetime.fromisoformat(next_official["published_at"].replace("Z", "+00:00"))
    code = max(int(timestamp.timestamp()) - 1577836800, (state or {}).get("versionCode", 2) + 1)
    if not 3 <= code <= 2100000000:
        raise ValueError("Android versionCode outside the supported range")
    return next_official, tag, code

def feed_files(track, files, version):
    """Legacy Windows clients recognize only the original Nightly suffix."""
    import json
    index = track + ".yml"
    result = dict(files)
    result["desktop/" + index] = files[index]
    result["versions/" + version + ".json"] = files["server-" + track + ".json"]
    if track == "nightly":
        legacy = json.loads(files[index])
        legacy["version"] = version.split("-raymond-branch-")[0] + "-raymond-branch"
        # Both indexes point at the byte-identical, fully versioned installer.
        result[index] = (json.dumps(legacy, indent=2) + "\n").encode()
    return result
