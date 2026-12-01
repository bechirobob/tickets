import unittest
from release_impact import COMMON, plan


class TicketImpactTests(unittest.TestCase):
    def test_single_event_fields(self):
        for field, lane in (("flyer", "artwork"), ("booking_fee", "price_fee"),
                            ("allocation", "inventory"), ("starts_at", "announcement_schedule")):
            with self.subTest(field=field):
                self.assertEqual(plan(fields=[field], event_count=1, verified=True).lane, lane)

    def test_same_category_changes_stay_focused(self):
        result = plan(fields=["flyer", "cover_image"], event_count=1, verified=True)
        self.assertEqual(result.lane, "artwork")
        self.assertEqual(result.checks[:len(COMMON)], COMMON)
        self.assertEqual(result.checks.count("build-once"), 1)

    def test_reviewed_operation_specific_code(self):
        for path, lane in (("lib/payments/test-provider.ts", "payment"),
                           ("app/staff/events/role-menu.tsx", "staff_access")):
            self.assertEqual(plan(files=[path], verified=True, reviewed_files={path: lane}).lane, lane)
            self.assertEqual(plan(files=[path], verified=True).lane, "full")

    def test_control_paths_fail_closed(self):
        for path in ("package-lock.json", ".github/workflows/release.yml", "ops/release.py",
                     "scripts/generate.mjs", "app/../lib/payment.ts", "migrations/a.sql", "/app/a.ts"):
            self.assertEqual(plan(files=[path], verified=True, reviewed_files={path: "artwork"}).lane, "full")

    def test_ambiguous_evidence_falls_back(self):
        for kwargs in (
            dict(files=["app/events/shell.tsx"], verified=True),
            dict(fields=["flyer", "allocation"], event_count=1, verified=True),
            dict(fields=["flyer"], event_count=2, verified=True),
            dict(fields=["flyer"], event_count=1),
            dict(fields=["approval_required"], event_count=1, verified=True),
            dict(fields=["flyer", "flyer"], event_count=1, verified=True),
            dict(fields=[{}], event_count=1, verified=True),
            dict(files=["app/x.ts"], fields=["flyer"], event_count=1, verified=True),
            dict(verified=True),
        ):
            with self.subTest(kwargs=kwargs):
                self.assertEqual(plan(**kwargs).lane, "full")

    def test_focused_commercial_checks_have_real_behavior(self):
        pricing = plan(fields=["ticket_price"], event_count=1, verified=True)
        self.assertIn("provider-test-amount", pricing.checks)
        allocation = plan(fields=["allocation"], event_count=1, verified=True)
        self.assertIn("concurrent-no-oversell", allocation.checks)



class AuditRoutingTests(unittest.TestCase):
    def test_browser_audit_uses_its_own_deployment_target(self):
        from pathlib import Path

        root = Path(__file__).resolve().parents[2]
        workflows = root / ".github" / "workflows"
        audit = (workflows / "browser-audit.yml").read_text()
        triggers = audit.split("\non:\n", 1)[1].split("\npermissions:", 1)[0]
        self.assertIn("  workflow_dispatch:", triggers)
        self.assertIn("  workflow_call:", triggers)
        self.assertNotIn("workflow_run:", triggers)
        release = (workflows / "tickets-code-release.yml").read_text()
        caller = release.split("  production_browser_audit:\n", 1)[1].split("  release:\n", 1)[0]
        for required in ("needs.release.result == 'success'", "!inputs.verify_only",
                         "!inputs.inspect_failed_release", "uses: ./.github/workflows/browser-audit.yml",
                         "inputs.source_sha", "activation_required: true", "flyer_only:"):
            self.assertIn(required, caller)
        standby = (workflows / "deploy.yml").read_text()
        self.assertIn("node scripts/verify-production-release.mjs", standby)
        excluded = standby.split("    paths-ignore:\n", 1)[1].split("\n  workflow_dispatch:", 1)[0]
        for path in [".github/workflows/browser-audit.yml",".github/workflows/tickets-release-impact.yml","AGENTS.md","docs/reliability/tickets-release-impact.md","ops/vps/release_impact.py","ops/vps/report_release_impact.py","ops/vps/test_release_impact.py"]:
            self.assertIn(f"      - '{path}'\n", excluded)


if __name__ == "__main__":
    unittest.main()
