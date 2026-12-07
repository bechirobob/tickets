"""Isolated synthetic approval, Git, and transport fixtures; not release evidence."""

from contextlib import redirect_stderr, redirect_stdout
from copy import deepcopy
from email.message import Message
from io import BytesIO, StringIO
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
from typing import Any
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError
import zipfile

import test_parallel_candidate
import tickets_table_payments_release as lane
from tickets_table_payments_release import pins, collector, runtime, browser_build

HEAD = "d" * 40
PR = 600
OWNER = dict(id=pins.OWNER_ID, login=pins.OWNER, type="User")
OTHER = dict(id=765, login="reviewer", type="User")
REPO = dict(id=pins.REPO_ID, full_name=pins.REPOSITORY, private=False, visibility="public", fork=False, owner=OWNER)


class FakeGitHub:
    def __init__(self):
        self.meta: dict[str, Any] = {"": REPO}
        self.downloads: dict[str, bytes] = {}
        self.requests: list[str] = []
        self.downloaded: list[str] = []

    def repository(self):
        return self.api("")

    def api(self, path):
        self.requests.append(path)
        return deepcopy(self.meta[path])

    def download(self, path, destination, *, limit):
        self.downloaded.append(path)
        data = self.downloads[path]
        if len(data) > limit:
            raise collector.CollectionError("Test download exceeds size limit")
        with destination.open("xb") as output:
            output.write(data)
        destination.chmod(0o600)

    def stream(self, path, destination, *, max_size):
        self.download(path, destination, limit=max_size)

    def add_ref(self, branch, revision):
        ref = f"refs/heads/{branch}"
        self.meta[f"git/ref/heads/{branch}"] = dict(ref=ref, object=dict(type="commit", sha=revision))


def opinion(identifier=901, *, state="APPROVED", user=OWNER, commit=HEAD):
    return dict(id=identifier, state=state, commit_id=commit, submitted_at="2026-10-14T01:00:00Z",
                author_association="OWNER" if user == OWNER else "MEMBER", user=user)


def attach_review(client):
    pr = dict(number=PR, state="open", draft=False, merged=False, user=OTHER, created_at="2026-10-14T00:00:00Z",
              head=dict(ref=pins.REVIEW_BRANCH, sha=HEAD, repo=REPO),
              base=dict(ref="main", sha=pins.MAIN_BASE, repo=REPO))
    reviews = [opinion()]
    client.add_ref(pins.REVIEW_BRANCH, HEAD)
    client.add_ref("main", pins.MAIN_BASE)
    client.meta[f"pulls/{PR}"] = deepcopy(pr)
    client.meta[f"pulls/{PR}/reviews?per_page=100&page=1"] = deepcopy(reviews)
    return client.meta[f"pulls/{PR}"], client.meta[f"pulls/{PR}/reviews?per_page=100&page=1"]


