#!/usr/bin/env python3
"""Verify and activate the exact owner-reviewed Guest List visual release."""

import argparse
from datetime import datetime, timezone
import os
from pathlib import Path
import re
import resource
import shlex
import shutil
import subprocess
import sys
import tempfile
import zipfile

import guest_list_visual_pins as pins
import parallel_candidate as verifier
import parallel_candidate_control as collector
import runtime_release as runtime
from seev_webhook_release import OWNER, OWNER_ID, REPO_ID, digest, github_time, host_call, require

OPS = Path(__file__).resolve().parent
ROOT = OPS.parents[1]
REVIEW_BRANCH = "release/guest-list-visual-admission"
HOST, PROOF, AUDIT = "code-release.py", "provenance.json", "npm-audit.json"
ARCHIVE = runtime.ARCHIVE
CONTROLS = (
    "ops/vps/guest_list_visual_release.py", "ops/vps/guest_list_visual_pins.py",
    "ops/vps/code-release.py", "ops/vps/seev_webhook_release.py",
    "ops/vps/parallel_candidate.py", "ops/vps/parallel_candidate_control.py",
    "ops/vps/runtime_release.py", *collector.CONTROL_PATHS, pins.LINUX_WORKFLOW,
)
MAX_ARCHIVE = 256 * 1024 ** 2
UPLOAD = "Run actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02"


class ReadOnlyGitHub(runtime.GitHub):
    def __init__(self):
        # Let gh use its existing saved login without retrieving or exporting a token.
        settings = ("PATH", "HOME", "XDG_CONFIG_HOME", "GH_CONFIG_DIR", "TMPDIR", "SSL_CERT_FILE")
        self.env = {key: os.environ[key] for key in settings if key in os.environ}
        self.env.update(GH_HOST="github.com", GH_PROMPT_DISABLED="1", GH_PAGER="cat", GH_DEBUG="")
        self.raw_flags = None

    def api(self, suffix):
        return super().api(suffix, method="GET")

    def download(self, suffix, destination, *, limit):
        require(re.fullmatch(r"actions/(jobs/[1-9][0-9]*/logs|artifacts/[1-9][0-9]*/zip)", suffix),
                "Unexpected GitHub evidence endpoint.")
        if self.raw_flags is None:
            # Newer gh versions require this opt-in for raw ANSI-containing job logs.
            opt_in = "--allow-escape-sequences"
            support = subprocess.run(["gh", "api", opt_in, "--help"], env=self.env,
                                     stdin=subprocess.DEVNULL, capture_output=True, timeout=10)
            self.raw_flags = [opt_in] if support.returncode == 0 else []
        endpoint = f"repos/{runtime.REPOSITORY}/{suffix}"
        args = ["gh", "api", *self.raw_flags, "--hostname", "github.com", "--method", "GET", endpoint]
        with destination.open("xb") as output:
            result = subprocess.run(args, env=self.env, stdin=subprocess.DEVNULL, stdout=output,
                                    stderr=subprocess.DEVNULL, timeout=180,
                                    preexec_fn=lambda: resource.setrlimit(resource.RLIMIT_FSIZE, (limit, limit)))
        require(result.returncode == 0, "GitHub evidence download failed.")


def verify_approval(client, number, *, merged):
    pr = client.api(f"pulls/{number}")
    require(type(pr["number"]) is int and pr["number"] == number and pr["draft"] is False
            and pr["base"]["ref"] == "main" and pr["head"]["ref"] == REVIEW_BRANCH
            and pr["user"]["id"] != OWNER_ID
            and all(pr[side]["repo"]["id"] == REPO_ID for side in ("base", "head")),
            "Expected the separate Guest List release approval PR against main.")
    head = collector.full_sha(pr["head"]["sha"])
    require((pr["state"], pr["merged"]) == (("closed", True) if merged else ("open", False)),
            "The release PR must be merged after Bob approves it." if merged else "The release PR is not open.")
    reviews = client.api(f"pulls/{number}/reviews?per_page=100")
    require(type(reviews) is list and len(reviews) < 100, "Review inventory is incomplete.")
    decisions = {}
    for review in sorted(reviews, key=lambda item: item["id"]):
        if review["state"] in {"APPROVED", "CHANGES_REQUESTED", "DISMISSED"}:
            decisions[review["user"]["id"]] = review
    decision = decisions.get(OWNER_ID, {})
    owner = decision.get("user", {})
    require(decision.get("state") == "APPROVED" and decision.get("commit_id") == head
            and decision.get("submitted_at") and decision.get("author_association") == "OWNER"
            and owner.get("login") == OWNER and owner.get("type") == "User",
            "Bob's formal approval of this exact release revision is still required.")
    require(all(item["state"] != "CHANGES_REQUESTED" for item in decisions.values()),
            "The release PR still has a changes-requested review.")
    return pr, decision


