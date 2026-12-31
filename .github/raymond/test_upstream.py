"""Exercise release preparation against temporary official and fork Git repositories."""
from contextlib import chdir
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import prepare
import upstream
from upstream import git

TAG = "v0.1.17-nightly.20261218.6418"
BRANCH_TAG = TAG + "-raymond-branch-0.1"
SOURCE_MAP = "infra/relay/src/mobileTelemetry/sourceMap.ts"
TASK_ANALYTICS = "apps/server/src/telemetry/DelegatedTaskAnalytics.ts"


class ReleaseFeed(unittest.TestCase):
    def test_reconcile_uses_only_the_nightly_feed(self):
        releases = [
            {"tag_name": BRANCH_TAG, "published_at": "2026-12-18T02:00:00Z", "id": 1},
            {"tag_name": "v0.1.18-raymond-branch-0.1", "published_at": "2026-12-18T03:00:00Z", "id": 2},
        ]
        state = {"version": BRANCH_TAG[1:], "branchCommit": "a" * 40}
        names = ["branch-state.json", "desktop/nightly.yml", "nightly.yml", "android-nightly.json",
                 "server-nightly.json", f"versions/{state['version']}.json"]
        with patch.object(prepare, "git", side_effect=["ref", "", "\n".join(names), json.dumps(state)]):
            self.assertEqual(prepare.reconcile_feeds(releases), state)
        self.assertIsNone(prepare.reconcile_feeds(releases[1:]))


