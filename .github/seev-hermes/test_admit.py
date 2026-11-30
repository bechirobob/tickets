import contextlib
import io
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

spec = importlib.util.spec_from_file_location("admit", Path(__file__).with_name("admit.py"))
a = importlib.util.module_from_spec(spec)
spec.loader.exec_module(a)


class Admission(unittest.TestCase):
    def test_exact_candidate_and_control_inventory(self):
        original = Path.cwd()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            # A clean checkout and the complete historical Git database are both required.
            subprocess.run(["git", "worktree", "add", "--detach", str(root / "source"), a.SOURCE], check=True)
            try:
                os.chdir(root / "source")
                a.source_checks("origin/main")
                with patch.object(a, "TREE", "0" * 40), self.assertRaises(ValueError):
                    a.source_checks("origin/main")
                with patch.object(a, "SNAPSHOT", a.BASE), self.assertRaises(ValueError):
                    a.source_checks("origin/main")
                with patch.object(a, "CONTROLS", a.CONTROLS - {"ops/vps/code-release.py"}), self.assertRaises(ValueError):
                    a.source_checks("origin/main")
            finally:
                os.chdir(original)
                subprocess.run(["git", "worktree", "remove", str(root / "source")], check=True)

    def setUp(self):
        self.client = Mock()
        self.head = "a" * 40
        self.pr = dict(merged=True, merge_commit_sha="b" * 40, user={"login": "author"},
                       base={"ref": "main", "repo": {"id": a.REPO_ID}},
                       head={"ref": a.PR_BRANCH, "sha": self.head, "repo": {"id": a.REPO_ID}})
        self.review = dict(id=1, state="APPROVED", commit_id=self.head, user={"type": "User", "login": "reviewer"})
        self.rows = [self.review]
        self.calls = {"pulls/1": self.pr, "pulls/1/reviews?per_page=100": self.rows,
                      "collaborators/reviewer/permission": {"permission": "write"}}
        self.client.api.side_effect = self.calls.__getitem__

    def test_requires_current_independent_review(self):
        with patch.object(a, "git", return_value=Path(a.__file__).read_bytes()):
            self.assertEqual(a.independent_review(self.client, 1, "c" * 40), self.head)
            for change in ({"state": "DISMISSED"}, {"commit_id": "d" * 40}, {"state": "CHANGES_REQUESTED"},
                           {"user": {"type": "User", "login": "author"}}):
                with self.subTest(change=change), self.assertRaises(ValueError):
                    self.rows[:] = [{**self.review, **change}]
                    a.independent_review(self.client, 1, "c" * 40)
            self.rows[:] = [self.review, {**self.review, "id": 2, "state": "DISMISSED"}]
            with self.assertRaises(ValueError):
                a.independent_review(self.client, 1, "c" * 40)
            self.rows[:] = [self.review]
            self.pr["merged"] = False
            with self.assertRaises(ValueError):
                a.independent_review(self.client, 1, "c" * 40)

    def test_runtime_producer_and_artifact_are_bound(self):
        repo = {"id": a.REPO_ID}
        run = dict(id=a.RUN, run_attempt=1, path=a.PRODUCER, head_sha=a.CARRIER, head_branch=a.CARRIER_BRANCH,
                   event="push", status="completed", conclusion="success", repository=repo, head_repository=repo)
        jobs = [dict(name=name, id=uid, run_id=a.RUN, head_sha=a.CARRIER, status="completed", conclusion="success")
                for name, uid in (("controls", 142143959595), ("runtime", 142143959025))]
        artifact = dict(id=a.ARTIFACT, name="seev-hermes-1d304620", digest="sha256:" + a.ZIP_SHA,
                        size_in_bytes=a.ZIP_SIZE, expired=False, expires_at="2099-01-01T00:00:00Z",
                        workflow_run=dict(id=a.RUN, head_sha=a.CARRIER, repository_id=a.REPO_ID, head_repository_id=a.REPO_ID))
        self.calls.update({f"actions/runs/{a.RUN}/attempts/1": run,
                           f"actions/runs/{a.RUN}/attempts/1/jobs?per_page=100": dict(total_count=2, jobs=jobs),
                           f"actions/artifacts/{a.ARTIFACT}": artifact})
        a.runtime_identity(self.client)
        for target, override in ((artifact, {"expired": True}), (artifact, {"digest": "sha256:" + "0" * 64}),
                                 (run, {"run_attempt": 2}), (run, {"head_sha": a.SOURCE}),
                                 (run, {"head_repository": {"id": 1}}), (jobs[0], {"conclusion": "skipped"})):
            with patch.dict(target, override), self.assertRaises(ValueError):
                a.runtime_identity(self.client)

    def test_browser_rejects_other_branch_before_receipts(self):
        collector = Mock(CONTROL_PATHS=[], WORKFLOW="workflow")
        collector.control_blob.return_value = ("workflow-blob", b"workflow")
        collector.authenticated_inventory.return_value = ({"head_branch": "main", "event": "workflow_dispatch"}, [])
        verifier = Mock()
        with self.assertRaises(ValueError):
            a.browser_proof(self.client, collector, verifier, Mock(), 123, Path.cwd())
        verifier.verify_run_jobs.assert_not_called()

    def test_staging_stops_at_interactive_handoff(self):
        with tempfile.TemporaryDirectory() as directory:
            stage = Path(directory)
            for name in (a.ARCHIVE, "code-release.py", "inspect-mail-service-readonly.py", "npm-audit.json", "provenance.json"):
                (stage / name).write_text(name)
            terminal = io.StringIO()
            with patch.object(a.subprocess, "check_output", return_value="/run/tickets-seev-0123456789\n"), \
                    patch.object(a.subprocess, "run") as remote, contextlib.redirect_stdout(terminal):
                a.stage_on_hermes(stage, 123)
            self.assertEqual(remote.call_count, 6)
            for call in remote.call_args_list:
                command = call.args[0]
                self.assertEqual(command[:3], ["tailscale", "ssh", "root@hermes"])
                self.assertNotIn(" apply ", command[-1])
            self.assertIn("sha256sum --check --status", remote.call_args_list[-1].args[0][-1])
            self.assertIn("test -t 0", terminal.getvalue())
            self.assertIn("code-release.py apply --source " + a.SOURCE, terminal.getvalue())

    def test_policy_merge_suppresses_only_the_exact_reviewed_push(self):
        base = "8b4d2e234e74e6a4fb1c0a3f1dd32c110e258d99"
        parent = "c75850ccb32e81fffae43477dead266e92fa1e61"
        tree = subprocess.check_output(["git", "write-tree"], text=True).strip()
        root = Path.cwd()
        with tempfile.TemporaryDirectory() as directory:
            temp = Path(directory)
            upstream, runner = temp / "upstream", temp / "runner"
            for target in (upstream, runner):
                subprocess.run(["git", "clone", "-q", "--bare", "--shared", str(root), str(target)], check=True)
            def git(*args, data=None):
                return subprocess.check_output(["git", "-C", str(upstream), "-c", "user.name=Test",
                    "-c", "user.email=test@invalid.example", *args], input=data, text=True).strip()
            # Local bare clones share objects but no repository credentials or network.
            reviewed = git("commit-tree", tree, "-p", parent, "-m", "Reviewed fixture")
            extra = git("hash-object", "-w", "--stdin", data="extra")
            entries = git("ls-tree", tree) + "\n100644 blob " + extra + "\tunexpected.txt\n"
            mixed_tree = git("mktree", data=entries)
            mixed = git("commit-tree", mixed_tree, "-p", reviewed, "-m", "Mixed fixture")
            subprocess.run(["git", "-C", str(runner), "remote", "set-url", "origin", str(upstream)], check=True)
            subprocess.run(["git", "-C", str(runner), "fetch", "-q", str(upstream), reviewed, mixed], check=True)
            for name, before, flag in (("deploy", "BECORE_PUSH_BEFORE", "allow_cloudflare=false"),
                                       ("vps-runtime", "RECOVERY_BEFORE", "matches=true")):
                raw = (root / f".github/workflows/{name}.yml").read_text()
                script = raw.split("# Begin the one-release Seev policy merge check.\n", 1)[1].split(
                    "# End the one-release Seev policy merge check.", 1)[0]
                for pr_head, pushed, expected_status in ((reviewed, reviewed, 0), (reviewed, mixed, 1),
                                                         (mixed, mixed, 1)):
                    git("update-ref", "refs/pull/451/head", pr_head)
                    output = temp / "output"
                    output.write_text("")
                    result = subprocess.run(["bash", "-eu", "-o", "pipefail", "-c", script], cwd=runner,
                        env={**os.environ, before: base, "GITHUB_SHA": pushed, "GITHUB_OUTPUT": str(output)})
                    self.assertEqual(result.returncode, expected_status)
                    self.assertEqual(output.read_text().strip(), flag if expected_status == 0 else "")

    def test_tampered_runtime_rejected_before_extraction(self):
        with tempfile.TemporaryDirectory() as directory:
            archive = Path(directory) / "runtime.zip"
            archive.write_bytes(b"wrong")
            with patch.object(a, "ZIP_SIZE", 5), self.assertRaises(ValueError):
                a.unpack_artifact(archive, Path(directory))
            self.assertFalse((Path(directory) / a.ARCHIVE).exists())
