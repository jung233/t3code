"""Merge official commits into meshdesk and verify the source of each release."""
import os
import subprocess as sp
from pathlib import Path

OFFICIAL = "pingdotgg/t3code"
URL = f"https://github.com/{OFFICIAL}.git"
BRANCH = "refs/heads/meshdesk"
AUTOMATION = (".github/workflows", ".github/raymond")


def git(*args):
    return sp.check_output(["git", *args], text=True).strip()


def is_ancestor(older, newer):
    status = sp.run(["git", "merge-base", "--is-ancestor", older, newer])
    if status.returncode == 1:
        return False
    status.check_returncode()
    return True


def check_privacy():
    sp.run(["python3", ".github/raymond/privacy.py"], check=True)


def ensure_merged(target):
    """Use the same protected merge for a scheduled sync and a missing release commit."""
    if not is_ancestor(target, "HEAD"):
        merge = sp.run(["git", "merge", "--no-ff", "--no-commit", target])
        if merge.returncode and not git("ls-files", "-u"):
            merge.check_returncode()
        git("restore", "--source=HEAD", "--staged", "--worktree", "--", *AUTOMATION)
        conflicts = git("diff", "--name-only", "--diff-filter=U")
        if conflicts:
            raise RuntimeError(f"Resolve upstream conflicts on meshdesk:\n{conflicts}")
        check_privacy()
        git("commit", "-m", f"chore(sync): merge {OFFICIAL}@{target}")
        if not is_ancestor(target, "HEAD"):
            raise RuntimeError(f"Merge is missing official commit {target}")
        git("push", "origin", "HEAD:" + BRANCH)

    head = git("rev-parse", "HEAD")
    remote = git("ls-remote", "--exit-code", "origin", BRANCH).split()[0]
    if remote != head or not is_ancestor(target, remote):
        raise RuntimeError("Remote meshdesk changed during release preparation")
    print(f"Verified official commit {target} on meshdesk at {head}", flush=True)
    return head


def check_candidate(source, target, branch):
    parents = git("show", "-s", "--format=%P", source).split()
    if parents != [target, branch] or not is_ancestor(target, branch):
        raise RuntimeError("Release source, official commit and merged branch disagree")


def verify_publication(tag, source, target, branch):
    ref = "refs/tags/" + tag
    peeled = ref + "^{}"
    remote = git("ls-remote", "--exit-code", "--tags", URL, ref, peeled)
    refs = {name: sha for sha, name in (row.split() for row in remote.splitlines())}
    if refs.get(peeled, refs.get(ref)) != target:
        raise RuntimeError(f"Official tag {tag} changed during the build")
    git("fetch", "--no-tags", "origin", BRANCH)
    if not is_ancestor(branch, "FETCH_HEAD"):
        raise RuntimeError(f"Remote meshdesk is missing the build's branch commit {branch}")
    check_candidate(source, target, branch)
    print(f"Verified {tag} at {target}, meshdesk {branch}, release {source}", flush=True)


if __name__ == "__main__":
    git("fetch", "--no-tags", URL, "refs/heads/main")
    official = git("rev-parse", "FETCH_HEAD^{commit}")
    head = ensure_merged(official)
    with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a") as summary:
        print(f"Verified official main {official} on meshdesk at {head}.", file=summary)
