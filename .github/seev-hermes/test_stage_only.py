"""Exercise the receiver in a separate unprivileged local process. No SSH target is contacted."""
import hashlib
import io
import json
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import stage_only
from test_stage_evidence import ATTEMPT, RUN, FixtureClient, make_inputs
from stage_evidence import ACTIVE, FILES, export_receipt

# No child may launch a process, open a socket or write outside the disposable staging root.
CHILD = """
import os, pathlib, runpy, sys
module, base, version, *arguments = sys.argv[1:]
root = pathlib.Path(base)
receiver = runpy.run_path(module)
def audit(event, args):
    if event.startswith(('socket.', 'subprocess.', 'os.exec', 'os.spawn', 'os.system', 'ctypes.')):
        raise AssertionError('stage receiver crossed the service boundary')
    paths = ()
    if event == 'open' and args[2] & (os.O_RDWR | os.O_WRONLY | os.O_CREAT | os.O_TRUNC):
        paths = args[:1]
    if event in ('os.mkdir','os.remove','os.rmdir','os.chmod','os.unlink'):
        paths = args[:1]
    if event in ('os.rename','os.link','os.symlink'):
        paths = args[:2]
    for i, path in enumerate(paths):
        if isinstance(path, int):
            resolved = pathlib.Path(os.readlink(f'/proc/self/fd/{path}')).resolve()
        else:
            target = pathlib.Path(path)
            if not target.is_absolute() and event in ('os.remove','os.rmdir','os.rename'):
                basefd = args[1] if event != 'os.rename' else args[i + 2]
                if isinstance(basefd, int) and basefd >= 0:
                    target = pathlib.Path(os.readlink(f'/proc/self/fd/{basefd}')) / target
            resolved = target.parent.resolve() / target.name
        if not resolved.is_relative_to(root):
            raise AssertionError('write outside private staging directory')
sys.addaudithook(audit)
print(receiver['receive'](root, lambda: pathlib.Path(version).read_text(), arguments, sys.stdin.buffer))
"""


class StageTransportTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        work = Path(temp.name)
        self.host = work / "private-stage"
        self.version = work / "active-revision"
        self.version.write_text(ACTIVE)
        self.config = work / "synthetic-config"
        self.config.write_bytes(b"untouched test marker")
        self.config.chmod(0)  # Staging has no need for runtime configuration.
        self.addCleanup(self.config.chmod, 0o600)
        self.expected, self.dispatch, self.files = make_inputs(work)
        self.receipt = export_receipt(self.files, self.expected, self.dispatch)
        self.client = FixtureClient(self.expected, self.receipt)
        self.operations = []
        self.after_put = None
        self.before_seal = None
        self.before_verify = None

    def exchange(self, args, payload=None):
        self.operations.append(args[0])
        if args[0] == "verify" and self.before_verify:
            self.before_verify(self.host / args[3])
        if args[0] == "seal" and self.before_seal:
            self.before_seal(self.host / args[3])
        data = {"input": payload} if isinstance(payload, bytes) else {"stdin": payload or subprocess.DEVNULL}
        result = subprocess.run([sys.executable, "-IB", "-c", CHILD, str(HERE / "stage_receiver.py"),
                                 str(self.host), str(self.version), *args], **data,
                                capture_output=True, timeout=15, check=True)
        if args[0] == "put" and self.after_put:
            self.after_put(args[4])
        return result.stdout.decode().strip()

    def stage(self, exchange=None):
        return stage_only.stage_only(self.files, self.expected, self.client, RUN, ATTEMPT, exchange or self.exchange)

    def runner_dispatch(self):
        self.client.results[f"actions/runs/{RUN}"].update(status="in_progress", conclusion=None)
        return self.dispatch

    def test_runner_local_transfer_has_no_activation_and_needs_completed_evidence(self):
        dispatch = self.runner_dispatch()
        actual = stage_only.stage_from_runner(self.files, self.expected, dispatch, self.client, self.exchange)
        self.assertEqual(self.operations, ["begin", *["put"] * 5, "verify", "seal"])
        self.assertEqual(self.version.read_text(), ACTIVE)
        with self.assertRaisesRegex(ValueError, "Stale or untrusted"):
            stage_only.verified_receipt(self.client, self.expected, RUN, ATTEMPT)
        self.client.results[f"actions/runs/{RUN}"].update(status="completed", conclusion="failure")
        with self.assertRaisesRegex(ValueError, "Stale or untrusted"):
            stage_only.verified_receipt(self.client, self.expected, RUN, ATTEMPT)
        self.assertTrue((self.host / actual / "stage-receipt.json").exists())

    def test_runner_local_transfer_refuses_no_verify_or_unreviewed_workflow_before_host(self):
        dispatch = self.runner_dispatch()
        with self.assertRaises(ValueError):
            stage_only.stage_from_runner(self.files, self.expected, dict(dispatch, verify_only=False),
                                         self.client, self.exchange)
        self.client.results[f"actions/runs/{RUN}"]["head_sha"] = "0" * 40
        with self.assertRaisesRegex(ValueError, "no longer active"):
            stage_only.stage_from_runner(self.files, self.expected, dispatch, self.client, self.exchange)
        self.assertEqual(self.operations, [])

    def test_runner_local_transfer_refuses_drift_before_seal(self):
        dispatch = self.runner_dispatch()
        self.before_verify = lambda _: self.client.results["actions/runs/505"].update(run_attempt=4)
        with self.assertRaisesRegex(ValueError, "Stale or untrusted"):
            stage_only.stage_from_runner(self.files, self.expected, dispatch, self.client, self.exchange)
        self.assertNotIn("seal", self.operations)
        self.assertEqual(self.operations[-1], "abort")
        self.assertEqual(list(self.host.iterdir()), [])

    def test_five_digests_atomic_private_seal_no_activation_or_overwrite(self):
        name = self.stage()
        dest = self.host / name
        self.assertEqual(self.operations, ["begin", *(["put"] * 5), "verify", "seal"])
        self.assertEqual({p.name for p in dest.iterdir()}, FILES | {"stage-receipt.json"})
        self.assertEqual(stat.S_IMODE(dest.stat().st_mode), 0o700)
        for filename in FILES:
            self.assertEqual(hashlib.sha256((dest / filename).read_bytes()).hexdigest(), self.receipt["files"][filename])
        self.assertTrue(all(stat.S_IMODE(p.stat().st_mode) == 0o600 for p in dest.iterdir()))
        self.assertEqual(json.loads((dest / "stage-receipt.json").read_bytes()), self.receipt)
        self.assertEqual(self.version.read_text(), ACTIVE)
        with self.assertRaises(subprocess.CalledProcessError):
            self.stage()
        self.assertEqual(list(self.host.iterdir()), [dest])

    def test_workflow_receipt_drives_the_same_receiver(self):
        from test_stage_workflow import StagingWorkflowTests
        producer = StagingWorkflowTests()
        self.addCleanup(producer.doCleanups)
        producer.setUp()
        self.assertEqual(producer.shell(producer.boundary).returncode, 0)
        output = producer.shell(producer.emit)
        self.assertEqual(output.returncode, 0, output.stderr)
        self.expected, self.files = producer.expected, producer.files
        self.receipt = json.loads(producer.receipt.read_bytes())
        self.client = FixtureClient(self.expected, self.receipt)
        from test_stage_private_inputs import disposable_recipient
        from stage_private_inputs import NAMES, open_private_inputs
        cert, key, fingerprint = disposable_recipient(producer.root, "E2E")
        code = producer.steps["Encrypt verified private Seev inputs"]["run"]
        publish = producer.shell(code, STAGE_RECIPIENT_BLOB=producer.git("hash-object", "-w", str(cert)),
                                 STAGE_RECIPIENT_CERT_SHA256=fingerprint)
        self.assertEqual(publish.returncode, 0, publish.stderr)
        cipher = (producer.receipt.parent / "private-inputs.cms")
        member = io.BytesIO()
        with zipfile.ZipFile(member, "w") as archive:
            archive.writestr("private-inputs.cms", cipher.read_bytes())
        blob = member.getvalue()
        size = len(blob)
        self.client.listing["artifacts"].append(dict(self.client.artifact, id=602, name=f"seev-stage-private-{RUN}-{ATTEMPT}",
                                                     size_in_bytes=size, digest="sha256:" + hashlib.sha256(blob).hexdigest()))
        self.client.listing["total_count"] = 2
        for name in NAMES:
            self.files[name].unlink()
        def fixture_download(client, artifact_id, expected_size):
            self.assertEqual((client, artifact_id, expected_size), (self.client, 602, size))
            return blob
        envelope, digest, receipt = stage_only.private_envelope(self.client, self.expected, RUN, ATTEMPT, fixture_download)
        self.assertEqual(receipt, self.receipt)
        local_private = producer.root / "recipient"
        local_private.mkdir(mode=0o700)
        recovered = open_private_inputs(envelope, receipt, cert, fingerprint, key, local_private, envelope_sha256=digest)
        for name in NAMES:
            self.files[name] = recovered / name
        dest = self.host / self.stage()
        for filename in FILES:
            self.assertEqual(hashlib.sha256((dest / filename).read_bytes()).hexdigest(),
                             self.receipt["files"][filename])
        self.assertEqual(self.version.read_text(), self.expected["active"])

    def test_receiver_program_is_pinned_for_entire_transfer(self):
        stage_only.receiver_program.cache_clear()
        try:
            with patch.object(Path, "read_bytes", return_value=b"not the reviewed receiver"):
                with self.assertRaisesRegex(ValueError, "receiver differs"):
                    stage_only.receiver_program()
            first = stage_only.receiver_program()
            with patch.object(Path, "read_bytes", side_effect=AssertionError("reloaded transport")):
                self.assertIs(first, stage_only.receiver_program())
        finally:
            stage_only.receiver_program.cache_clear()

    def test_binary_custody_transfer_supports_size_above_json_client_limit(self):
        root = self.host.parent
        binary = root / "gh"
        binary.write_text("#!/usr/bin/python3\nimport sys\n"
                          "assert sys.argv[1:] == ['api','--hostname','github.com','--method','GET',"
                          "'repos/bechirobob/tickets/actions/artifacts/602/zip']\n"
                          "sys.stdout.buffer.write(b'x' * (9*1024**2))\n")
        binary.chmod(0o700)
        self.client.env = {"PATH": str(root)}
        data = stage_only.ciphertext_zip(self.client, 602, 9*1024**2)
        self.assertEqual(len(data), 9*1024**2)

    def test_change_after_remote_hash_and_rerun_during_hash(self):
        self.before_seal = lambda directory: (directory / "npm-audit.json").write_bytes(b"{}")
        with self.assertRaises(subprocess.CalledProcessError):
            self.stage()
        self.assertEqual(list(self.host.iterdir()), [])
        self.before_seal = None
        def rerun(args, data=None):
            result = self.exchange(args, data)
            if args[0] == "verify":
                self.client.results["actions/runs/404"]["run_attempt"] += 1
            return result
        self.operations.clear()
        with self.assertRaisesRegex(ValueError, "Stale"):
            self.stage(rerun)
        self.assertNotIn("seal", self.operations)
        self.assertEqual(list(self.host.iterdir()), [])

    def test_interruption_during_upload_and_lost_seal_acknowledgement(self):
        def cut(args, payload=None):
            if args[0] == "put" and args[4] == "provenance.json":
                return self.exchange(args, b"{")
            return self.exchange(args, payload)
        with self.assertRaises(subprocess.CalledProcessError):
            self.stage(cut)
        self.assertEqual(list(self.host.iterdir()), [])
        def lost(args, payload=None):
            result = self.exchange(args, payload)
            if args[0] == "seal":
                raise TimeoutError("simulated lost acknowledgement")
            return result
        with self.assertRaises(TimeoutError):
            self.stage(lost)
        ready = self.host / f"seev-{RUN}-{ATTEMPT}"
        self.assertEqual(json.loads((ready / "stage-receipt.json").read_bytes()), self.receipt)
        with self.assertRaises(subprocess.CalledProcessError):
            self.stage()

    def test_rereads_each_file_on_the_receiver_before_sealing(self):
        for name in sorted(FILES):
            with self.subTest(name=name):
                self.before_verify = lambda directory: (directory / name).write_bytes(b"changed after upload")
                with self.assertRaises(subprocess.CalledProcessError):
                    self.stage()
                self.assertEqual(list(self.host.iterdir()), [])

    def test_missing_file_extra_file_and_symlink_never_publish(self):
        def link(directory):
            (directory / "code-release.py").unlink()
            (directory / "code-release.py").symlink_to(self.files["code-release.py"])
        for change in (lambda d: (d / "code-release.py").unlink(),
                       lambda d: (d / "extra-file").touch(), link):
            with self.subTest(change=change):
                self.before_seal = change
                with self.assertRaises(subprocess.CalledProcessError):
                    self.stage()
                self.assertEqual(list(self.host.iterdir()), [])

    def test_browser_rerun_during_transfer_refuses_seal(self):
        def rerun(_filename):
            self.client.results["actions/runs/505"]["run_attempt"] += 1
        self.after_put = rerun
        with self.assertRaisesRegex(ValueError, "Stale"):
            self.stage()
        self.assertNotIn("seal", self.operations)
        self.assertEqual(list(self.host.iterdir()), [])

    def test_version_drift_before_or_during_transfer_refuses_seal(self):
        self.version.write_text("f" * 40)
        with self.assertRaises(subprocess.CalledProcessError):
            self.stage()
        self.assertEqual(self.operations, ["begin"])
        self.version.write_text(ACTIVE)
        self.before_seal = lambda directory: self.version.write_text("f" * 40)
        with self.assertRaises(subprocess.CalledProcessError):
            self.stage()
        self.assertEqual(list(self.host.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
