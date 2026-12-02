"""Review-only workflow invariant checks, no credentials or network."""
from pathlib import Path
import subprocess
import unittest

import yaml

HERE = Path(__file__).resolve().parent


class RunnerWorkflowTests(unittest.TestCase):
    def test_runner_mode_is_explicit_and_always_verify_only(self):
        workflow = yaml.safe_load((HERE.parent / "workflows/tickets-code-release.yml").read_text())
        self.assertFalse(workflow[True]["workflow_dispatch"]["inputs"]["seev_runner_stage"]["default"])
        jobs = workflow["jobs"]
        self.assertEqual(jobs["release"]["env"]["SEEV_PRIVATE_CUSTODY_ENABLED"], "false")
        steps = {x["name"]: x for x in jobs["release"]["steps"] if "name" in x}
        gate = "${{ inputs.verify_only && inputs.seev_runner_stage && steps.stage_boundary.outputs.seev_stage_only == 'true' }}"
        for name in ("Connect for exact Seev staging only", "Stage exact Seev files without activation",
                     "Publish exact runner-stage receipt"):
            self.assertEqual(steps[name]["if"], gate)
        for name in ("Apply reversible Tickets-only code transaction", "Connect existing dedicated Tickets identity",
                     "Inspect loaded credential binding metadata without reading secret values"):
            self.assertEqual(steps[name]["if"], "${{ !inputs.verify_only }}")
        for name in ("production_browser_audit", "inspect_failure", "retired_preview"):
            self.assertIn("!inputs.seev_runner_stage", jobs[name]["if"])
        self.assertIn('if [[ "$SEEV_RUNNER_STAGE" == true ]]; then test "$VERIFY_ONLY" = true; fi',
                      steps["Require main and exact bounded release inputs"]["run"])
        self.assertIn('elif [[ "${SEEV_RUNNER_STAGE:-false}" == true ]]',
                      steps["Reject unmerged source before executing checkout code"]["run"])

    def test_only_public_receipt_is_uploaded_and_helpers_are_pinned(self):
        steps = {x["name"]: x for x in yaml.safe_load(
            (HERE.parent / "workflows/tickets-code-release.yml").read_text()
        )["jobs"]["release"]["steps"] if "name" in x}
        transfer = steps["Stage exact Seev files without activation"]["run"]
        for file in ("stage_receiver.py", "stage_runner_entry.py", "stage_only.py"):
            sha = subprocess.check_output(["git", "hash-object", str(HERE / file)], text=True).strip()
            self.assertIn(f"reviewed_file {file} {sha}", transfer)
        self.assertNotIn(" apply ", transfer)
        self.assertIn("!inputs.seev_runner_stage", steps["Publish encrypted Seev staging inputs"]["if"])
        artifact = steps["Publish exact runner-stage receipt"]["with"]
        self.assertTrue(artifact["name"].startswith("seev-runner-stage-receipt-"))
        self.assertTrue(artifact["path"].endswith("/stage-receipt.json"))
        self.assertNotIn("npm-audit", artifact["path"])


if __name__ == "__main__":
    unittest.main()
