"""Exercise a proposed separately reviewed rollback delta using only local fixtures."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
OP = Path("ops/vps/code-release.py")
sys.path.insert(0, str(REPO / OP.parent))
import test_code_release as fixtures
import test_parallel_admission as parallel

OPERATOR_BLOB = "d96e6c70f38c3a8966f765d588b3c5e01f004512"
TREE = "b9a4112ae37c7fbe90f08ceb2fcf095e2f178aaf"
LIVE = "78799f643909452de46b36fb3c0e3c4b8c730382"
KEY_NAME = "SEEV_WEBHOOK_SECRET"
MARKER = "synthetic-replacement-fixture-only"


def replacement_config(raw):
    values = json.loads(raw)
    return raw.replace(json.dumps(values[KEY_NAME]).encode(), json.dumps(MARKER).encode())


class RollbackRehearsal(fixtures.DeploymentFixture):
    @classmethod
    def setUpClass(cls):
        copied = tempfile.TemporaryDirectory()
        cls.addClassCleanup(copied.cleanup)
        root = Path(copied.name)
        raw = (REPO / OP).read_bytes()
        if hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest() != OPERATOR_BLOB:
            raise AssertionError("Review patch requires the exact #481 operator.")
        (root / OP.parent).mkdir(parents=True)
        (root / OP).write_bytes(raw)
        checks = ["git", "apply", str(HERE / "rollback-rehearsal.patch")]
        subprocess.run(checks, cwd=root, check=True)
        spec = importlib.util.spec_from_file_location("isolated_rollback_operator", root / OP)
        cls.operator = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.operator)

    def setUp(self):
        bound = patch.object(fixtures, "release", self.operator)
        bound.start()
        self.addCleanup(bound.stop)
        if self._testMethodName != "test_other_releases_retain_normal_rollback":
            identities = patch.multiple(fixtures, OLD=LIVE, TREE=TREE)
            identities.start()
            self.addCleanup(identities.stop)
        super().setUp()
        if self.deployment.expected == LIVE:
            proof = parallel.proof_fixture()
            proof.update(source_tree=TREE, head_branch=self.operator.SEEV_RELEASE_BRANCH,
                         event="workflow_dispatch", workflow_blob=self.operator.SEEV_RELEASE_BROWSER_WORKFLOW)
            for receipt in proof["receipts"]:
                receipt["source_tree"] = TREE
            self.proof.update(candidateVerification=proof, repository=parallel.REPOSITORY,
                              candidateSha=parallel.CANDIDATE, candidateRun="456", candidateAttempt=2,
                              changedFiles=sorted(self.operator.SEEV_RELEASE_CONTROLS | self.operator.SEEV_RELEASE_DELTA))
            self.refresh_digests()

    def assert_credential_preserved(self):
        current = self.deployment.config.read_bytes()
        self.assertEqual(current, replacement_config(self.config_before))
        self.assertEqual(self.system.effective_checks[-1], current)
        self.assertEqual(self.system.revision, LIVE)
        self.assertEqual(os.readlink(self.deployment.home / "current"), "releases/" + LIVE)
        self.assertEqual(self.deployment.override.read_bytes(), self.override_before)
        self.assertEqual(self.deployment.journal.read_bytes(), self.journal_before)
        self.assertFalse((self.deployment.snapshot / "config.before").exists())
        old = json.loads(self.config_before)[KEY_NAME].encode()
        for file in self.deployment.snapshot.iterdir():
            self.assertNotIn(old, file.read_bytes(), file.name)
            self.assertNotIn(MARKER.encode(), file.read_bytes(), file.name)

    def test_ordinary_dispatch_cannot_start_private_cutover(self):
        with self.assertRaisesRegex(self.operator.ReleaseError, "protected cutover binding"):
            self.deployment.transact()
        self.assertEqual(self.system.restarts, 0)
        self.assertFalse(self.deployment.snapshot.exists())

    def test_unconfirmed_or_wrong_scope_stops_without_restarting(self):
        def incorrect(raw):
            values = json.loads(replacement_config(raw))
            values["SEEV_ENABLED"] = "false"
            return json.dumps(values).encode()
        with self.assertRaisesRegex(self.operator.ReleaseError, "before confirmed"):
            self.deployment.transact(protected_seev_config=incorrect)
        self.assertEqual(self.system.restarts, 0)
        self.assertEqual(self.deployment.config.read_bytes(), self.config_before)
        self.assertFalse((self.deployment.snapshot / "config.before").exists())

    def test_unhealthy_candidate_restores_code_with_replacement(self):
        self.system.fail = "public"
        with self.assertRaisesRegex(self.operator.ReleaseError, "previous release restored"):
            self.deployment.transact(protected_seev_config=replacement_config)
        self.assertEqual(self.system.restarts, 2)
        self.assert_credential_preserved()

    def test_replacement_already_installed_does_not_trigger_another_write(self):
        self.config_before = replacement_config(self.config_before)
        self.operator.atomic_write(self.deployment.config, self.config_before)
        self.system.fail = "effective-config"
        writer = self.operator.atomic_write
        with patch.object(self.operator, "atomic_write", wraps=writer) as writes:
            with self.assertRaisesRegex(self.operator.ReleaseError, "previous release restored"):
                self.deployment.transact(protected_seev_config=replacement_config)
        self.assertFalse(any(c.args[0] == self.deployment.config for c in writes.call_args_list))
        self.assert_credential_preserved()

    def test_interrupted_first_write_recovers_forward(self):
        writer = self.operator.atomic_write
        attempts = []
        def fault(path, data, *args):
            if path == self.deployment.config:
                attempts.append(data)
                if len(attempts) == 1:
                    raise OSError("synthetic partial write")
            return writer(path, data, *args)
        with patch.object(self.operator, "atomic_write", side_effect=fault):
            with self.assertRaisesRegex(self.operator.ReleaseError, "previous release restored"):
                self.deployment.transact(protected_seev_config=replacement_config)
        self.assertEqual(attempts, [replacement_config(self.config_before)] * 2)
        self.assertEqual(self.system.restarts, 1)
        self.assert_credential_preserved()

    def test_external_config_drift_is_preserved_for_review(self):
        writer = self.operator.atomic_write
        def fault(path, data, *args):
            if path == self.deployment.config:
                writer(path, b'{"synthetic":"external update"}')
                raise OSError("synthetic third party write")
            return writer(path, data, *args)
        with patch.object(self.operator, "atomic_write", side_effect=fault):
            with self.assertRaisesRegex(self.operator.ReleaseError, "Rollback verification failed"):
                self.deployment.transact(protected_seev_config=replacement_config)
        self.assertEqual(self.system.restarts, 0)
        self.assertEqual(self.deployment.config.read_bytes(), b'{"synthetic":"external update"}')
        self.assertFalse((self.deployment.snapshot / "config.before").exists())

    def test_other_releases_retain_normal_rollback(self):
        self.system.fail = "public"
        self.deployment = self.new_deployment(enable_crypto=True)
        with self.assertRaisesRegex(self.operator.ReleaseError, "previous release restored"):
            self.deployment.transact()
        self.assert_restored()
        self.assertEqual((self.deployment.snapshot / "config.before").read_bytes(), self.config_before)

    def test_previous_verifier_rejects_retired_signature_with_retained_replacement(self):
        # Execute the actual old TypeScript function with Web Crypto, using only
        # independent fixture strings. No app server, network, transaction or order.
        self.system.fail = "public"
        with self.assertRaisesRegex(self.operator.ReleaseError, "previous release restored"):
            self.deployment.transact(protected_seev_config=replacement_config)
        self.assert_credential_preserved()
        source = subprocess.check_output(["git", "--no-replace-objects", "show",
            LIVE + ":lib/seevplus.ts"], cwd=REPO, text=True)
        start = source.index("export async function validSeevSignature(")
        function = source[start:source.index("\n}", start) + 2]
        verifier = self.root / "previous-verifier.ts"
        verifier.write_text(function + r"""
import { createHmac } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
const [retired, kept] = JSON.parse(readFileSync(0, 'utf8'));
const body = '{"event":"rollback.rehearsal"}';
const ts = '1700000000';
function sign(key: string) {
    return 'v1=' + createHmac('sha256', key).update(ts + '.' + body).digest('hex');
}
const headers = new Headers({'x-seev-timestamp':ts, 'x-seev-signature':sign(retired)});
const check = () => validSeevSignature(body, headers, kept, Number(ts)*1000);
assert.equal(await check(), false);
headers.set('x-seev-signature-current', sign(kept));
assert.equal(await check(), false);
headers.set('x-seev-signature', sign(kept));
assert.equal(await check(), true);
""")
        markers = json.dumps([json.loads(self.config_before)[KEY_NAME],
                              json.loads(self.deployment.config.read_bytes())[KEY_NAME]])
        subprocess.run(["node", str(verifier)], input=markers, cwd=self.root,
                       text=True, capture_output=True, check=True, timeout=30)


if __name__ == "__main__":
    unittest.main()
