"""Synthetic webhook cutover tests. No production keys, host, or provider."""
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, Mock, patch

import test_code_release as host_test
from test_parallel_admission import proof_fixture

release = host_test.release
LIVE, SOURCE, TREE = release.SEEV_RELEASE_LIVE, release.SEEV_WEBHOOK_SOURCE, release.SEEV_WEBHOOK_TREE
KEY = "A" * 43


def webhook_proof():
    lane = proof_fixture()
    binding = dict(source_sha=SOURCE, source_tree=TREE, workflow_sha=SOURCE, audit_trusted_base=LIVE)
    lane.update(binding, event="workflow_dispatch", head_branch=release.SEEV_WEBHOOK_BRANCH,
                workflow_blob=release.SEEV_RELEASE_BROWSER_WORKFLOW)
    for receipt in lane["receipts"]:
        receipt.update(binding)
    return dict(sourceTree=TREE, candidateTree=TREE, candidateSha=SOURCE, candidateVerification=lane,
                repository="bechirobob/tickets", candidateRun="456", candidateAttempt=2,
                seevWebhookApproval=dict(pullRequest=501, reviewedHead="a" * 40,
                                         reviewer="bechirobob", mergeCommit="b" * 40))


class WebhookScopeTests(unittest.TestCase):
    def test_exact_scope_and_approval_are_required(self):
        proof = webhook_proof()
        changed = sorted(release.SEEV_WEBHOOK_CHANGED)
        release.verify_seev_webhook_host_scope(LIVE, SOURCE, proof, changed)
        for modified, scope in (
            (proof, changed + ["app/page.tsx"]),
            (proof, changed[:-1] + [changed[0]]),
            ({**proof, "sourceTree": "0" * 40}, changed),
            ({**proof, "seevWebhookApproval": None}, changed),
            ({**proof, "seevWebhookApproval": {**proof["seevWebhookApproval"], "reviewer": "other"}}, changed),
            ({**proof, "seevWebhookApproval": {**proof["seevWebhookApproval"], "pullRequest": True}}, changed),
            ({**proof, "candidateVerification": {**proof["candidateVerification"], "audit_trusted_base": "0" * 40}}, changed),
        ):
            with self.assertRaises(release.ReleaseError):
                release.verify_seev_webhook_host_scope(LIVE, SOURCE, modified, scope)
        with self.assertRaises(release.ReleaseError):
            release.verify_seev_webhook_host_scope("0" * 40, SOURCE, proof, changed)
        with self.assertRaises(release.ReleaseError):
            release.verify_seev_webhook_host_scope(LIVE, "0" * 40, proof, changed)
        with self.assertRaises(release.ReleaseError):
            release.validate_parallel_proof(proof["candidateVerification"], repository=proof["repository"],
                                            candidate=SOURCE, tree=TREE, run_id="456", attempt=2)

    def test_stdin_requires_one_bounded_key_without_reflecting_input(self):
        self.assertEqual(release.seev_webhook_secret_from_stdin(io.BytesIO(KEY.encode() + b"\n")), KEY)
        for invalid in (b"", b"dummy private input", KEY.encode() + b"\n\n", KEY.encode() * 10):
            with self.assertRaisesRegex(release.ReleaseError,
                                        "Seev webhook activation requires one private signing key on stdin"):
                release.seev_webhook_secret_from_stdin(io.BytesIO(invalid))

    def test_loopback_requests_use_current_precedence_and_legacy_fallback_without_payment_events(self):
        requests = []

        def respond(request, timeout):
            requests.append(request)
            self.assertEqual(request.full_url, "http://127.0.0.1:3119/api/payments/seevplus/webhook")
            self.assertEqual(json.loads(request.data)["event"], "release.verification")
            response = MagicMock()
            response.geturl.return_value = request.full_url
            response.status = 401 if len(requests) == 1 else 200
            response.read.return_value = b"Invalid signature" if len(requests) == 1 else b"OK"
            return response

        with patch.object(release.urllib.request, "build_opener", return_value=Mock(open=respond)):
            release.System().verify_seev_webhook(KEY)
        invalid_current, current_only, legacy_only = [dict(request.header_items()) for request in requests]
        valid = current_only["X-seev-signature-current"]
        self.assertNotIn("X-seev-signature", current_only)
        self.assertNotIn("X-seev-signature-current", legacy_only)
        self.assertEqual(legacy_only["X-seev-signature"], valid)
        self.assertEqual(invalid_current["X-seev-signature"], valid)
        self.assertNotEqual(invalid_current["X-seev-signature-current"], valid)


