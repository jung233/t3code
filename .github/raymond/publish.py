"""Publish GitHub-verified files, then atomically advance the branch update indexes."""
import base64
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess as sp
import tempfile
from upstream import verify_publication
from versioning import RELEASE, feed_files

def run(*cmd, data=None, env=None):
    return sp.check_output(cmd, input=data, env=env).decode().strip()

def git(*args):
    return run("git", *args)

def digest(path, algorithm="sha256"):
    with path.open("rb") as f:
        return hashlib.file_digest(f, algorithm)

def encoded(value):
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode()

def update_feed(files, version):
    branch = "refs/heads/raymond-updates"
    existing = git("ls-remote", "--heads", "origin", branch)
    with tempfile.TemporaryDirectory() as tmp:
        env = dict(os.environ, GIT_INDEX_FILE=os.path.join(tmp, "feed.index"))
        def idx(*args):
            return run("git", *args, env=env)
        parents = []
        if existing:
            git("fetch", "--no-tags", "--depth=1", "origin", branch)
            previous = git("rev-parse", "FETCH_HEAD")
            parents = ["-p", previous]
            idx("read-tree", previous)
        for name, content in files.items():
            blob = run("git", "hash-object", "-w", "--stdin", data=content)
            idx("update-index", "--add", "--cacheinfo", f"100644,{blob},{name}")
        tree = idx("write-tree")
        if parents and tree == git("rev-parse", previous + "^{tree}"):
            return
        commit = git("commit-tree", tree, *parents, "-m", "Update " + version)
        git("push", "origin", commit + ":" + branch)

def publish():
    version = os.environ["VERSION"]
    source, upstream = os.environ["SOURCE"], os.environ["UPSTREAM"]
    track, code = os.environ["TRACK"], int(os.environ["CODE"])
    parts = RELEASE.fullmatch("v" + version)
    assert parts
    branch_commit = os.environ["BRANCH_COMMIT"]
    assert track == ("nightly" if "-nightly." in version else "latest")
    assert all(re.fullmatch("[a-f0-9]{40}", sha) for sha in (source, upstream, branch_commit))
    tag = "v" + version
    repo = "jung233/t3code"
    assert os.environ["GITHUB_REPOSITORY"] == repo
    git("config", "user.name", "github-actions[bot]")
    git("config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com")
    git("fetch", "--no-tags", "origin", source)
    verify_publication(parts["official"], source, upstream, branch_commit)
    migrations = git("ls-tree", "--name-only", source + ":apps/server/src/persistence/Migrations")
    migration = max(int(m) for m in re.findall(r"^(\d+)_\w+\.ts$", migrations, re.M))
    folder = Path("assets")
    exe = folder / f"T3-Code-{version}-x64.exe"
    apk = folder / f"T3-Code-{version}-android-arm64-v8a.apk"
    runtime = folder / f"t3-{version}-linux-x64.tar.gz"
    assert all(p.is_file() and p.stat().st_size > 0 for p in (exe, apk, runtime))
    common = f"https://github.com/{repo}/releases/download/{tag}/"
    sha512 = base64.b64encode(digest(exe, "sha512").digest()).decode()
    day = dt.datetime.fromtimestamp(code + 1577836800, dt.timezone.utc).isoformat()
    desktop = encoded({"version": version, "releaseName": "T3 Code " + version,
        "files": [{"url": common + exe.name, "sha512": sha512, "size": exe.stat().st_size}],
        "path": common + exe.name, "sha512": sha512, "releaseDate": day})
    android = encoded({"version": version, "versionCode": code, "size": apk.stat().st_size,
                       "sha256": digest(apk).hexdigest()})
    server = encoded({"version": version, "t3code": {"databaseMigration": migration}})
    files = {track + ".yml": desktop, "android-" + track + ".json": android,
             "server-" + track + ".json": server,
             "branch-state.json": encoded({"version": version, "versionCode": code,
                 "officialVersion": parts["official"][1:], "branchVersion": parts["revision"],
                 "branchCommit": branch_commit, "upstreamCommit": upstream, "source": source})}
    for name, content in files.items():
        (folder / name).write_bytes(content)
    hashes = {p.name: digest(p).hexdigest() for p in sorted(folder.iterdir())}
    sums = "".join(f"{h}  {name}\n" for name, h in hashes.items())
    for name in ("SHA256SUMS", "SHA256SUMS.txt"):
        (folder / name).write_text(sums)
        hashes[name] = digest(folder / name).hexdigest()
    remote = git("ls-remote", "--tags", "origin", "refs/tags/" + tag)
    if not remote:
        git("push", "origin", source + ":refs/tags/" + tag)
    elif remote.split()[0] != source:
        raise RuntimeError("A different source already owns this tag")
    previous = json.loads(run("gh", "api", f"repos/{repo}/releases?per_page=100"))
    existing = next((r for r in previous if r["tag_name"] == tag), None)
    notes = (
        "Windows x64 installer and Android ARM64 APK. The Windows installer upgrades T3 Code in place. "
        "The Android APK uses the existing branch signing identity.\n\n"
        "Choose Embedded Tailscale or Reuse system Tailscale under Sharing & access. "
        "Use Embedded Tailscale on Android to scan the pairing link.\n\n"
        "Updates come from jung233/t3code. The Windows installer is unsigned. "
        "SHA256SUMS covers the installers, Linux x64 runtime and update metadata.\n\n"
        f"Official [{parts['official']}](https://github.com/pingdotgg/t3code/commit/{upstream}) · "
        f"[raymond-branch {parts['revision']}](https://github.com/jung233/t3code/commit/{branch_commit}) · "
        f"[The difference](https://github.com/jung233/t3code/blob/{source}/README.md#the-difference)"
    )
    if not existing:
        run("gh", "release", "create", tag, "--verify-tag", "--target", source, "--draft",
            "--title", "T3 Code " + version, "--notes", notes,
            *([] if track == "latest" else ["--prerelease"]))
    if not existing or existing["draft"]:
        run("gh", "release", "upload", tag, *map(str, sorted(folder.iterdir())), "--clobber")
    release = json.loads(run("gh", "release", "view", tag, "--json", "assets,isDraft,url"))
    assets = {p["name"]: p.get("digest") for p in release["assets"]}
    for name, sha in hashes.items():
        if assets.get(name) != "sha256:" + sha:
            raise RuntimeError("GitHub digest mismatch for " + name)
    if release["isDraft"]:
        verify_publication(parts["official"], source, upstream, branch_commit)
        run("gh", "release", "edit", tag, "--draft=false",
            "--latest=" + ("true" if track == "latest" else "false"))
    update_feed(feed_files(track, files, version), version)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
        print(f"Published [{tag}]({release['url']}) and {track} update metadata.", file=summary)

if __name__ == "__main__":
    publish()