def approve_source(client, number):
    pr, review = verify_approval(client, number, merged=True)
    head = pr["head"]["sha"]
    main = collector.full_sha(client.api("git/ref/heads/main")["object"]["sha"])
    merge = collector.full_sha(pr["merge_commit_sha"])
    require(github_time(review["submitted_at"]) <= github_time(pr["merged_at"]),
            "The exact release approval must precede its merge.")
    collector.git(ROOT, "merge-base", "--is-ancestor", merge, main)
    collector.git(ROOT, "merge-base", "--is-ancestor", pins.BROWSER_BASE, main)
    for path in CONTROLS:
        reviewed = collector.control_blob(ROOT, head, path)
        require(reviewed == collector.control_blob(ROOT, merge, path)
                == collector.control_blob(ROOT, main, path) and reviewed[1] == (ROOT / path).read_bytes(),
                "A running release control differs from the approved revision.")
        if path == pins.LINUX_WORKFLOW:
            require(reviewed == collector.control_blob(ROOT, pins.LINUX_SHA, path),
                    "Linux build workflow differs from the approved revision.")
    return {"pullRequest": number, "reviewedHead": head, "reviewer": OWNER, "mergeCommit": merge}


def authenticated_browser_run(client, run_id, run):
    created = verifier.timestamp(run["created_at"])
    started = verifier.timestamp(run["run_started_at"])
    if created <= started:
        return run
    # GitHub can record first-attempt creation a second after workflow creation.
    workflow = client.api(f"actions/runs/{run_id}")
    endpoint_fields = {"created_at", "jobs_url", "logs_url"}
    require(created - started == 10**9
            and {key: value for key, value in workflow.items() if key not in endpoint_fields}
            == {key: value for key, value in run.items() if key not in endpoint_fields}
            and verifier.timestamp(workflow["created_at"]) == started,
            "GitHub workflow and attempt timestamps could not be reconciled.")
    return workflow


def browser_proof(client, directory, run_id):
    require(collector.commit_tree(ROOT, pins.SOURCE) == pins.TREE
            and collector.git(ROOT, "rev-list", "--parents", "-n", "1", pins.SOURCE).decode().split()
            == [pins.SOURCE, pins.BASE], "Candidate is not the exact reviewed child of the live source.")
    collector.git(ROOT, "merge-base", "--is-ancestor", pins.BROWSER_BASE, pins.BASE)
    for path in collector.CONTROL_PATHS:
        require(collector.control_blob(ROOT, pins.SOURCE, path)
                == collector.control_blob(ROOT, pins.BROWSER_BASE, path),
                "Candidate browser control differs from the trusted baseline.")
    blob, workflow = collector.control_blob(ROOT, pins.BROWSER_BASE, collector.WORKFLOW)
    run, jobs = collector.authenticated_inventory(client, candidate=pins.SOURCE, run_id=run_id, attempt=1)
    require(run["head_branch"] == pins.CANDIDATE_BRANCH and run["event"] == "workflow_dispatch",
            "Expected the exact manually dispatched Guest List browser run.")
    run = authenticated_browser_run(client, run_id, run)
    expected = dict(repository=runtime.REPOSITORY, source_sha=pins.SOURCE, source_tree=pins.TREE,
                    audit_trusted_base=pins.BROWSER_BASE, workflow_blob=blob, run_id=run_id,
                    run_attempt=1, now=datetime.now(timezone.utc))
    verifier.verify_run_jobs(run, jobs, workflow, **expected)
    directory.mkdir(mode=0o700)
    with collector.Directory(directory) as evidence:
        for job in jobs:
            identifier = collector.number(job["id"])
            name = f"job-{identifier}.log"
            evidence.check()
            client.download(f"actions/jobs/{identifier}/logs", directory / name, limit=collector.MAX_LOG)
            evidence.read(name, collector.MAX_LOG)
        logs, _ = collector.read_logs(evidence, jobs)
    artifact = verifier.producer_artifact_id(run, jobs, logs, workflow, **expected)
    return verifier.verify_evidence(run, jobs, client.api(f"actions/artifacts/{artifact}"), logs, workflow, **expected)