class ReleaseSource(unittest.TestCase):
    def commit(self, files):
        for name, content in files.items():
            path = Path(name)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content)
        git("add", ".")
        git("commit", "-qm", "Fixture changes")
        return git("rev-parse", "HEAD")

    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.official = root / "official.git"
        self.fork = root / "fork.git"
        self.output = root / "outputs"
        self.enterContext(patch.dict(os.environ, {
            "GITHUB_OUTPUT": str(self.output), "GITHUB_RUN_ID": "123", "GITHUB_RUN_ATTEMPT": "1",
        }))
        self.enterContext(patch.object(upstream, "URL", str(self.official)))
        self.privacy = self.enterContext(patch.object(upstream, "check_privacy"))
        self.enterContext(chdir(root))
        git("init", "--bare", "-q", str(self.official))
        git("init", "--bare", "-q", str(self.fork))
        git("init", "-q", "-b", "main", "work")
        self.enterContext(chdir(root / "work"))
        git("config", "user.name", "Release test")
        git("config", "user.email", "test@example.invalid")
        git("remote", "add", "origin", str(self.fork))
        self.removed_workflow = ".github/workflows/sign-audio-cpp.yml"
        self.commit({"official.txt": "base", ".github/workflows/ci.yml": "base",
                     self.removed_workflow: "base signing",
                     SOURCE_MAP: "base", TASK_ANALYTICS: "base analytics"})
        git("switch", "-qc", "meshdesk")
        git("rm", "-q", "--", SOURCE_MAP, TASK_ANALYTICS, self.removed_workflow)
        self.before = self.commit({"feature.txt": "fork", ".github/workflows/ci.yml": "fork",
                                   ".github/raymond/version.txt": "fork"})
        git("push", "-q", "origin", "meshdesk")
        git("switch", "-q", "main")
        self.target = self.commit({"official.txt": "released", ".github/workflows/ci.yml": "upstream",
                                   self.removed_workflow: "new signing",
                                   SOURCE_MAP: "released parser", TASK_ANALYTICS: "released analytics"})
        git("tag", "-a", TAG, "-m", "Official release")
        self.later = self.commit({"official.txt": "after the release", SOURCE_MAP: "newer parser",
                                  TASK_ANALYTICS: "later analytics"})
        git("push", "-q", str(self.official), "main", "refs/tags/" + TAG)
        git("switch", "-q", "meshdesk")

    def build(self):
        source = prepare.build_source({"tag_name": TAG, "target_commitish": self.target}, BRANCH_TAG)
        fields = dict(line.split("=", 1) for line in self.output.read_text().splitlines())
        self.assertEqual(fields["upstream"], self.target)
        branch = fields["branch_commit"]
        self.assertEqual(branch, git("ls-remote", "origin", upstream.BRANCH).split()[0])
        upstream.verify_publication(TAG, source, self.target, branch)
        self.assertEqual(git("show", source + ":official.txt"), "released")
        self.assertEqual(git("show", source + ":feature.txt"), "fork")
        self.assertEqual(git("show", source + ":.github/workflows/ci.yml"), "fork")
        for revision in (branch, source):
            self.assertEqual(git("ls-tree", "-r", "--name-only", revision, "--",
                                 SOURCE_MAP, TASK_ANALYTICS, self.removed_workflow), "")
        return source, branch

    def test_release_between_syncs_merges_exact_tag_once(self):
        git("clone", "-q", "--depth=1", "--branch", "meshdesk", self.fork.as_uri(), "shallow")
        self.enterContext(chdir(Path.cwd() / "shallow"))
        git("config", "user.name", "Release test")
        git("config", "user.email", "test@example.invalid")
        self.assertEqual(git("rev-parse", "--is-shallow-repository"), "true")
        _, merged = self.build()
        self.assertEqual(git("show", "-s", "--format=%P", merged), self.before + " " + self.target)
        self.assertFalse(upstream.is_ancestor(self.later, merged))
        self.assertEqual(upstream.ensure_merged(self.target), merged)
        self.assertFalse(prepare.changed_since(self.before))
        self.assertEqual(self.privacy.call_count, 2)

    def test_synced_branch_ahead_of_tag_keeps_later_code_out_of_installer(self):
        merged = upstream.ensure_merged(self.later)
        _, branch = self.build()
        self.assertEqual(branch, merged)
        self.assertEqual(git("show", branch + ":official.txt"), "after the release")

    def test_later_sync_resolution_stays_with_the_newer_official_code(self):
        tagged = upstream.ensure_merged(self.target)
        # Model a manual resolution that uses an API added after the release.
        Path("official.txt").write_text("fork adapted to later API")
        git("add", "official.txt")
        merged = git("commit-tree", git("write-tree"), "-p", tagged, "-p", self.later,
                     "-m", f"chore(sync): merge {upstream.OFFICIAL}@{self.later}")
        git("switch", "--detach", merged)
        self.commit({".github/raymond/version.txt": "current automation",
                     "README.md": "Nightly release", "AGENTS.md": "Nightly policy"})
        tip = self.commit({"apps/web/composer.ts": "new fork feature"})
        git("push", "-q", "origin", "HEAD:" + upstream.BRANCH)
        source, branch = self.build()
        self.assertEqual(branch, tip)
        self.assertEqual(git("show", source + ":.github/raymond/version.txt"), "current automation")
        self.assertEqual(git("show", source + ":README.md"), "Nightly release")
        self.assertEqual(git("show", source + ":AGENTS.md"), "Nightly policy")
        self.assertEqual(git("show", source + ":apps/web/composer.ts"), "new fork feature")
        self.assertEqual(git("show", branch + ":official.txt"), "fork adapted to later API")

    def test_fork_edits_after_a_newer_sync_reach_the_release(self):
        upstream.ensure_merged(self.target)
        upstream.ensure_merged(self.later)
        tip = self.commit({"new-feature.txt": "latest fork code"})
        git("push", "-q", "origin", "meshdesk")
        source, branch = self.build()
        self.assertEqual(branch, tip)
        self.assertEqual(git("show", source + ":new-feature.txt"), "latest fork code")

    def test_conflict_preserves_remote_branch(self):
        conflicting = self.commit({"official.txt": "customization"})
        git("push", "-q", "origin", "meshdesk")
        with self.assertRaisesRegex(RuntimeError, "official.txt"):
            upstream.ensure_merged(self.target)
        self.assertEqual(git("diff", "--name-only", "--diff-filter=U"), "official.txt")
        self.assertEqual(git("ls-remote", "origin", upstream.BRANCH).split()[0], conflicting)

    def test_unrelated_deletion_requires_review(self):
        git("rm", "-q", "--", "official.txt")
        deleted = self.commit({})
        git("push", "-q", "origin", "meshdesk")
        with self.assertRaisesRegex(RuntimeError, "official.txt"):
            upstream.ensure_merged(self.target)
        self.assertEqual(git("ls-remote", "origin", upstream.BRANCH).split()[0], deleted)

    def test_two_edits_to_a_telemetry_file_require_review(self):
        edited = self.commit({SOURCE_MAP: "custom parser"})
        git("push", "-q", "origin", "meshdesk")
        with self.assertRaisesRegex(RuntimeError, "sourceMap.ts"):
            upstream.ensure_merged(self.target)
        self.assertEqual(git("ls-remote", "origin", upstream.BRANCH).split()[0], edited)

    def test_release_parent_alone_cannot_substitute_for_branch_merge(self):
        source = git("commit-tree", "HEAD^{tree}", "-p", self.target, "-p", self.before, "-m", "stale")
        with self.assertRaisesRegex(RuntimeError, "merged branch"):
            upstream.verify_publication(TAG, source, self.target, self.before)

    def test_moved_tag_blocks_publication(self):
        source, branch = self.build()
        git("--git-dir=" + str(self.official), "update-ref", "refs/tags/" + TAG, self.later)
        with self.assertRaisesRegex(RuntimeError, "changed during the build"):
            upstream.verify_publication(TAG, source, self.target, branch)

    def test_release_with_wrong_target_stops_before_merge(self):
        with self.assertRaisesRegex(RuntimeError, "different commits"):
            prepare.build_source({"tag_name": TAG, "target_commitish": self.later}, BRANCH_TAG)
        self.assertEqual(git("ls-remote", "origin", upstream.BRANCH).split()[0], self.before)

    def test_remote_rewrite_blocks_publication(self):
        source, branch = self.build()
        git("--git-dir=" + str(self.fork), "update-ref", upstream.BRANCH, self.before)
        with self.assertRaisesRegex(RuntimeError, "Remote meshdesk"):
            upstream.verify_publication(TAG, source, self.target, branch)


if __name__ == "__main__":
    unittest.main()
