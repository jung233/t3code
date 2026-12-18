"""Resolve a release and apply the fork's changes to its exact upstream tag."""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess as sp
import tempfile

from publish import update_feed

repo = "jung233/t3code"
upstream = "pingdotgg/t3code"
start = "2026-12-18T01:50:19Z"
tag_pattern = re.compile(r"v\d+\.\d+\.\d+(?:-nightly\.\d{8}\.\d+)?")

def read(*cmd):
    return sp.check_output(cmd, text=True).strip()

def git(*args):
    return read("git", *args)

def api(path):
    return json.loads(read("gh", "api", "repos/" + path))

def output(**values):
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
        for key, val in values.items():
            assert "\n" not in str(val)
            print(f"{key}={val}", file=out)

def reconcile_feeds(releases):
    """Recover a published release interrupted between publication and its feed commit."""
    newest = {}
    for release in sorted(releases, key=lambda r: r["published_at"] or ""):
        tag = release["tag_name"]
        if tag.endswith("-raymond-branch") and tag_pattern.fullmatch(tag.removesuffix("-raymond-branch")):
            newest["nightly" if "-nightly." in tag else "latest"] = release
    if not newest:
        return
    indexed = set()
    branch = "refs/heads/raymond-updates"
    if git("ls-remote", "--heads", "origin", branch):
        git("fetch", "--depth=1", "--no-tags", "origin", branch)
        indexed.update(git("ls-tree", "-r", "--name-only", "FETCH_HEAD").splitlines())
    for track, release in newest.items():
        tag = release["tag_name"]
        version = tag[1:]
        marker = f"versions/{version}.json"
        names = [track + ".yml", "android-" + track + ".json", "server-" + track + ".json"]
        if indexed.issuperset([marker, *names]):
            continue
        assets = {a["name"]: a for a in release["assets"]}
        files = {}
        with tempfile.TemporaryDirectory() as folder:
            read("gh", "release", "download", tag, "--repo", repo, "--dir", folder,
                 *(arg for name in names for arg in ("--pattern", name)))
            for name in names:
                content = (Path(folder) / name).read_bytes()
                if assets[name]["digest"] != "sha256:" + hashlib.sha256(content).hexdigest():
                    raise RuntimeError("Feed digest mismatch for " + name)
                if json.loads(content)["version"] != version:
                    raise RuntimeError("Feed version mismatch for " + name)
                files[name] = content
        expected = f"https://github.com/{repo}/releases/download/{tag}/T3-Code-{version}-x64.exe"
        desktop = json.loads(files[names[0]])
        if desktop["path"] != expected or [f["url"] for f in desktop["files"]] != [expected]:
            raise RuntimeError("Unexpected desktop update source")
        apk = assets[f"T3-Code-{version}-android-arm64-v8a.apk"]
        if apk["digest"] != "sha256:" + json.loads(files[names[1]])["sha256"]:
            raise RuntimeError("Unexpected Android digest")
        files[marker] = files[names[2]]
        update_feed(files, version)
        print("Restored release indexes for", version)

def next_release():
    releases = api(f"{upstream}/releases?per_page=100")
    local = {r["tag_name"]: r for r in api(f"{repo}/releases?per_page=100") if not r["draft"]}
    reconcile_feeds(local.values())
    candidates = sorted((r for r in releases if not r["draft"] and
                         r["published_at"] and r["published_at"] >= start and
                         tag_pattern.fullmatch(r["tag_name"])), key=lambda r: (r["published_at"], r["id"]))
    for r in candidates:
        if r["tag_name"] + "-raymond-branch" not in local:
            return r
    return None

def build_source(release):
    # The merge base separates the fork changes from commits newer than the release.
    tag = release["tag_name"]
    git("sparse-checkout", "disable")
    if git("rev-parse", "--is-shallow-repository") == "true":
        git("fetch", "--unshallow", "--no-tags", "origin", "meshdesk")
    git("fetch", "--no-tags", f"https://github.com/{upstream}.git",
        "refs/heads/main:refs/remotes/official/main", f"refs/tags/{tag}:refs/remotes/official/release")
    source = git("rev-parse", "HEAD")
    base = git("merge-base", "HEAD", "refs/remotes/official/main")
    target = git("rev-parse", "refs/remotes/official/release^{commit}")
    print(f"Branch {source}, base {base}, official {target}", flush=True)
    output(upstream=target)
    patch = sp.check_output(["git", "diff", "--binary", "--full-index", base, source,
                             "--", ".", ":(exclude).github/workflows", ":(exclude).github/raymond"])
    git("switch", "--detach", target)
    sp.run(["git", "apply", "--3way", "--index", "--whitespace=nowarn"], input=patch, check=True)
    git("restore", "--source=" + source, "--staged", "--worktree", "--", ".github/workflows", ".github/raymond")
    sp.run(["python3", ".github/raymond/privacy.py"], check=True)
    tree = git("write-tree")
    previous = git("ls-remote", "--heads", "origin", "refs/heads/raymond-builds")
    parents = ["-p", target]
    if previous:
        prev = previous.split()[0]
        git("fetch", "--no-tags", "origin", "refs/heads/raymond-builds")
        if git("rev-parse", prev + "^{tree}") == tree:
            return prev
        parents.extend(["-p", prev])
    build = git("commit-tree", tree, *parents, "-m", f"release: {tag}-raymond-branch from {source}")
    git("push", "origin", build + ":refs/heads/raymond-builds")
    return build

if __name__ == "__main__":
    git("config", "user.name", "github-actions[bot]")
    git("config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com")
    release = next_release()
    if release:
        version = release["tag_name"][1:] + "-raymond-branch"
        channel = "nightly" if "-nightly." in version else "latest"
        published = dt.datetime.fromisoformat(release["published_at"].replace("Z", "+00:00"))
        code = int(published.timestamp()) - 1577836800
        assert 3 <= code <= 2100000000
        source = build_source(release)
        output(version=version, channel=channel, code=code, source=source)
        print("Preparing", version, "at", source)
    else:
        print("All eligible official releases are published.")
