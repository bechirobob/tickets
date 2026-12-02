"""Workflow-only adapter; it does not possess an activation command."""
import json
import os
from pathlib import Path
import sys

if __name__ == "__main__":
    root = Path(os.environ["RUNNER_TEMP"])
    target = Path(sys.argv[1])
    for path in (root / "tickets-operator/ops/vps", target):
        sys.path.insert(0, str(path))

    from runtime_release import GitHub
    from stage_evidence import ARCHIVE, RECEIPT_FILE
    from stage_only import hermes_exchange, stage_from_runner

    def flag(name):
        return {"true": True, "false": False}[os.environ[name]]

    if not flag("SEEV_RUNNER_STAGE"):
        raise ValueError("Explicit runner staging opt-in required")
    receipt = json.loads((target / RECEIPT_FILE).read_text())
    metadata = root / "tickets-code-release"
    operator = root / "tickets-operator/ops/vps"
    files = {ARCHIVE: metadata / "artifact" / ARCHIVE,
             "provenance.json": metadata / "provenance.json",
             "npm-audit.json": root / "tickets-final-audit/npm-audit.json",
             "code-release.py": operator / "code-release.py",
             "inspect-mail-service-readonly.py": operator / "inspect-mail-service-readonly.py"}
    dispatch = {"repository": os.environ["GITHUB_REPOSITORY"], "workflow_sha": os.environ["GITHUB_SHA"],
                "event": os.environ["GITHUB_EVENT_NAME"], "ref": os.environ["GITHUB_REF"],
                "verify_only": flag("VERIFY_ONLY"), "candidate_mode": os.environ["CANDIDATE_MODE"],
                "enable_crypto": flag("ENABLE_CRYPTO"), "enable_first_host": flag("ENABLE_FIRST_HOST"),
                "inspect_failed_release": flag("INSPECT_MODE"), "recover_prepared": os.environ["RECOVER_PREPARED"],
                "run": int(os.environ["GITHUB_RUN_ID"]), "attempt": int(os.environ["GITHUB_RUN_ATTEMPT"])}
    stage_from_runner(files, receipt["pins"], dispatch, GitHub(), hermes_exchange, prepared_receipt=receipt)
