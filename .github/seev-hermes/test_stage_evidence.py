"""Offline verified-publication contract. No GitHub or provider connection."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("stage_evidence", HERE / "stage_evidence.py")
stage = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(stage)
RUN, ATTEMPT = 808, 2


def make_inputs(directory):
    expected = dict(source="a" * 40, tree=stage.TREE, operator="b" * 40, active=stage.ACTIVE,
                    candidate="c" * 40, workflow_sha="d" * 40, workflow_blob="e" * 40,
                    runtime_run=404, runtime_attempt=1, candidate_run=505, candidate_attempt=3)
    dispatch = dict(repository=stage.REPOSITORY, event="workflow_dispatch", ref="refs/heads/main",
                    workflow_sha=expected["workflow_sha"], verify_only=True, candidate_mode="parallel-v1",
                    enable_crypto=False, enable_first_host=False, inspect_failed_release=False,
                    recover_prepared="", run=RUN, attempt=ATTEMPT)
    files = {name: directory / name for name in stage.FILES}
    for name in stage.OPERATOR_BLOBS:
        files[name].write_bytes((HERE.parents[1] / "ops/vps" / name).read_bytes())
    files[stage.ARCHIVE].write_bytes(b"isolated rehearsal archive")
    files["npm-audit.json"].write_bytes(b"{}")
    proof = dict(version=1, source=expected["source"], expectedActive=stage.ACTIVE,
                 sourceTree=stage.TREE, candidateTree=stage.TREE, candidateSha=expected["candidate"],
                 runtimeRun="404", runtimeAttempt=1, candidateRun="505", candidateAttempt=3,
                 repository=stage.REPOSITORY, ancestryVerified=True, migrations=[],
                 archiveSha256=hashlib.sha256(files[stage.ARCHIVE].read_bytes()).hexdigest(),
                 dependencyAudit=dict(status="clean", reportSha256=hashlib.sha256(b"{}").hexdigest()),
                 candidateVerification=dict(schema="tickets-parallel-candidate/v2", head_branch=stage.BRANCH,
                                            event="workflow_dispatch", audit_trusted_base=expected["operator"],
                                            workflow_blob="9437b186644e1b44820fd7ae02bd4a129b97269a"))
    files["provenance.json"].write_text(json.dumps(proof))
    return expected, dispatch, files


class FixtureClient:
    """Independent stand-in for authenticated API responses and immutable artifact bytes."""
    def __init__(self, p, receipt):
        self.results = {}
        for branch, head in (("main", p["workflow_sha"]), (stage.BRANCH, p["candidate"])):
            self.results["git/ref/heads/" + branch] = {"object": {"sha": head}}
        for key, tree in (("operator", stage.CONTROL_TREE), ("source", stage.TREE), ("candidate", stage.TREE)):
            self.results["git/commits/" + p[key]] = {"tree": {"sha": tree}}
        self.results["contents/" + stage.RELEASE + "?ref=" + p["workflow_sha"]] = {"type": "file", "sha": p["workflow_blob"]}
        for run, attempt, path, branch, event, head in (
            (RUN, ATTEMPT, stage.RELEASE, "main", "workflow_dispatch", p["workflow_sha"]),
            (404, 1, stage.RUNTIME, "main", "push", p["source"]),
            (505, 3, stage.BROWSERS, stage.BRANCH, "workflow_dispatch", p["candidate"]),
        ):
            self.results[f"actions/runs/{run}"] = dict(repository={"full_name": stage.REPOSITORY},
                head_repository={"full_name": stage.REPOSITORY}, id=run, run_attempt=attempt, path=path,
                head_branch=branch, event=event, head_sha=head, status="completed", conclusion="success")
        self.steps = [
            dict(name=name, status="completed", conclusion=conclusion) for name, conclusion in (
                ("Reconfirm exact CI attempts immediately before the host transaction", "success"),
                ("Record verification-only result", "success"), (stage.PUBLISH_STEP, "success"),
                ("Encrypt verified private Seev inputs", "success"),
                ("Publish encrypted Seev staging inputs", "success"),
                ("Connect existing dedicated Tickets identity", "skipped"),
                ("Inspect loaded credential binding metadata without reading secret values", "skipped"),
                ("Apply reversible Tickets-only code transaction", "skipped"))]
        self.results[f"actions/runs/{RUN}/attempts/{ATTEMPT}/jobs?per_page=100"] = dict(
            total_count=1, jobs=[dict(run_id=RUN, name="release", head_sha=p["workflow_sha"], status="completed", conclusion="success", steps=self.steps)])
        self.artifact = dict(id=601, expired=False, expires_at="2099-01-01T00:00:00Z", name=f"seev-stage-receipt-{RUN}-{ATTEMPT}",
                             workflow_run=dict(id=RUN, head_sha=p["workflow_sha"]))
        self.listing = dict(total_count=1, artifacts=[self.artifact])
        self.results[f"actions/runs/{RUN}/artifacts?per_page=100"] = self.listing
        self.publish(receipt)

    def publish(self, receipt, extra=None):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, mode="w") as archive:
            archive.writestr(stage.RECEIPT_FILE, json.dumps(receipt))
            if extra:
                archive.writestr(extra, "unexpected")
        self.raw = buf.getvalue()
        self.artifact.update(size_in_bytes=len(self.raw), digest="sha256:" + hashlib.sha256(self.raw).hexdigest())

    def api(self, endpoint):
        return self.results[endpoint]

    def command(self, args):
        assert args == ["api", "--hostname", "github.com", "--method", "GET",
                        "repos/bechirobob/tickets/actions/artifacts/601/zip"]
        return self.raw


class ReceiptTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.p, self.dispatch, self.files = make_inputs(Path(temp.name))
        self.receipt = stage.export_receipt(self.files, self.p, self.dispatch)

    def test_export_and_admit_exact_five(self):
        client = FixtureClient(self.p, self.receipt)
        result = stage.admit_receipt(client, self.p, RUN, ATTEMPT)
        self.assertEqual(result, {k: hashlib.sha256(f.read_bytes()).hexdigest() for k, f in self.files.items()})

    def test_runner_direct_receipt_requires_success_and_distinct_artifact(self):
        receipt = stage.export_receipt(self.files, self.p, self.dispatch)
        client = FixtureClient(self.p, receipt)
        for step in client.steps:
            if step["name"] in ("Encrypt verified private Seev inputs",
                                "Publish encrypted Seev staging inputs", stage.PUBLISH_STEP):
                step["conclusion"] = "skipped"
        for name in ("Connect for exact Seev staging only", "Stage exact Seev files without activation",
                     "Publish exact runner-stage receipt"):
            client.steps.append(dict(name=name, status="completed", conclusion="success"))
        client.artifact["name"] = f"seev-runner-stage-receipt-{RUN}-{ATTEMPT}"
        with self.assertRaises(ValueError):
            stage.admit_receipt(client, self.p, RUN, ATTEMPT)
        self.assertEqual(stage.admit_receipt(client, self.p, RUN, ATTEMPT, runner_direct=True),
                         receipt["files"])
        client.steps[-2]["conclusion"] = "failure"
        with self.assertRaisesRegex(ValueError, "without activation"):
            stage.admit_receipt(client, self.p, RUN, ATTEMPT, runner_direct=True)
        client.steps[-2]["conclusion"] = "success"
        client.results[f"actions/runs/{RUN}"]["conclusion"] = "cancelled"
        with self.assertRaisesRegex(ValueError, "Stale or untrusted"):
            stage.admit_receipt(client, self.p, RUN, ATTEMPT, runner_direct=True)

    def test_non_verification_dispatch_and_mismatched_package(self):
        for field, value in (("verify_only", False), ("verify_only", 1), ("event", "push"),
                             ("enable_crypto", True), ("recover_prepared", "99-1"),
                             ("candidate_mode", "legacy"), ("enable_first_host", True)):
            with self.subTest(field=field, value=value), self.assertRaises(stage.EvidenceError):
                stage.export_receipt(self.files, self.p, self.dispatch | {field: value})
        for name in stage.FILES:
            with self.subTest(file=name):
                with self.assertRaises(stage.EvidenceError):
                    stage.export_receipt({k: v for k, v in self.files.items() if k != name}, self.p, self.dispatch)
                saved = self.files[name].read_bytes()
                self.files[name].write_bytes(b'{"changed":true}')
                with self.assertRaises((ValueError, KeyError)):
                    stage.export_receipt(self.files, self.p, self.dispatch)
                self.files[name].write_bytes(saved)

    def test_reject_current_run_attempt_repo_branch_tree_and_workflow_drift(self):
        for endpoint, patch in (
            (f"actions/runs/{RUN}", {"run_attempt": 3}), ("actions/runs/505", {"run_attempt": 4}),
            ("actions/runs/404", {"run_attempt": 2}), ("actions/runs/505", {"head_repository": {"full_name": "another/tickets"}}),
            (f"actions/runs/{RUN}", {"event": "push"}), (f"actions/runs/{RUN}", {"path": "other.yml"}),
            (f"actions/runs/{RUN}", {"conclusion": "failure"}),
            ("git/ref/heads/main", {"object": {"sha": "f" * 40}}),
            ("git/ref/heads/" + stage.BRANCH, {"object": {"sha": "f" * 40}}),
            ("git/commits/" + self.p["source"], {"tree": {"sha": "f" * 40}}),
            ("git/commits/" + self.p["operator"], {"tree": {"sha": "f" * 40}}),
            ("contents/" + stage.RELEASE + "?ref=" + self.p["workflow_sha"], {"sha": "f" * 40}),
        ):
            with self.subTest(endpoint=endpoint, patch=patch), self.assertRaises(stage.EvidenceError):
                client = FixtureClient(self.p, self.receipt)
                client.results[endpoint].update(patch)
                stage.admit_receipt(client, self.p, RUN, ATTEMPT)

    def test_rerun_while_downloading_receipt_and_lapsed_expiry(self):
        client = FixtureClient(self.p, self.receipt)
        read = client.command
        def rerun(args):
            raw = read(args)
            client.results["actions/runs/404"]["run_attempt"] += 1
            return raw
        client.command = rerun
        with self.assertRaisesRegex(stage.EvidenceError, "Stale"):
            stage.admit_receipt(client, self.p, RUN, ATTEMPT)
        client = FixtureClient(self.p, self.receipt)
        client.artifact["expires_at"] = "2000-01-01T00:00:00Z"
        with self.assertRaisesRegex(stage.EvidenceError, "Unusable"):
            stage.admit_receipt(client, self.p, RUN, ATTEMPT)

    def test_reject_any_host_action_or_missing_evidence_step(self):
        for i in range(len(FixtureClient(self.p, self.receipt).steps)):
            with self.subTest(step=i), self.assertRaises(stage.EvidenceError):
                client = FixtureClient(self.p, self.receipt)
                client.steps[i]["conclusion"] = "success" if client.steps[i]["conclusion"] == "skipped" else "skipped"
                stage.admit_receipt(client, self.p, RUN, ATTEMPT)

    def test_reject_changed_expired_missing_or_ambiguous_artifact(self):
        for case in ("changed", "expired", "missing", "duplicate", "extra", "wrong-run", "cross-attempt", "truncated-list"):
            with self.subTest(case=case), self.assertRaises(stage.EvidenceError):
                client = FixtureClient(self.p, self.receipt)
                if case == "changed":
                    client.raw = b"?" + client.raw[1:]
                elif case == "expired":
                    client.artifact["expired"] = True
                elif case == "missing":
                    client.listing.update(total_count=0, artifacts=[])
                elif case == "duplicate":
                    client.listing.update(total_count=2, artifacts=[client.artifact, client.artifact])
                elif case == "extra":
                    client.publish(self.receipt, "another")
                elif case == "wrong-run":
                    client.artifact["workflow_run"]["id"] = 999
                elif case == "cross-attempt":
                    client.artifact["name"] = f"seev-stage-receipt-{RUN}-1"
                elif case == "truncated-list":
                    client.listing["total_count"] = 2
                stage.admit_receipt(client, self.p, RUN, ATTEMPT)

    def test_receipt_identity_and_file_substitutions_fail(self):
        for key, value in (("verify_only", 1), ("attempt", True), ("run", 999), ("schema", "v???"),
                           ("pins", self.p | {"operator": "f" * 40}),
                           ("pins", self.p | {"runtime_attempt": True}),
                           ("files", {"code-release.py": "0" * 64}),
                           ("files", self.receipt["files"] | {"another": "0" * 64})):
            with self.subTest(key=key, value=value), self.assertRaises(stage.EvidenceError):
                client = FixtureClient(self.p, self.receipt | {key: value})
                stage.admit_receipt(client, self.p, RUN, ATTEMPT)


if __name__ == "__main__":
    unittest.main()
