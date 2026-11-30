import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("release_impact", Path(__file__).resolve().parents[1] / "scripts" / "release-impact.py")
impact = importlib.util.module_from_spec(spec)
spec.loader.exec_module(impact)


def modified(path):
    return ("M", path, "100644", "100644")


class ReleaseImpactTests(unittest.TestCase):
    def test_artwork_does_not_grant_release_or_skip_safety(self):
        p = impact.plan([("A", "public/announcements/saturday.webp", "000000", "100644")])
        self.assertEqual(p["scope"], "artwork")
        self.assertFalse(p["reuse_allowed"])
        self.assertIn("rollback readiness", p["required"])
        self.assertEqual(len(p["browsers"]), 3)

    def test_accessibility_fix_preserves_discovery_and_path_to_checkout(self):
        p = impact.plan([modified("app/event-explorer.tsx"), modified("app/discovery.css")])
        self.assertEqual(p["scope"], "discovery")
        self.assertIn("empty-state accessibility", p["required"])
        self.assertIn("event-to-checkout navigation without a payment", p["required"])

    def test_sensitive_unknown_modes_and_mixed_scopes_fail_closed(self):
        for path in (".github/workflows/verify.yml", "app/api/payments/init/route.ts", "app/checkout/page.tsx",
                     "lib/booking-fees.ts", "app/globals.css", "package-lock.json", "db/schema.ts",
                     "public/announcements/saturday.svg", "ops/vps/code-release.py"):
            with self.subTest(path=path):
                self.assertEqual(impact.plan([modified("app/discovery.css"), modified(path)])["scope"], "full")
        for status, before, after in (("D","100644","000000"),("A","000000","120000"),("M","100644","100755")):
            self.assertEqual(impact.plan([(status,"public/announcements/test.png",before,after)])["scope"], "full")

    def test_exact_git_range_and_cross_branch_rejection(self):
        with tempfile.TemporaryDirectory() as raw:
            root = Path(raw)
            def git(*args):
                return subprocess.check_output(["git", "-C", raw, *args], stderr=subprocess.DEVNULL)
            git("init", "-q")
            git("config","user.name","Fixture")
            git("config","user.email","fixture@example.test")
            git("commit","-q","--allow-empty","-m","base")
            first = git("rev-parse","HEAD").decode().strip()
            asset = root / "public/announcements/fixture.webp"
            asset.parent.mkdir(parents=True)
            asset.write_bytes(b"test")
            git("add",".")
            git("commit","-q","-m","art")
            second = git("rev-parse","HEAD").decode().strip()
            with patch.object(impact,"git",git):
                self.assertEqual(impact.plan(impact.changes_between(first,second))["scope"], "artwork")
                with self.assertRaises(ValueError):
                    impact.changes_between(second,first)
                with self.assertRaises(ValueError):
                    impact.changes_between("HEAD",second)