def runtime_artifact(client, run_id):
    endpoint = f"actions/runs/{run_id}"
    workflow = client.api(f"actions/workflows/{Path(pins.LINUX_WORKFLOW).name}")
    workflow_id = collector.number(workflow["id"])
    require(workflow["path"] == pins.LINUX_WORKFLOW, "Unexpected GitHub Linux workflow identity.")
    runs = (client.api(f"{endpoint}/attempts/1"), client.api(endpoint))
    for run in runs:
        require((run["id"], run["run_attempt"], run["path"], run["head_sha"], run["head_branch"],
                 run["event"], run["status"], run["conclusion"], run["workflow_id"])
                == (run_id, 1, pins.LINUX_WORKFLOW, pins.LINUX_SHA, pins.LINUX_BRANCH,
                    "push", "completed", "success", workflow_id)
                and all((run[side]["id"], run[side]["full_name"]) == (REPO_ID, runtime.REPOSITORY)
                        for side in ("repository", "head_repository")),
                "Expected the exact successful first attempt of the Linux build.")
    jobs = client.api(f"{endpoint}/attempts/1/jobs?per_page=100")
    require(jobs["total_count"] == len(jobs["jobs"]) == 1, "Expected one Linux producer job.")
    job = jobs["jobs"][0]
    require((job["name"], job["run_id"], job["run_attempt"], job["head_sha"], job["status"], job["conclusion"])
            == ("runtime", run_id, 1, pins.LINUX_SHA, "completed", "success")
            and job["labels"] == ["ubuntu-24.04"] and job["runner_group_name"] == "GitHub Actions"
            and job["runner_name"] == f"GitHub Actions {collector.number(job['runner_id'])}",
            "Linux producer job identity differs.")
    upload = [step for step in job["steps"] if step["name"] == UPLOAD and step["conclusion"] == "success"]
    require(len(upload) == 1, "Expected one successful pinned runtime upload.")
    artifacts = client.api(f"{endpoint}/artifacts?per_page=100")
    require(artifacts["total_count"] == len(artifacts["artifacts"]) == 1, "Expected one Linux artifact.")
    artifact = artifacts["artifacts"][0]
    owner = artifact["workflow_run"]
    require((owner["id"], owner["repository_id"], owner["head_repository_id"], owner["head_branch"], owner["head_sha"])
            == (run_id, REPO_ID, REPO_ID, pins.LINUX_BRANCH, pins.LINUX_SHA)
            and artifact["name"] == f"guest-list-visual-linux-{pins.SOURCE}" and artifact["expired"] is False
            and github_time(upload[0]["started_at"]) <= github_time(artifact["created_at"])
            <= github_time(artifact["updated_at"]) <= github_time(upload[0]["completed_at"])
            and github_time(artifact["expires_at"]) > datetime.now(timezone.utc)
            and re.fullmatch(r"sha256:[a-f0-9]{64}", artifact["digest"])
            and type(artifact["size_in_bytes"]) is int and 0 < artifact["size_in_bytes"] <= MAX_ARCHIVE,
            "Linux artifact identity, digest or upload interval differs.")
    return artifact


def unpack_runtime(client, stage, artifact):
    size = artifact["size_in_bytes"]
    bundle = stage / "runtime.zip"
    client.download(f"actions/artifacts/{runtime.number(artifact['id'])}/zip", bundle, limit=size)
    require(bundle.stat().st_size == size and "sha256:" + digest(bundle) == artifact["digest"],
            "Linux ZIP digest or size differs.")
    limits = {ARCHIVE: MAX_ARCHIVE, runtime.CHECKSUM: 128, AUDIT: 8 * 1024 ** 2}
    with zipfile.ZipFile(bundle) as archive:
        require(sorted(archive.namelist()) == sorted(limits), "Unexpected Linux ZIP files.")
        for name, limit in limits.items():
            require(0 < archive.getinfo(name).file_size <= limit, "Unexpected Linux ZIP entry size.")
            with archive.open(name) as source, (stage / name).open("xb") as target:
                shutil.copyfileobj(source, target)
    digest_value = digest(stage / ARCHIVE)
    require((stage / runtime.CHECKSUM).read_bytes() == f"{digest_value}  {ARCHIVE}\n".encode(),
            "Linux runtime checksum differs.")
    report = runtime.strict_json((stage / AUDIT).read_bytes())
    counts = report["metadata"]["vulnerabilities"]
    require(set(counts) == {"info", "low", "moderate", "high", "critical", "total"}
            and all(type(value) is int and value == 0 for value in counts.values())
            and report["vulnerabilities"] == {}, "The locked production dependency audit did not pass.")
    return digest_value, dict(reportSha256=digest(stage / AUDIT), status="clean", npmExitCode=0,
                              size=(stage / AUDIT).stat().st_size)