class WebhookTransactionTests(host_test.DeploymentFixture):
    def setUp(self):
        with patch.object(tempfile, "tempdir", str(Path(tempfile.gettempdir()).resolve())):
            super().setUp()
        home = self.root / "srv/becore-tickets"
        old = home / "releases" / host_test.OLD
        active = home / "releases" / LIVE
        old.rename(active)
        (active / "release.json").write_text(json.dumps({"revision": LIVE, "dirty": False}))
        (home / "current").unlink()
        (home / "current").symlink_to("releases/" + LIVE)
        self.journal_before = self.journal_before.replace(host_test.OLD.encode(), LIVE.encode())
        release.atomic_write(self.deployment.journal, self.journal_before)
        self.override_before = self.override_before.replace(host_test.OLD.encode(), LIVE.encode())
        release.atomic_write(self.deployment.override, self.override_before, 0o640)
        self.system.revision = LIVE
        self.system.working_directory = str(active)
        self.system.verify_seev_webhook = Mock()
        normal_request = self.system.request

        def request(path, public=False):
            if self.system.revision == SOURCE and path in ("/checkout-preview", "/api/payments/preview"):
                return 404, b""
            return normal_request(path, public)

        self.system.request = request
        self.make_archive(manifest={"revision": SOURCE, "dirty": False})
        self.audit_evidence_patch.stop()
        self.audit = self.root / "audit.json"
        release.atomic_write(self.audit, b"{}")
        self.proof.update(webhook_proof(), source=SOURCE, expectedActive=LIVE,
                          changedFiles=sorted(release.SEEV_WEBHOOK_CHANGED), migrations=[],
                          archiveSha256=release.digest_file(self.archive), dependencyAudit={
                              "status": "clean", "npmExitCode": 0, "size": 2,
                              "reportSha256": release.digest_file(self.audit)})
        self.deployment = self.webhook_deployment()

    def webhook_deployment(self, **updates):
        release.write_json(self.provenance, self.proof)
        options = dict(seev_webhook=True, source=SOURCE, expected=LIVE, seev_webhook_secret=KEY,
                       audit_report=self.audit)
        return self.new_deployment(**{**options, **updates})

    def test_success_changes_only_webhook_key_and_keeps_neither_key_in_release_evidence(self):
        result = self.deployment.transact()
        self.assertTrue(result["seevWebhookVerified"])
        self.system.verify_seev_webhook.assert_called_once_with(KEY)
        self.assertEqual(self.deployment.config.read_bytes(), self.config_before.replace(b"also-private", KEY.encode()))
        self.assertEqual(os.readlink(self.deployment.home / "current"), str(self.deployment.release))
        self.assertEqual(self.deployment.migrations, [])
        for evidence in self.deployment.snapshot.iterdir():
            self.assertNotIn(KEY.encode(), evidence.read_bytes())
            self.assertNotIn(b"also-private", evidence.read_bytes())
            self.assertNotIn(b"secret-not-logged", evidence.read_bytes())
        self.assertFalse((self.deployment.snapshot / "config.before").exists())

    def test_bad_archive_before_activation_changes_no_key(self):
        self.make_archive(manifest={"revision": host_test.NEW, "dirty": False})
        self.proof["archiveSha256"] = release.digest_file(self.archive)
        self.deployment = self.webhook_deployment()
        with self.assertRaisesRegex(release.ReleaseError, "Manifest"):
            self.deployment.transact()
        self.assertEqual(self.deployment.config.read_bytes(), self.config_before)
        self.assertEqual(self.system.restarts, 0)
        self.system.verify_seev_webhook.assert_not_called()

    def test_post_activation_failure_rolls_back_runtime_with_approved_key_in_place(self):
        self.system.verify_seev_webhook.side_effect = release.ReleaseError("probe failed")
        with self.assertRaisesRegex(release.ReleaseError, "approved signing key retained"):
            self.deployment.transact()
        self.assertEqual(self.system.revision, LIVE)
        self.assertEqual(self.deployment.override.read_bytes(), self.override_before)
        self.assertEqual(self.deployment.journal.read_bytes(), self.journal_before)
        self.assertEqual(os.readlink(self.deployment.home / "current"), "releases/" + LIVE)
        self.assertEqual(self.deployment.config.read_bytes(), self.config_before.replace(b"also-private", KEY.encode()))
        self.assertEqual(self.system.effective_checks[-1], self.deployment.config.read_bytes())
        self.assertFalse((self.deployment.snapshot / "config.before").exists())

    def test_verify_with_no_key_does_not_restart_or_write_evidence(self):
        uid = os.geteuid()
        self.deployment = self.webhook_deployment(seev_webhook_secret=None)
        original_file = self.deployment.file

        def read_as_owner(path, private=False, owner=None):
            return original_file(path, private, uid)

        with patch.object(release.os, "geteuid", return_value=0), patch.object(self.deployment, "file", read_as_owner):
            result = self.deployment.verify_seev_webhook()
        self.assertEqual(result["verified"], SOURCE)
        self.assertTrue(self.deployment.lock.is_file())
        self.assertFalse(self.deployment.release.exists())
        self.assertFalse(self.deployment.snapshot.exists())
        self.assertEqual(self.deployment.config.read_bytes(), self.config_before)
        self.assertEqual(self.system.restarts, 0)
        self.system.verify_seev_webhook.assert_not_called()


if __name__ == "__main__":
    unittest.main()
