"""Resolve a release and apply the fork's changes to its exact upstream tag."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess as sp
import tempfile

from publish import update_feed
import upstream as upstream_git
from upstream import git
from versioning import RELEASE, feed_files, plan, product_path, release_history

repo = "jung233/t3code"
upstream = upstream_git.OFFICIAL

def read(*cmd):
    return sp.check_output(cmd, text=True).strip()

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
        if RELEASE.fullmatch(tag):
            newest["nightly" if "-nightly." in tag else "latest"] = release
    if not newest:
        return None
    indexed = set()
    state = None
    last = max(newest.values(), key=lambda r: r["published_at"])["tag_name"]
    branch = "refs/heads/raymond-updates"
    if git("ls-remote", "--heads", "origin", branch):
        git("fetch", "--depth=1", "--no-tags", "origin", branch)
        indexed.update(git("ls-tree", "-r", "--name-only", "FETCH_HEAD").splitlines())
        if "branch-state.json" in indexed:
            state = json.loads(git("show", "FETCH_HEAD:branch-state.json"))
    for track, release in newest.items():
        tag = release["tag_name"]
        version = tag[1:]
        marker = f"versions/{version}.json"
        names = [track + ".yml", "android-" + track + ".json", "server-" + track + ".json"]
        if indexed.issuperset([marker, *names, "desktop/" + names[0]]) and (
            tag != last or (state and state["version"] == version)
        ):
            continue
        if tag == last:
            names.append("branch-state.json")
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
        if tag == last:
            state = json.loads(files["branch-state.json"])
        update_feed(feed_files(track, files, version), version)
        print("Restored release indexes for", version)
    if not state or not re.fullmatch("[a-f0-9]{40}", state["branchCommit"]):
        raise RuntimeError("Review the branch release state")
    return state

def history():
    if git("rev-parse", "--is-shallow-repository") == "true":
        git("fetch", "--unshallow", "--no-tags", "origin", "meshdesk")

def is_upstream_sync(commit, parents):
    return (len(parents) == 2 and
            git("show", "-s", "--format=%s", commit) == f"chore(sync): merge {upstream}@{parents[1]}")

def changed_since(previous):
    if git("rev-parse", "HEAD") == previous:
        return False
    history()
    git("merge-base", "--is-ancestor", previous, "HEAD")
    for commit in git("rev-list", "--first-parent", previous + "..HEAD").splitlines():
        parents = git("show", "-s", "--format=%P", commit).split()
        if is_upstream_sync(commit, parents):
            continue
        paths = git("diff", "--name-only", "-z", parents[0], commit).split("\0")
        if any(product_path(path) for path in paths):
            return True
    return False

def releases_for(repository):
    return release_history(
        lambda page: api(f"{repository}/releases?per_page=100&page={page}"),
        upstream=repository == upstream,
    )

def next_release():
    local = {r["tag_name"]: r for r in releases_for(repo) if not r["draft"]}
    state = reconcile_feeds(local.values())
    changed = changed_since(state["branchCommit"]) if state else False
    if os.environ.get("GITHUB_EVENT_NAME") == "push" and state and not changed:
        return None
    selected = plan(releases_for(upstream), local, state, changed)
    if not selected and state and os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch":
        history()
        git("fetch", "--no-tags", "origin", state["source"])
        upstream_git.verify_publication("v" + state["officialVersion"], state["source"],
                                        state["upstreamCommit"], state["branchCommit"])
    return selected

def release_patch_source(source, target):
    """Use the fork's resolutions closest to the tag, retaining later fork edits."""
    exclusions = [":(exclude)" + path for path in upstream_git.AUTOMATION]
    while True:
        parents = git("show", "-s", "--format=%P", source).split()
        if not parents or not upstream_git.is_ancestor(target, parents[0]):
            return source
        if is_upstream_sync(source, parents):
            if not upstream_git.is_ancestor(parents[1], "refs/remotes/official/main"):
                return source
        elif len(parents) != 1 or git("diff", "--name-only", parents[0], source, "--", ".", *exclusions):
            return source
        source = parents[0]

def build_source(release, branch_tag):
    # The merge base separates the fork changes from commits newer than the release.
    tag = release["tag_name"]
    history()
    git("fetch", "--no-tags", upstream_git.URL,
        "refs/heads/main:refs/remotes/official/main", f"refs/tags/{tag}:refs/remotes/official/release")
    target = git("rev-parse", "refs/remotes/official/release^{commit}")
    expected = release.get("target_commitish") or ""
    if re.fullmatch("[a-f0-9]{40}", expected) and expected != target:
        raise RuntimeError(f"Official release {tag} and its tag point to different commits")
    source = upstream_git.ensure_merged(target)
    patch_source = release_patch_source(source, target)
    base = git("merge-base", patch_source, "refs/remotes/official/main")
    if upstream_git.is_ancestor(base, target):
        base = target
    print(f"Branch {source}, fork patch {patch_source}, base {base}, official {target}", flush=True)
    output(upstream=target, branch_commit=source)
    if base != target or patch_source != source:
        # The tag can have an older version of a deleted file than the patch base.
        present = git("ls-tree", "-r", "--name-only", patch_source, "--", *upstream_git.REMOVED_TELEMETRY).splitlines()
        deleted = [path for path in upstream_git.REMOVED_TELEMETRY if path not in present]
        excluded = (*upstream_git.AUTOMATION, *deleted)
        patch = sp.check_output(["git", "diff", "--binary", "--full-index", base, patch_source,
                                 "--", ".", *(":(exclude)" + path for path in excluded)])
        git("switch", "--detach", target)
        if deleted:
            git("rm", "--quiet", "--ignore-unmatch", "--", *deleted)
        if patch:
            sp.run(["git", "apply", "--3way", "--index", "--whitespace=nowarn"], input=patch, check=True)
        git("restore", "--source=" + source, "--staged", "--worktree", "--", *upstream_git.AUTOMATION)
    upstream_git.check_privacy()
    tree = git("write-tree")
    existing = git("ls-remote", "--tags", "origin", "refs/tags/" + branch_tag)
    if existing:
        build = existing.split()[0]
        git("fetch", "--no-tags", "origin", "refs/tags/" + branch_tag)
        if git("rev-parse", build + "^{tree}") != tree:
            raise RuntimeError("Review the existing draft before changing its source")
    else:
        build = git("commit-tree", tree, "-p", target, "-p", source, "-m", f"release: {branch_tag} from {source}")
    upstream_git.check_candidate(build, target, source)
    ref = "refs/tags/raymond-ci-" + os.environ["GITHUB_RUN_ID"] + "-" + os.environ["GITHUB_RUN_ATTEMPT"]
    git("push", "origin", build + ":" + ref)
    return build

if __name__ == "__main__":
    git("config", "user.name", "github-actions[bot]")
    git("config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com")
    selected = next_release()
    if selected:
        release, tag, code = selected
        version = tag[1:]
        channel = "nightly" if "-nightly." in version else "latest"
        source = build_source(release, tag)
        output(version=version, channel=channel, code=code, source=source)
        print("Preparing", version, "at", source)
    else:
        print("No new release needed. Earlier official releases stay skipped.")