def zip_bytes(files):
    result = BytesIO()
    with zipfile.ZipFile(result, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, data in files:
            archive.writestr(name, data)
    return result.getvalue()


def attach_browser(client, directory):
    run, jobs, artifact, logs, _, clock = test_parallel_candidate.fixture()
    run.update(id=pins.BROWSER_RUN, run_attempt=1, head_sha=pins.SOURCE, head_branch=pins.CANDIDATE_BRANCH,
               event="workflow_dispatch", repository=REPO, head_repository=REPO, workflow_id=118)
    for job in jobs:
        job.update(run_id=pins.BROWSER_RUN, run_attempt=1, head_sha=pins.SOURCE)
    identity = dict(repository=pins.REPOSITORY, source_sha=pins.SOURCE, source_tree=pins.TREE,
                    workflow_sha=pins.SOURCE, audit_trusted_base=pins.BROWSER_BASE, run_id=str(pins.BROWSER_RUN),
                    run_attempt="1", lock_sha256=lane.source_sha256("package-lock.json"),
                    node="v22.23.4", browsers=list(browser_build.BROWSERS))
    for group in ("client", "server"):
        path = directory / "dist" / group
        path.mkdir(parents=True)
        (path / "fixture.js").write_bytes(b"fixture")
    browser_source = directory / "browser-source"
    # The historical packer uses relative dist paths; only fixture construction changes cwd.
    previous = Path.cwd()
    try:
        os.chdir(directory)
        browser_build.package(browser_source, identity)
    finally:
        os.chdir(previous)
    archive_data = (browser_source / browser_build.ARCHIVE).read_bytes()
    manifest_data = (browser_source / browser_build.MANIFEST).read_bytes()
    bundle = zip_bytes([(browser_build.ARCHIVE, archive_data), (browser_build.MANIFEST, manifest_data)])
    artifact_hash = collector.digest(bundle)
    artifact_id = artifact["id"]
    artifact.update(name=f"browser-build-{pins.BROWSER_RUN}-1", digest="sha256:" + artifact_hash,
                    size_in_bytes=len(bundle), workflow_run=dict(id=pins.BROWSER_RUN, repository_id=pins.REPO_ID,
                    head_repository_id=pins.REPO_ID, head_sha=pins.SOURCE, head_branch=pins.CANDIDATE_BRANCH))
    marker = lane.verifier.PREFIX.encode()
    for identifier, original in logs.items():
        first, separator, last = original.partition(marker)
        if separator:
            receipt = json.loads(last)
            receipt.update(source_sha=pins.SOURCE, source_tree=pins.TREE, workflow_sha=pins.SOURCE,
                           audit_trusted_base=pins.BROWSER_BASE, run_id=str(pins.BROWSER_RUN), run_attempt="1",
                           artifact_digest=artifact_hash, archive_sha256=collector.digest(archive_data),
                           manifest_sha256=collector.digest(manifest_data))
            original = first + separator + collector.canonical(receipt)
        client.downloads[f"actions/jobs/{identifier}/logs"] = original
    endpoint = f"actions/runs/{pins.BROWSER_RUN}"
    client.meta.update({f"actions/workflows/{Path(collector.WORKFLOW).name}": dict(id=118, path=collector.WORKFLOW),
                        endpoint: deepcopy(run), endpoint + "/attempts/1": run,
                        endpoint + "/attempts/1/jobs?per_page=100": dict(total_count=len(jobs), jobs=jobs),
                        f"actions/artifacts/{artifact_id}": artifact})
    client.downloads[f"actions/artifacts/{artifact_id}/zip"] = bundle
    return run, endpoint, clock["now"], artifact_id


def linux_bundle(directory, *, changed=None, dirty=False, bad_audit=False, bad_checksum=False):
    tar_path = directory / "fixture.tar.gz"
    package = collector.control_blob(lane.ROOT, pins.SOURCE, "runtime/vps/package.json")[1]
    node = b"test fixture (not executable)"
    manifest = dict(revision=pins.SOURCE, dirty=dirty, node="v24.22.1",
                    platform={"platform": "linux", "arch": "x64", "libc": "glibc", "glibc": "2.39"},
                    nodeSha256=collector.digest(node), rootLockSha256=lane.source_sha256("package-lock.json"),
                    runtimeManifestSha256=collector.digest(package))
    files = {"package.json": package, "bin/node": node, "server.mjs": b"placeholder", "client/index": b"placeholder",
             "server/index": b"placeholder", "node_modules/placeholder": b"placeholder",
             "release.json": collector.canonical(manifest)}
    for path in pins.MIGRATIONS:
        files[path.replace("drizzle/", "migrations/")] = collector.control_blob(lane.ROOT, pins.SOURCE, path)[1]
    copies = {path: collector.digest(data) for path, data in files.items() if path.startswith("migrations/")}
    if changed:
        files[changed] = b"not the pinned SQL"
    with tarfile.open(tar_path, "w:gz") as archive:
        for name in sorted({".", *lane.privacy.ROOT_DIRS}):
            item = tarfile.TarInfo(name)
            item.type = tarfile.DIRTYPE
            archive.addfile(item)
        for name, data in files.items():
            item = tarfile.TarInfo(name)
            if name == "bin/node":
                item.mode = 0o755
            item.size = len(data)
            archive.addfile(item, BytesIO(data))
    runtime_bytes = tar_path.read_bytes()
    digest = collector.digest(runtime_bytes)
    counts: dict[str, int] = dict.fromkeys(("info", "low", "moderate", "high", "critical", "total"), 0)
    if bad_audit:
        counts.update(high=1, total=1)
    audit = dict(auditReportVersion=2, metadata=dict(vulnerabilities=counts), vulnerabilities={})
    result = zip_bytes([(runtime.ARCHIVE, runtime_bytes),
                        (runtime.CHECKSUM, f"{('0' * 64 if bad_checksum else digest)}  {runtime.ARCHIVE}\n".encode()),
                        (lane.AUDIT, collector.canonical(audit))])
    return result, copies, digest


def attach_linux(client, data=b"zip bytes"):
    start, end = "2026-10-14T00:00:10Z", "2026-10-14T00:00:30Z"
    run = dict(id=pins.LINUX_RUN, run_attempt=1, path=pins.LINUX_WORKFLOW, head_sha=pins.LINUX_SHA,
               head_branch=pins.LINUX_BRANCH, event="push", status="completed", conclusion="success",
               repository=REPO, head_repository=REPO, workflow_id=119, run_started_at=start, updated_at=end)
    steps = [dict(name=name, status="completed", conclusion="success", started_at=start, completed_at=end)
             for name in lane.LINUX_STEPS]
    job = dict(id=300, name="runtime", run_id=pins.LINUX_RUN, run_attempt=1, head_sha=pins.LINUX_SHA,
               status="completed", conclusion="success", labels=["ubuntu-24.04"], runner_id=500,
               runner_name="GitHub Actions 500", runner_group_name="GitHub Actions", steps=steps,
               started_at=start, completed_at=end)
    artifact = dict(id=pins.LINUX_ARTIFACT_ID, name=pins.LINUX_ARTIFACT, size_in_bytes=len(data),
                    digest="sha256:" + collector.digest(data), expired=False, created_at=start, updated_at=end,
                    expires_at="2099-12-11T00:00:00Z", workflow_run=dict(id=pins.LINUX_RUN, repository_id=pins.REPO_ID,
                    head_repository_id=pins.REPO_ID, head_branch=pins.LINUX_BRANCH, head_sha=pins.LINUX_SHA))
    endpoint = f"actions/runs/{pins.LINUX_RUN}"
    client.meta.update({f"actions/workflows/{Path(pins.LINUX_WORKFLOW).name}": dict(id=119, path=pins.LINUX_WORKFLOW),
                        endpoint: deepcopy(run), endpoint + "/attempts/1": run,
                        endpoint + "/attempts/1/jobs?per_page=100": dict(total_count=1, jobs=[job]),
                        endpoint + "/artifacts?per_page=100": dict(total_count=1, artifacts=[artifact]),
                        f"actions/artifacts/{pins.LINUX_ARTIFACT_ID}": deepcopy(artifact)})
    client.downloads[f"actions/artifacts/{pins.LINUX_ARTIFACT_ID}/zip"] = data
    return endpoint, job, artifact


class LocalCollectorTests(unittest.TestCase):
    def setUp(self):
        self.client = FakeGitHub()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.directory = Path(self.tmp.name)

    def need_git(self):
        if not (lane.ROOT / ".git").exists():
            self.skipTest("Collector checkout authentication requires Git; the staged host intentionally has none.")

    def copy_review(self):
        self.need_git()
        root = self.directory / "review-checkout"
        subprocess.run(["git", "clone", "--shared", "--quiet", "-c", "core.hooksPath=/dev/null",
                        str(lane.ROOT), str(root)], check=True, capture_output=True)
        self.fixture_git(root, "checkout", "-q", "--detach", pins.MAIN_BASE)
        # Test the original reviewed controls, never a later main overlay.
        merged_controls = "dea1e0bfba25ae39ac9c5bace3bb92888af59537"
        for path in lane.CHANGED_CONTROLS:
            target = root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(collector.control_blob(lane.ROOT, merged_controls, path)[1])
        self.fixture_git(root, "add", "--", *lane.CHANGED_CONTROLS)
        self.fixture_git(root, "commit", "-qm", "Synthetic local review fixture")
        head = collector.git(root, "rev-parse", "HEAD").decode().strip()
        pr, reviews = attach_review(self.client)
        pr["head"]["sha"] = reviews[0]["commit_id"] = head
        self.client.add_ref(pins.REVIEW_BRANCH, head)
        self.client.add_ref(pins.CANDIDATE_BRANCH, pins.SOURCE)
        self.client.add_ref(pins.LINUX_BRANCH, pins.LINUX_SHA)
        return root, head, pr, reviews

    @staticmethod
    def fixture_git(root, *args):
        return subprocess.run(["git", "-C", str(root), "-c", "user.name=Local fixture",
                               "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", *args],
                              check=True, capture_output=True, text=True).stdout.strip()

    def test_owner_approval_is_the_current_formal_opinion_for_exact_head(self):
        _, reviews = attach_review(self.client)
        reviews.extend([opinion(899, state="CHANGES_REQUESTED"), opinion(902, state="COMMENTED")])
        self.assertEqual(lane.verify_approval(self.client, PR)["reviewId"], 901)
        for replacement in (opinion(903, state="DISMISSED"), opinion(903, state="CHANGES_REQUESTED"),
                            opinion(903, commit="a" * 40)):
            with self.subTest(replacement=replacement):
                reviews.append(replacement)
                with self.assertRaisesRegex(collector.CollectionError, "owner's current formal approval"):
                    lane.verify_approval(self.client, PR)
                reviews.pop()

    def test_later_page_change_request_blocks_unless_replaced(self):
        _, reviews = attach_review(self.client)
        reviews.extend(opinion(i, state="COMMENTED", user=OTHER) for i in range(1, 100))
        endpoint = f"pulls/{PR}/reviews?per_page=100&page=2"
        self.client.meta[endpoint] = [opinion(902, state="CHANGES_REQUESTED", user=OTHER)]
        with self.assertRaisesRegex(collector.CollectionError, "changes-requested"):
            lane.verify_approval(self.client, PR)
        self.client.meta[endpoint].append(opinion(903, state="DISMISSED", user=OTHER))
        self.assertEqual(lane.verify_approval(self.client, PR)["reviewedHead"], HEAD)

    def test_pr_identity_and_refs_fail_closed(self):
        for mutation in (lambda pr: pr.update(draft=True), lambda pr: pr.update(user=OWNER),
                         lambda pr: pr["base"].update(ref="other"),
                         lambda pr: pr["head"].update(repo=dict(REPO, id=1)),
                         lambda pr: pr["head"].update(ref="review/other")):
            pr, _ = attach_review(self.client)
            mutation(pr)
            with self.assertRaisesRegex(collector.CollectionError, "same-repo"):
                lane.verify_approval(self.client, PR)
        attach_review(self.client)
        self.client.add_ref(pins.REVIEW_BRANCH, "b" * 40)
        with self.assertRaisesRegex(collector.CollectionError, "changed during collection"):
            lane.verify_approval(self.client, PR)
        pr, _ = attach_review(self.client)
        pr.update(state="closed", merged=True)
        with self.assertRaisesRegex(collector.CollectionError, "open approval PR"):
            lane.verify_approval(self.client, PR)

    def test_pins_match_git_history_and_reject_published_tip_drift(self):
        self.need_git()
        self.client.add_ref(pins.CANDIDATE_BRANCH, pins.SOURCE)
        self.client.add_ref(pins.LINUX_BRANCH, pins.LINUX_SHA)
        records, changed = lane.authenticate_source(self.client)
        self.assertEqual(len(records), 39)
        self.assertEqual(collector.digest(("\n".join(records) + "\n").encode()), pins.DELTA)
        self.assertEqual([name for name in changed if name.startswith("drizzle/")], list(pins.MIGRATIONS))
        self.assertFalse(any(name.startswith((".github/", "ops/vps/")) for name in changed))
        self.client.add_ref(pins.LINUX_BRANCH, pins.SOURCE)
        with self.assertRaisesRegex(collector.CollectionError, "branch drifted"):
            lane.authenticate_source(self.client)

    def test_linux_checks_first_attempt_job_steps_and_independently_pinned_artifact(self):
        endpoint, job, artifact = attach_linux(self.client)
        self.assertEqual(lane.linux_artifact(self.client)[0]["id"], pins.LINUX_ARTIFACT_ID)
        artifact["id"] += 1
        with self.assertRaisesRegex(collector.CollectionError, "artifact identity"):
            lane.linux_artifact(self.client)
        artifact["id"] -= 1
        upload = next(step for step in job["steps"] if step["name"] == lane.UPLOAD)
        upload["conclusion"] = "skipped"
        with self.assertRaisesRegex(collector.CollectionError, "steps did not all succeed"):
            lane.linux_artifact(self.client)
        self.client.meta[endpoint]["run_attempt"] = 2
        with self.assertRaisesRegex(collector.CollectionError, "pinned first attempt"):
            lane.linux_artifact(self.client)
        self.assertFalse(self.client.downloaded)

    def test_linux_exact_archive_manifest_and_audit(self):
        self.need_git()
        bundle, copies, digest = linux_bundle(self.directory)
        attach_linux(self.client, bundle)
        with patch.object(lane, "runtime_copies", return_value=copies):
            verified = lane.linux_proof(self.client, self.directory / "good")
        self.assertEqual(verified["archiveSha256"], digest)
        cases: tuple[tuple[dict[str, Any], str], ...] = (
            (dict(dirty=True), "manifest, platform, Node"),
            (dict(bad_audit=True), "dependency audit did not pass"),
            (dict(bad_checksum=True), "runtime checksum differs"),
            (dict(changed="migrations/0074_seev_table_completion_proofs.sql"), "migration or operation differs"),
        )
        for i, (options, error) in enumerate(cases):
            with self.subTest(options=options):
                bundle, copies, _ = linux_bundle(self.directory, **options)
                attach_linux(self.client, bundle)
                with patch.object(lane, "runtime_copies", return_value=copies), self.assertRaisesRegex(collector.CollectionError, error):
                    lane.linux_proof(self.client, self.directory / f"bad-{i}")

    def test_archive_transport_rejects_replaced_bytes_and_extra_files(self):
        bundle = zip_bytes([("expected.json", b"{}"), ("other.json", b"{}")])
        _, _, artifact = attach_linux(self.client, bundle)
        with self.assertRaisesRegex(collector.CollectionError, "Unexpected Actions artifact ZIP files"):
            lane.extract_zip(self.client, self.directory / "extra", artifact, {"expected.json": 128})
        self.client.downloads[f"actions/artifacts/{pins.LINUX_ARTIFACT_ID}/zip"] = bundle[:-1] + bytes([bundle[-1] ^ 1])
        with self.assertRaisesRegex(collector.CollectionError, "ZIP digest or size differs"):
            lane.extract_zip(self.client, self.directory / "tamper", artifact, {"expected.json": 128, "other.json": 128})

    def test_browser_requires_exact_success_before_download_then_checks_build_bytes(self):
        self.need_git()
        run, endpoint, now, artifact_id = attach_browser(self.client, self.directory)
        self.client.meta[endpoint].update(status="in_progress", conclusion=None)
        with self.assertRaisesRegex(collector.CollectionError, "not completed successfully"):
            lane.browser_proof(self.client, self.directory / "not-green")
        self.assertEqual(self.client.downloaded, [])
        self.client.meta[endpoint] = deepcopy(run)
        with patch.object(lane, "datetime") as clock:
            clock.now.return_value = now
            proof = lane.browser_proof(self.client, self.directory / "browser")
        self.assertEqual(proof["artifact"]["id"], artifact_id)
        self.assertEqual(len(proof["receipts"]), 4)
        self.assertEqual(len(self.client.downloaded), 6)

    def test_commands_report_only_after_owner_readback_and_have_no_apply_mode(self):
        attach_review(self.client)
        with patch.object(lane, "ReadOnlyGitHub", return_value=self.client), \
             patch.object(lane, "reviewed_controls", return_value={}), redirect_stdout(StringIO()) as output:
            self.assertEqual(lane.main(["--pr", str(PR), "--check-review"]), 0)
        self.assertFalse(json.loads(output.getvalue())["activationAuthorized"])
        self.assertEqual(self.client.requests.count(f"pulls/{PR}"), 2)
        with redirect_stderr(StringIO()), self.assertRaises(SystemExit) as failure:
            lane.main(["--pr", str(PR), "--apply"])
        self.assertEqual(failure.exception.code, 2)
        initial = lane.verify_approval(self.client, PR)
        switched = dict(initial, reviewId=902)
        with patch.object(lane, "ReadOnlyGitHub", return_value=self.client), \
             patch.object(lane, "verify_approval", side_effect=[initial, switched]), \
             patch.object(lane, "reviewed_controls", return_value={}), \
             redirect_stdout(StringIO()) as output, redirect_stderr(StringIO()) as errors:
            self.assertEqual(lane.main(["--pr", str(PR), "--check-review"]), 1)
        self.assertEqual(output.getvalue(), "")
        self.assertIn("approval changed", errors.getvalue())

    def test_verify_only_binds_reviewed_control_bytes_to_both_verified_artifacts(self):
        root, head, _, _ = self.copy_review()
        _, _, now, artifact_id = attach_browser(self.client, self.directory)
        bundle, copies, _ = linux_bundle(self.directory)
        attach_linux(self.client, bundle)
        with patch.object(lane, "ROOT", root), patch.object(lane, "runtime_copies", return_value=copies), \
             patch.object(lane, "ReadOnlyGitHub", return_value=self.client), patch.object(lane, "datetime") as clock, \
             redirect_stdout(StringIO()) as output:
            clock.now.return_value = now
            self.assertEqual(lane.main(["--pr", str(PR), "--verify-only"]), 0)
        proof = json.loads(output.getvalue())
        self.assertEqual(proof["approval"]["reviewedHead"], head)
        self.assertEqual(proof["controls"][pins.HOST], collector.control_blob(root, head, pins.HOST)[0])
        self.assertEqual(proof["browser"]["artifact"]["id"], artifact_id)
        self.assertEqual(proof["linux"]["artifactId"], pins.LINUX_ARTIFACT_ID)
        self.assertEqual([x["path"] for x in proof["migrations"]], list(pins.MIGRATIONS))
        self.assertFalse(proof["activationAuthorized"])
        (root / pins.HOST).write_bytes(b"not the reviewed bytes")
        with patch.object(lane, "ROOT", root), self.assertRaisesRegex(collector.CollectionError, "Running control differs"):
            lane.reviewed_controls(proof["approval"])

    def test_prepare_inputs_requires_exact_merged_controls_and_writes_private_host_shapes(self):
        root, head, pr, _ = self.copy_review()
        _, _, now, _ = attach_browser(self.client, self.directory)
        bundle, copies, archive_digest = linux_bundle(self.directory)
        attach_linux(self.client, bundle)
        output_dir = self.directory / "synthetic-host-inputs"
        args = ["--pr", str(PR), "--prepare-inputs", str(output_dir)]
        with patch.object(lane, "ReadOnlyGitHub", return_value=self.client), redirect_stderr(StringIO()) as errors:
            self.assertEqual(lane.main(args), 1)
        self.assertIn("merged approval PR", errors.getvalue())
        self.assertFalse(output_dir.exists())
        self.assertFalse(self.client.downloaded)
        merge = self.fixture_git(root, "commit-tree", head + "^{tree}", "-p", pins.MAIN_BASE, "-m", "Synthetic squash")
        self.client.add_ref("main", merge)
        pr.update(state="closed", merged=True, merge_commit_sha=merge, merged_at="2026-10-14T00:59:59Z")
        with self.assertRaisesRegex(collector.CollectionError, "must precede its merge"):
            lane.verify_approval(self.client, PR, merged=True)
        pr["merged_at"] = "2026-10-14T01:00:01Z"
        # A GitHub PR keeps its head SHA even after the topic branch is deleted.
        del self.client.meta[f"git/ref/heads/{pins.REVIEW_BRANCH}"]
        with patch.object(lane, "ROOT", root), patch.object(lane, "runtime_copies", return_value=copies), \
             patch.object(lane, "ReadOnlyGitHub", return_value=self.client), patch.object(lane, "datetime") as clock, \
             redirect_stdout(StringIO()) as output, redirect_stderr(StringIO()) as errors:
            clock.now.return_value = now
            self.assertEqual(lane.main(args), 0, errors.getvalue())
        receipt = json.loads(output.getvalue())
        self.assertFalse(receipt["activationAuthorized"])
        self.assertEqual(receipt["inputSha256"][runtime.ARCHIVE], archive_digest)
        self.assertEqual(output_dir.stat().st_mode & 0o777, 0o700)
        self.assertEqual({name: (output_dir / name).stat().st_mode & 0o777 for name in receipt["inputSha256"]},
                         dict.fromkeys(("code-release.py", "provenance.json", runtime.ARCHIVE, lane.AUDIT), 0o600))
        proof = json.loads((output_dir / "provenance.json").read_bytes())
        self.assertEqual(proof["candidateRun"], str(pins.BROWSER_RUN))
        self.assertEqual(proof["runtimeRun"], str(pins.LINUX_RUN))
        self.assertEqual(proof["tablePaymentApproval"], dict(pullRequest=PR, reviewedHead=head, reviewer=pins.OWNER, mergeCommit=merge))
        self.assertEqual(len(proof["changedFiles"]), 39)
        self.assertEqual((output_dir / "code-release.py").read_bytes(), (root / pins.HOST).read_bytes())
        self.assertEqual(proof["dependencyAudit"]["npmExitCode"], 0)
        self.assertEqual(collector.digest((output_dir / "provenance.json").read_bytes()), receipt["inputSha256"]["provenance.json"])

        deploy = root / pins.DEPLOY
        deploy.write_bytes(deploy.read_bytes() + b"# unreviewed drift\n")
        self.fixture_git(root, "add", pins.DEPLOY)
        changed_tree = self.fixture_git(root, "write-tree")
        drift = self.fixture_git(root, "commit-tree", changed_tree, "-p", merge, "-m", "Synthetic main drift")
        self.client.add_ref("main", drift)
        with patch.object(lane, "ROOT", root), self.assertRaisesRegex(collector.CollectionError, "Merged or main control bytes differ"):
            deploy.write_bytes(collector.control_blob(root, head, pins.DEPLOY)[1])
            lane.reviewed_controls(lane.verify_approval(self.client, PR, merged=True))

    def test_review_rejects_workflow_drift_and_application_paths_even_when_formally_approved(self):
        root, _, pr, reviews = self.copy_review()
        def verify():
            head = self.fixture_git(root, "rev-parse", "HEAD")
            pr["head"]["sha"] = reviews[0]["commit_id"] = head
            self.client.add_ref(pins.REVIEW_BRANCH, head)
            with patch.object(lane, "ROOT", root):
                lane.reviewed_controls(lane.verify_approval(self.client, PR))
        old = self.fixture_git(root, "rev-parse", "HEAD")
        for path, error in ((pins.LINUX_WORKFLOW, "published producer bytes"),
                            (pins.DEPLOY, "only the exact paths-ignore"), ("app/page.tsx", "controls-only path inventory")):
            with self.subTest(path=path):
                self.fixture_git(root, "reset", "--hard", old)
                with (root / path).open("ab") as stream:
                    stream.write(b"\n# unintended change\n")
                self.fixture_git(root, "add", path)
                self.fixture_git(root, "commit", "-qm", "Synthetic wrong revision")
                with self.assertRaisesRegex(collector.CollectionError, error):
                    verify()

    def test_authenticated_download_does_not_send_token_to_signed_storage(self):
        with patch.dict("os.environ", {"GH_TOKEN": "fake_test_token"}):
            transport = lane.ReadOnlyGitHub()
        response = Mock(status=200, read1=Mock(side_effect=[b"log", b""]))
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        url = "https://productionresultssa30.blob.core.windows.net/signed?test=1"
        transport.opener = Mock()
        headers = Message()
        headers["Location"] = url
        transport.opener.open.side_effect = [HTTPError("https://api.github.com", 302, "Found", headers, None), response]
        path = self.directory / "log"
        transport.download("actions/jobs/123/logs", path, limit=3)
        first, second = [call.args[0] for call in transport.opener.open.call_args_list]
        self.assertEqual(first.get_header("Authorization"), "Bearer fake_test_token")
        self.assertEqual(first.get_method(), "GET")
        self.assertEqual(second.full_url, url)
        self.assertIsNone(second.get_header("Authorization"))
        self.assertEqual(path.read_bytes(), b"log")
        transport.opener.reset_mock()
        headers.replace_header("Location", "https://other.invalid/signed")
        transport.opener.open.side_effect = [HTTPError("https://api.github.com", 302, "Found", headers, None)]
        with self.assertRaisesRegex(collector.CollectionError, "not an allowed Actions storage host"):
            transport.download("actions/jobs/123/logs", self.directory / "wrong", limit=3)
        self.assertEqual(transport.opener.open.call_count, 1)


if __name__ == "__main__":
    unittest.main()