def deploy(client, approval, stage, archive_digest, browser_run):
    names = (HOST, ARCHIVE, AUDIT, PROOF)
    remote = host_call("sudo -n mktemp -d /var/tmp/tickets-guest-list-visual.XXXXXXXX").decode().strip()
    require(re.fullmatch(r"/var/tmp/tickets-guest-list-visual\.[A-Za-z0-9]{8}", remote),
            "The VPS did not return a private staging directory.")
    try:
        for name in names:
            target = f"{remote}/{name}"
            command = shlex.join(["sudo", "-n", "sh", "-c", 'umask 077; cat > "$1"', "sh", target])
            with (stage / name).open("rb") as local:
                host_call(command, stdin=local, timeout=300)
        checksums = [f"{digest(stage / name)}  {remote}/{name}" for name in names]
        host_call("sudo -n sha256sum --check --status", data=("\n".join(checksums) + "\n").encode())
        args = ["--source", pins.SOURCE, "--expected", pins.BASE, "--run-id", str(browser_run), "--attempt", "1",
                "--archive", f"{remote}/{ARCHIVE}", "--provenance", f"{remote}/{PROOF}",
                "--archive-digest", archive_digest, "--provenance-digest", digest(stage / PROOF),
                "--audit-report", f"{remote}/{AUDIT}"]
        launcher = ["sudo", "-n", "python3", "-I", f"{remote}/{HOST}"]
        host_call(shlex.join([*launcher, "verify-guest-list-visual", *args]), timeout=300, step="Guest List preflight")
        require(approve_source(client, approval["pullRequest"]) == approval,
                "The exact owner approval changed after staging.")
        host_call(shlex.join([*launcher, "apply", *args]), timeout=1200, step="Guest List activation")
    finally:
        failed = sys.exc_info()[0] is not None
        cleanup = shlex.join(["sudo", "-n", "rm", "-f", *(f"{remote}/{name}" for name in names)])
        cleanup += " && " + shlex.join(["sudo", "-n", "rmdir", remote])
        try:
            host_call(cleanup, step="Guest List staging cleanup")
        except (OSError, ValueError, subprocess.SubprocessError):
            status = "Guest List release stopped" if failed else "Guest List activation returned success"
            print(f"{status}; private VPS staging cleanup failed at {remote}.", file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pr", required=True, type=collector.number)
    parser.add_argument("--browser-run", type=collector.number)
    parser.add_argument("--linux-run", type=collector.number)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check-review", action="store_true")
    mode.add_argument("--verify-only", action="store_true")
    mode.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if not args.check_review and (args.browser_run is None or args.linux_run is None):
        parser.error("--browser-run and --linux-run are required to verify or apply")
    os.umask(0o077)
    try:
        client = ReadOnlyGitHub()
        require(runtime.verify_repository(client)["id"] == REPO_ID, "Wrong Tickets repository.")
        if args.check_review:
            pr, _ = verify_approval(client, args.pr, merged=False)
            print(pr["head"]["sha"])
            return 0
        approval = approve_source(client, args.pr)
        with tempfile.TemporaryDirectory(prefix="tickets-guest-list-", dir=Path(tempfile.gettempdir()).resolve()) as tmp:
            stage = Path(tmp)
            candidate = browser_proof(client, stage / "browser", args.browser_run)
            artifact = runtime_artifact(client, args.linux_run)
            archive_digest, audit = unpack_runtime(client, stage, artifact)
            changed = collector.git(ROOT, "diff", "--no-renames", "--name-only", pins.BASE, pins.SOURCE)
            proof = dict(version=1, source=pins.SOURCE, expectedActive=pins.BASE, sourceTree=pins.TREE,
                         candidateTree=pins.TREE, candidateSha=pins.SOURCE, runtimeRun=str(args.linux_run),
                         runtimeAttempt=1, candidateRun=str(args.browser_run), candidateAttempt=1,
                         repository=runtime.REPOSITORY, ancestryVerified=True, migrations=[],
                         archiveSha256=archive_digest, dependencyAudit=audit, changedFiles=changed.decode().splitlines(),
                         candidateVerification=candidate, guestListVisualApproval=approval)
            reviewed_host = collector.control_blob(ROOT, approval["reviewedHead"], f"ops/vps/{HOST}")[1]
            (stage / HOST).write_bytes(reviewed_host)
            (stage / PROOF).write_bytes(runtime.canonical(proof))
            if args.apply:
                deploy(client, approval, stage, archive_digest, args.browser_run)
        print(f"Guest List visual release {'applied' if args.apply else 'verified without VPS access'}: {pins.SOURCE}")
        return 0
    except (KeyError, IndexError, OSError, RuntimeError, TypeError, ValueError, subprocess.SubprocessError,
            zipfile.BadZipFile) as error:
        message = error.args[0] if type(error) is ValueError else "Guest List release stopped; inspect private evidence."
        print(message, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
