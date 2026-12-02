"""Run only the proposed receipt and route steps with local Git and synthetic files."""
import importlib.util
import json
import hashlib
import ssl
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

import yaml

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
spec = importlib.util.spec_from_file_location("receipt_fixtures", HERE / "test_stage_evidence.py")
fixtures = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixtures)
stage = fixtures.stage
CONTROL = "9c52f92f22da13fdca29e84de694a4056a2e2f7b"
APPLICATION = "22f2eed6ed48f88023b86a44e74aa9b37f2683fc"
BASE = "d2178a7a06b38e249d25aaee2120ed9c24652064"


class StagingWorkflowTests(unittest.TestCase):
    def setUp(self):
        cleanup = tempfile.TemporaryDirectory()
        self.addCleanup(cleanup.cleanup)
        self.root = Path(cleanup.name)
        self.checkout = self.root / "checkout"
        self.checkout.mkdir()
        self.env = {
            "PATH": os.environ["PATH"], "HOME": str(self.root),
            "GIT_AUTHOR_NAME": "Rehearsal", "GIT_COMMITTER_NAME": "Rehearsal",
            "GIT_AUTHOR_EMAIL": "rehearsal@example.invalid", "GIT_COMMITTER_EMAIL": "rehearsal@example.invalid",
        }
        self.git("init", "-q")
        shared = subprocess.check_output(["git", "rev-parse", "--path-format=absolute", "--git-path", "objects"],
                                         cwd=ROOT, text=True).strip()
        (self.checkout / ".git/objects/info/alternates").write_text(shared + "\n")
        tree = self.git("merge-tree", "--write-tree", CONTROL, APPLICATION)
        self.assertEqual(tree, stage.TREE)
        source = self.git("commit-tree", tree, "-p", CONTROL, "-p", APPLICATION, "-m", "Rehearsal merge")
        self.git("update-ref", "HEAD", source)
        self.git("read-tree", source)
        for helper in ("stage_evidence.py", "stage_private_inputs.py"):
            self.git("hash-object", "-w", str(HERE / helper))
        workflow_blob = self.git("hash-object", "-w", str(ROOT / stage.RELEASE))
        self.git("update-index", "--add", "--cacheinfo", "100644", workflow_blob, stage.RELEASE)
        workflow_sha = self.git("commit-tree", self.git("write-tree"), "-p", source, "-m", "Rehearsal workflow")
        self.git("update-ref", "refs/remotes/origin/main", workflow_sha)
        self.temp = self.root / "runner-temp"
        self.temp.mkdir()
        self.env.update(GITHUB_REPOSITORY=stage.REPOSITORY, GITHUB_REF="refs/heads/main", GITHUB_EVENT_NAME="workflow_dispatch",
                        GITHUB_SHA=workflow_sha, GITHUB_RUN_ID="808", GITHUB_RUN_ATTEMPT="2",
                        GITHUB_OUTPUT=str(self.root / "output"), RUNNER_TEMP=str(self.temp),
                        SOURCE_SHA=source, EXPECTED_ACTIVE=stage.ACTIVE, BECORE_TRUSTED_BASE=CONTROL,
                        CANDIDATE_MODE="parallel-v1", RUNTIME_RUN="404", CANDIDATE_RUN="505", VERIFY_ONLY="true",
                        INSPECT_MODE="false", RECOVER_PREPARED="", ENABLE_FIRST_HOST="false", ENABLE_CRYPTO="false")
        steps = yaml.safe_load((ROOT / stage.RELEASE).read_text())["jobs"]["release"]["steps"]
        self.steps = {step["name"]: step for step in steps if "name" in step}
        self.boundary = next(step["run"] for step in steps if step.get("id") == "stage_boundary")
        self.emit = self.steps["Prepare exact Seev staging receipt"]["run"]
        self.receipt = self.temp / "seev-stage-receipt" / stage.RECEIPT_FILE
        metadata = self.temp / "tickets-code-release"
        self.inputdir = metadata / "artifact"
        self.inputdir.mkdir(parents=True)
        self.expected, self.dispatch, files = fixtures.make_inputs(self.inputdir)
        self.expected.update(source=source, candidate=source, operator=CONTROL, workflow_sha=workflow_sha,
                             workflow_blob=workflow_blob)
        self.dispatch.update(workflow_sha=workflow_sha)
        # Only these synthetic CI identities and immutable operator sources enter the fixture.
        for kind, run, attempt in (("runtime", 404, 1), ("candidate", 505, 3)):
            (metadata / (kind + ".json")).write_text(json.dumps({"id": run, "run_attempt": attempt, "head_sha": source}))
        (self.temp / "tickets-final-audit").mkdir()
        self.files = {stage.ARCHIVE: files[stage.ARCHIVE],
                      "npm-audit.json": files["npm-audit.json"].rename(self.temp / "tickets-final-audit/npm-audit.json"),
                      "provenance.json": files["provenance.json"].rename(metadata / "provenance.json")}
        proof = json.loads(self.files["provenance.json"].read_text())
        proof.update(source=source, candidateSha=source)
        proof["candidateVerification"]["audit_trusted_base"] = CONTROL
        self.files["provenance.json"].write_text(json.dumps(proof))
        operator = self.temp / "tickets-operator/ops/vps"
        operator.mkdir(parents=True)
        for name in stage.OPERATOR_BLOBS:
            self.files[name] = operator / name
            self.files[name].write_bytes(subprocess.check_output(["git", "show", CONTROL + ":ops/vps/" + name], cwd=self.checkout))

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.checkout, env=self.env, text=True).strip()

    def shell(self, code, **env):
        return subprocess.run(["bash", "-c", code], cwd=self.checkout, env=self.env | env,
                              stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=20)

    def test_exact_canonical_steps_publish_only_receipt_after_final_verification(self):
        gate = self.shell(self.boundary)
        self.assertEqual(gate.returncode, 0, gate.stderr)
        self.assertEqual((self.root / "output").read_text(), "seev_stage_only=true\n")
        result = self.shell(self.emit)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(self.receipt.read_text()),
                         stage.export_receipt(self.files, self.expected, self.dispatch))
        steps = list(self.steps)
        self.assertLess(steps.index("Reconfirm exact CI attempts immediately before the host transaction"),
                        steps.index("Prepare exact Seev staging receipt"))
        upload = self.steps[stage.PUBLISH_STEP]
        self.assertEqual(upload["with"]["name"], "seev-stage-receipt-${{ github.run_id }}-${{ github.run_attempt }}")
        self.assertEqual(upload["with"]["path"], "${{ runner.temp }}/seev-stage-receipt/stage-receipt.json")
        self.assertEqual(upload["if"], "${{ inputs.verify_only && !inputs.seev_runner_stage && steps.stage_boundary.outputs.seev_stage_only == 'true' }}")
        self.assertEqual(upload["with"]["if-no-files-found"], "error")

    def test_ordinary_activation_and_drift_stop_before_host_for_this_tree(self):
        self.assertLess(list(self.steps).index("Reject unmerged source before executing checkout code"),
                        list(self.steps).index("Connect existing dedicated Tickets identity"))
        for changed in (dict(VERIFY_ONLY="false"), dict(ENABLE_CRYPTO="true"), dict(ENABLE_FIRST_HOST="true"),
                        dict(RECOVER_PREPARED="89-1"), dict(INSPECT_MODE="true"), dict(CANDIDATE_MODE="legacy"),
                        dict(BECORE_TRUSTED_BASE=BASE), dict(EXPECTED_ACTIVE=BASE), dict(GITHUB_REPOSITORY="fork/project")):
            with self.subTest(changed=changed):
                self.assertNotEqual(self.shell(self.boundary, **changed).returncode, 0)
                self.assertFalse((self.root / "output").exists())

    def test_an_unrelated_release_is_not_routed_to_stage(self):
        self.git("update-ref", "HEAD", CONTROL)
        result = self.shell(self.boundary, SOURCE_SHA=CONTROL, BECORE_TRUSTED_BASE=BASE, VERIFY_ONLY="false")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((self.root / "output").exists())

    def test_private_artifact_uses_only_ciphertext_and_an_attempt_bound_name(self):
        name = "Encrypt verified private Seev inputs"
        encrypt = self.steps[name]
        publish = self.steps["Publish encrypted Seev staging inputs"]
        self.assertEqual(encrypt["if"], self.steps[stage.PUBLISH_STEP]["if"])
        self.assertEqual(encrypt["if"], publish["if"])
        self.assertEqual(publish["with"]["name"], "seev-stage-private-${{ github.run_id }}-${{ github.run_attempt }}")
        self.assertEqual(publish["with"]["path"], "${{ runner.temp }}/seev-stage-receipt/private-inputs.cms")
        self.assertEqual(publish["with"]["if-no-files-found"], "error")
        steps = list(self.steps)
        self.assertLess(steps.index("Prepare exact Seev staging receipt"), steps.index(name))
        self.assertLess(steps.index(name), steps.index("Publish encrypted Seev staging inputs"))
        self.assertLess(steps.index("Publish encrypted Seev staging inputs"), steps.index(stage.PUBLISH_STEP))

        self.assertEqual(self.shell(self.emit).returncode, 0)
        sealed = self.receipt.with_name("private-inputs.cms")
        missing_pins = {"STAGE_RECIPIENT_BLOB": "", "STAGE_RECIPIENT_CERT_SHA256": ""}
        self.assertNotEqual(self.shell(encrypt["run"], **missing_pins).returncode, 0)
        self.assertFalse(sealed.exists())

        candidate = HERE / "recipient-20261202.pem"
        self.assertEqual(encrypt["env"], {
            "STAGE_RECIPIENT_BLOB": self.git("hash-object", "-w", str(candidate)),
            "STAGE_RECIPIENT_CERT_SHA256": hashlib.sha256(ssl.PEM_cert_to_DER_cert(candidate.read_text())).hexdigest(),
        })
        pinned = self.shell(encrypt["run"], **encrypt["env"])
        self.assertEqual(pinned.returncode, 0, pinned.stderr)
        raw = sealed.read_bytes()
        self.assertEqual(raw[:1], b"\x30")
        for name in ("provenance.json", "npm-audit.json"):
            self.assertNotIn(self.files[name].read_bytes(), raw)
        sealed.unlink()

        # Build a throwaway public test certificate. Only the PEM is placed in Git;
        # OpenSSL discards the throwaway private material before the runner step.
        cert = self.root / "test-recipient.pem"
        subprocess.run(["/usr/bin/openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                        "-subj", "/CN=offline-rehearsal", "-keyout", os.devnull, "-out", str(cert)],
                       env={"PATH": "/usr/bin:/bin", "OPENSSL_CONF": os.devnull}, check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)
        blob = self.git("hash-object", "-w", str(cert))
        fingerprint = hashlib.sha256(ssl.PEM_cert_to_DER_cert(cert.read_text())).hexdigest()
        bad = self.shell(encrypt["run"], STAGE_RECIPIENT_BLOB=blob, STAGE_RECIPIENT_CERT_SHA256="0" * 64)
        self.assertNotEqual(bad.returncode, 0)
        self.assertFalse(sealed.exists())
        result = self.shell(encrypt["run"], STAGE_RECIPIENT_BLOB=blob, STAGE_RECIPIENT_CERT_SHA256=fingerprint)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "")
        raw = sealed.read_bytes()
        self.assertEqual(raw[:1], b"\x30")
        self.assertNotIn(self.files["provenance.json"].read_bytes(), raw)
        self.assertNotIn(b"-----BEGIN", raw)

    def test_missing_inputs_and_attempt_drift_do_not_publish(self):
        proof_file = self.files["provenance.json"]
        value = proof_file.read_bytes()
        proof_file.unlink()
        self.assertNotEqual(self.shell(self.emit).returncode, 0)
        self.assertFalse(self.receipt.exists())
        proof_file.write_bytes(value)
        shutil.rmtree(self.receipt.parent)
        run = self.temp / "tickets-code-release/runtime.json"
        run.write_text(json.dumps(json.loads(run.read_text()) | {"run_attempt": 2}))
        self.assertNotEqual(self.shell(self.emit).returncode, 0)
        self.assertFalse(self.receipt.exists())


if __name__ == "__main__":
    unittest.main()
