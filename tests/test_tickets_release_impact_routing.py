import unittest
from pathlib import Path


class AuditRoutingTests(unittest.TestCase):
    def test_browser_audit_uses_its_own_deployment_target(self):
        root = Path(__file__).resolve().parents[1]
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
        for path in [".github/workflows/browser-audit.yml",".github/workflows/tickets-release-impact.yml","AGENTS.md","docs/reliability/tickets-release-impact.md","scripts/release-impact/release_impact.py","scripts/release-impact/report_release_impact.py","scripts/release-impact/test_release_impact.py", "tests/test_tickets_release_impact_routing.py"]:
            self.assertIn(f"      - '{path}'\n", excluded)
