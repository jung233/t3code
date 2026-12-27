import json
import unittest
from versioning import RELEASE, advance, feed_files, plan, product_path, release_history

BASE = "v0.1.17-nightly.20261218.6399"
NEXT = "v0.1.17-nightly.20261218.6412"
LATEST = "v0.1.17-nightly.20261218.6418"
ONE = BASE + "-raymond-branch-0.1"
STATE = {"branchVersion": "0.1", "versionCode": 219721819, "version": ONE[1:]}
def release(tag, seq=1):
    return {"tag_name": tag, "draft": False, "id": seq, "published_at": f"2026-12-18T0{seq}:55:00Z"}

class Versioning(unittest.TestCase):
    def test_fork_releases_span_pages(self):
        first = [dict(release(NEXT + f"-raymond-branch-0.{i}"), id=i) for i in range(101, 1, -1)]
        pages = {1: first, 2: [first[-1], release(ONE)]}
        tags = [r["tag_name"] for r in release_history(pages.__getitem__)]
        self.assertEqual(len(tags), 101)
        self.assertIsNone(plan([release(NEXT, 2), release(BASE)], tags, STATE, False))

    def test_latest_publication_across_pages(self):
        backlog = [dict(release(f"v1.0.{i}", 2), id=i) for i in range(101, 1, -1)]
        old = [dict(release(f"v0.0.{i}"), id=i, published_at="2025-01-01T00:00:00Z")
               for i in range(201, 301)]
        pages = {1: backlog, 2: [dict(release(LATEST, 3), id=1), *old[:99]], 3: old}
        history = release_history(pages.__getitem__, upstream=True)
        self.assertEqual(plan(history, [], None, False)[1], LATEST + "-raymond-branch-0.1")

    def test_daily_check_skips_intermediate_releases_permanently(self):
        releases = [release(NEXT, 2), release(LATEST, 3), release(BASE)]
        chosen = LATEST + "-raymond-branch-0.1"
        self.assertEqual(plan(releases, [ONE], STATE, False)[1], chosen)
        self.assertIsNone(plan(releases, [ONE, chosen], STATE, False))
        self.assertIsNone(plan(releases, [LATEST + "-raymond-branch"], None, False))
        self.assertEqual(plan(releases, [ONE, chosen], STATE, True)[1],
                         LATEST + "-raymond-branch-0.2")

    def test_only_published_nightlies_qualify_for_every_release(self):
        stable = release("v0.1.18", 4)
        skipped = [stable, dict(release(NEXT, 5), draft=True),
                   dict(release(NEXT, 6), published_at=None), release("v1.0.0-preview", 7)]
        nightly = release(LATEST, 3)
        releases = [*skipped, nightly]
        self.assertEqual(plan(releases, [ONE], STATE, False)[0], nightly)
        self.assertEqual(plan(releases, [ONE], STATE, True)[1], LATEST + "-raymond-branch-0.2")
        self.assertIsNone(plan(releases, [LATEST + "-raymond-branch-0.1"], STATE, False))
        self.assertIsNone(plan(skipped, [], None, False))
        self.assertIsNone(plan(skipped, [ONE], STATE, True))
        self.assertIsNone(RELEASE.fullmatch("v0.1.18-raymond-branch-0.1"))

    def test_first(self):
        self.assertEqual(plan([release(BASE)], [], None, True)[1], ONE)
        tagged = plan([release(NEXT, 2), release(BASE)], [BASE + "-raymond-branch"], None, True)
        self.assertEqual(tagged[1], NEXT + "-raymond-branch-0.1")
    def test_upstream_only(self):
        result = plan([release(NEXT, 2), release(BASE)], [ONE], STATE, False)
        self.assertEqual(result[1], NEXT + "-raymond-branch-0.1")
        self.assertIsNone(plan([release("v0.1.18", 2)], [ONE], STATE, False))
    def test_fork_only(self):
        state = dict(STATE, versionCode=500000000)
        _, tag, code = plan([release(BASE)], [ONE], state, True)
        self.assertEqual(tag, BASE + "-raymond-branch-0.2")
        self.assertEqual(code, state["versionCode"] + 1)
        self.assertEqual(advance("0.9"), "0.10")
        self.assertIsNone(plan([release(BASE)], [ONE], STATE, False))
        self.assertIsNone(plan([release(BASE)], [ONE, tag], STATE, True))
    def test_combined(self):
        self.assertEqual(plan([release(BASE), release(NEXT, 2)], [ONE], STATE, True)[1],
                         NEXT + "-raymond-branch-0.2")
        self.assertFalse(product_path("README.md"))
        self.assertFalse(product_path("packages/mesh/cmd/mesh-host/android_pairing_test.go"))
        self.assertTrue(product_path("apps/mobile/src/connection/mesh-recovery.ts"))
        self.assertIsNone(RELEASE.fullmatch(ONE + "-test"))
    def test_index(self):
        desktop = {"version": ONE[1:], "sha512": "same", "path": "same.exe"}
        indexes = feed_files("nightly", {"nightly.yml": json.dumps(desktop).encode(),
            "server-nightly.json": b"{}"}, ONE[1:])
        self.assertEqual(json.loads(indexes["desktop/nightly.yml"]), desktop)
        self.assertEqual(json.loads(indexes["nightly.yml"]), dict(desktop, version=BASE[1:] + "-raymond-branch"))

if __name__ == "__main__":
    unittest.main()
