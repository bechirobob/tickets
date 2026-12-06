#!/usr/bin/env python3
"""Admit the exact owner-reviewed, webhook-only Tickets VPS release."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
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

OPS = Path(__file__).resolve().parent
ROOT = OPS.parents[1]
sys.path.insert(0, str(OPS))

import parallel_candidate as verifier
import parallel_candidate_control as collector
import runtime_release as runtime

REPO_ID = 1330037012
OWNER = "bechirobob"
OWNER_ID = 85619137
REVIEW_BRANCH = "review/seev-webhook-evidence-fix"
CANDIDATE_BRANCH = "release/seev-webhook-only-runtime"
BASE = "78799f643909452de46b36fb3c0e3c4b8c730382"
SOURCE = "640fcaf4d02de26ad468b0f6366db3d632432f1b"
TREE = "bf15143364ff165b86697a00b7dcf084e84d8bc5"
LINUX_SHA = "09c4e6ce6b6f852b193362856a261da7d5ee0b9f"
LINUX_BRANCH = "checks/seev-webhook-only-linux"
LINUX_WORKFLOW = ".github/workflows/seev-webhook-only-linux.yml"
LINUX_RUN = 47666666140
BROWSER_RUN = 47666432922
ARTIFACT = "seev-webhook-only-linux-640fcaf4"
ARCHIVE = runtime.ARCHIVE
AUDIT = "npm-audit.json"
PROOF = "provenance.json"
HOST = "code-release.py"
SSH = ("ssh", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o",
       "UpdateHostKeys=no", "-o", "ConnectTimeout=8", "-o", "ClearAllForwardings=yes", "BenjiSSH")
CONTROLS = (
    "ops/vps/seev_webhook_release.py", "ops/vps/code-release.py",
    "ops/vps/parallel_candidate.py", "ops/vps/parallel_candidate_control.py",
    "ops/vps/runtime_release.py", "ops/vps/public_runtime_guard.py",
)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def github_time(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def verify_approval(client, number, *, merged):
    pr = client.api(f"pulls/{number}")
    head = collector.full_sha(pr["head"]["sha"])
    require(pr["number"] == number and pr["base"]["ref"] == "main"
            and pr["head"]["ref"] == REVIEW_BRANCH and pr["draft"] is False
            and pr["user"]["id"] != OWNER_ID
            and all(pr[side]["repo"]["id"] == REPO_ID for side in ("base", "head")),
            "Expected the separate webhook release approval PR against main.")
    if merged:
        require(pr["merged"] is True, "The approved release PR must first land on main.")
    else:
        require(pr["state"] == "open" and pr["merged"] is False, "The release PR is not open.")
    reviews = client.api(f"pulls/{number}/reviews?per_page=100")
    require(type(reviews) is list and len(reviews) < 100, "Review inventory is incomplete.")
    decisions = {}
    for review in sorted(reviews, key=lambda entry: entry["id"]):
        if review["state"] in {"APPROVED", "CHANGES_REQUESTED", "DISMISSED"}:
            decisions[review["user"]["id"]] = review
    decision = decisions.get(OWNER_ID, {})
    owner = decision.get("user", {})
    require(decision.get("state") == "APPROVED" and decision.get("commit_id") == head
            and decision.get("submitted_at") and decision.get("author_association") == "OWNER"
            and owner.get("login") == OWNER and owner.get("type") == "User",
            "Bob's formal approval of this exact PR revision is still required.")
    require(all(item["state"] != "CHANGES_REQUESTED" for item in decisions.values()),
            "The release PR still has a changes-requested review.")
    return pr, decision


def approve_source(client, number):
    pr, review = verify_approval(client, number, merged=True)
    head = pr["head"]["sha"]
    main = collector.full_sha(client.api("git/ref/heads/main")["object"]["sha"])
    merge = collector.full_sha(pr["merge_commit_sha"])
    require(github_time(review["submitted_at"]) <= github_time(pr["merged_at"]),
            "The exact release approval must precede the merge.")
    collector.git(ROOT, "merge-base", "--is-ancestor", merge, main)
    collector.git(ROOT, "merge-base", "--is-ancestor", BASE, main)
    for path in CONTROLS:
        reviewed = collector.control_blob(ROOT, head, path)
        require(reviewed == collector.control_blob(ROOT, merge, path)
                == collector.control_blob(ROOT, main, path)
                and reviewed[1] == (ROOT / path).read_bytes(),
                "A running release control differs from the reviewed main revision.")
    return {"pullRequest": number, "reviewedHead": head, "reviewer": OWNER, "mergeCommit": merge}


def browser_run_timestamps(client, run):
    created = verifier.timestamp(run["created_at"])
    started = verifier.timestamp(run["run_started_at"])
    if created <= started:
        return run

    # GitHub can create attempt 1 one second after the workflow itself started.
    # Use workflow creation only when both authenticated endpoint identities agree.
    workflow = client.api(f"actions/runs/{BROWSER_RUN}")
    endpoint_fields = {"created_at", "jobs_url", "logs_url"}
    require(run["run_attempt"] == 1 and created - started == 10**9
            and {key: value for key, value in workflow.items() if key not in endpoint_fields}
            == {key: value for key, value in run.items() if key not in endpoint_fields}
            and all(workflow[side]["id"] == REPO_ID for side in ("repository", "head_repository"))
            and verifier.timestamp(workflow["created_at"]) == started,
            "The workflow and first-attempt timestamps cannot be reconciled.")
    return workflow


def browser_proof(client, directory):
    require(collector.commit_tree(ROOT, SOURCE) == TREE, "Candidate tree differs.")
    collector.git(ROOT, "merge-base", "--is-ancestor", BASE, SOURCE)
    for path in collector.CONTROL_PATHS:
        require(collector.control_blob(ROOT, SOURCE, path) == collector.control_blob(ROOT, BASE, path),
                "Candidate browser controls differ from the live baseline.")
    blob, workflow = collector.control_blob(ROOT, BASE, collector.WORKFLOW)
    run, jobs = collector.authenticated_inventory(client, candidate=SOURCE, run_id=BROWSER_RUN, attempt=1)
    require(run["head_branch"] == CANDIDATE_BRANCH and run["event"] == "workflow_dispatch",
            "Wrong canonical browser dispatch.")
    run = browser_run_timestamps(client, run)
    expected = dict(repository=runtime.REPOSITORY, source_sha=SOURCE, source_tree=TREE, audit_trusted_base=BASE,
                    workflow_blob=blob, run_id=BROWSER_RUN, run_attempt=1, now=datetime.now(timezone.utc))
    verifier.verify_run_jobs(run, jobs, workflow, **expected)
    directory.mkdir(mode=0o700)
    with collector.Directory(directory) as evidence:
        for job in jobs:
            identifier = collector.number(job["id"])
            name = f"job-{identifier}.log"
            evidence.check()
            # This directory is private and anchored by Directory. Use a real
            # path for the streaming client; macOS does not have /proc/self/fd.
            client.stream(f"actions/jobs/{identifier}/logs", directory / name, max_size=collector.MAX_LOG)
            evidence.read(name, collector.MAX_LOG)
        logs, _ = collector.read_logs(evidence, jobs)
    artifact = verifier.producer_artifact_id(run, jobs, logs, workflow, **expected)
    return verifier.verify_evidence(run, jobs, client.api(f"actions/artifacts/{artifact}"), logs, workflow, **expected)


def runtime_artifact(client):
    run = client.api(f"actions/runs/{LINUX_RUN}/attempts/1")
    require((run["id"], run["run_attempt"], run["path"], run["head_sha"], run["head_branch"], run["event"],
             run["status"], run["conclusion"]) ==
            (LINUX_RUN, 1, LINUX_WORKFLOW, LINUX_SHA, LINUX_BRANCH, "push", "completed", "success")
            and all(run[key]["id"] == REPO_ID for key in ("repository", "head_repository")),
            "Exact Linux producer has not succeeded.")
    jobs = client.api(f"actions/runs/{LINUX_RUN}/attempts/1/jobs?per_page=100")
    require(jobs["total_count"] == len(jobs["jobs"]) == 1, "Expected one native runtime producer job.")
    job = jobs["jobs"][0]
    require((job["name"], job["run_id"], job["head_sha"], job["status"], job["conclusion"])
            == ("runtime", LINUX_RUN, LINUX_SHA, "completed", "success"), "Native runtime job differs.")
    artifacts = client.api(f"actions/runs/{LINUX_RUN}/artifacts?per_page=100")
    require(artifacts["total_count"] == len(artifacts["artifacts"]) == 1, "Expected one native runtime artifact.")
    artifact = artifacts["artifacts"][0]
    identity = artifact["workflow_run"]
    require(artifact["name"] == ARTIFACT and artifact["expired"] is False
            and github_time(artifact["expires_at"]) > datetime.now(timezone.utc)
            and re.fullmatch(r"sha256:[a-f0-9]{64}", artifact["digest"])
            and type(artifact["size_in_bytes"]) is int and 0 < artifact["size_in_bytes"] <= 256 * 1024 ** 2
            and (identity["id"], identity["repository_id"], identity["head_repository_id"],
                 identity["head_branch"], identity["head_sha"]) ==
                (LINUX_RUN, REPO_ID, REPO_ID, LINUX_BRANCH, LINUX_SHA), "Runtime artifact identity differs.")
    return artifact


def digest(path):
    checksum = hashlib.sha256()
    with path.open("rb") as stream:
        for data in iter(lambda: stream.read(1024 ** 2), b""):
            checksum.update(data)
    return checksum.hexdigest()


def unpack_runtime(client, stage):
    artifact = runtime_artifact(client)
    size = artifact["size_in_bytes"]
    bundle = stage / "runtime.zip"
    endpoint = f"repos/{runtime.REPOSITORY}/actions/artifacts/{runtime.number(artifact['id'])}/zip"
    with bundle.open("xb") as output:
        subprocess.run(["gh", "api", "--hostname", "github.com", endpoint], env=client.env,
                       stdout=output, stderr=subprocess.DEVNULL, check=True, timeout=180,
                       preexec_fn=lambda: resource.setrlimit(resource.RLIMIT_FSIZE, (size, size)))
    require(bundle.stat().st_size == size and "sha256:" + digest(bundle) == artifact["digest"],
            "Runtime ZIP bytes differ from GitHub metadata.")
    limits = {ARCHIVE: 256 * 1024 ** 2, runtime.CHECKSUM: 128, AUDIT: 8 * 1024 ** 2}
    with zipfile.ZipFile(bundle) as archive:
        require(sorted(archive.namelist()) == sorted(limits), "Unexpected runtime ZIP files.")
        for name, limit in limits.items():
            require(0 < archive.getinfo(name).file_size <= limit, "Unexpected runtime ZIP entry size.")
            with archive.open(name) as source, (stage / name).open("xb") as target:
                shutil.copyfileobj(source, target)
    archive_digest = digest(stage / ARCHIVE)
    require((stage / runtime.CHECKSUM).read_bytes() == f"{archive_digest}  {ARCHIVE}\n".encode(),
            "Native runtime checksum differs.")
    report = runtime.strict_json((stage / AUDIT).read_bytes())
    counts = report["metadata"]["vulnerabilities"]
    require(counts == dict(info=0, low=0, moderate=0, high=0, critical=0, total=0)
            and report["vulnerabilities"] == {}, "The locked production dependency audit did not pass.")
    return archive_digest, dict(reportSha256=digest(stage / AUDIT), status="clean", npmExitCode=0,
                                size=(stage / AUDIT).stat().st_size)


def dotenv_key(path):
    # Parse one literal value without sourcing unrelated assignments or shell code.
    name = rb"[ \t]*(?:export[ \t]+)?SEEV_WEBHOOK_SECRET[ \t]*="
    value = rb"""[ \t]*(?:([A-Za-z0-9_-]{43})|'([A-Za-z0-9_-]{43})'|"([A-Za-z0-9_-]{43})")[ \t]*(?:\#[^\r\n]*)?"""
    with path.open("rb") as handle:
        text = handle.read(4 * 1024 ** 2 + 1)
    require(len(text) <= 4 * 1024 ** 2, "The existing .env was too large to read safely.")
    assignments = [line for line in text.splitlines() if re.match(name, line)]
    require(len(assignments) == 1, "Expected one SEEV_WEBHOOK_SECRET assignment in the existing .env.")
    match = re.fullmatch(name + value, assignments[0])
    require(match, "The existing webhook key is not in the expected production format.")
    return next(group for group in match.groups() if group is not None) + b"\n"


def host_call(command, *, stdin=None, data=None, timeout=90, step="staging"):
    result = subprocess.run([*SSH, command], stdin=subprocess.DEVNULL if stdin is None and data is None else stdin,
                            input=data, capture_output=True, timeout=timeout, check=False)
    require(result.returncode == 0, f"The VPS rejected {step}; inspect its private deployment evidence.")
    return result.stdout


def deploy(client, approval, stage, archive_digest, env_file):
    names = (HOST, ARCHIVE, AUDIT, PROOF)
    remote = host_call("sudo -n mktemp -d /var/tmp/tickets-webhook-release.XXXXXXXX").decode().strip()
    require(re.fullmatch(r"/var/tmp/tickets-webhook-release\.[A-Za-z0-9]{8}", remote),
            "The VPS did not return a private staging directory.")
    try:
        for name in names:
            command = ["sudo", "-n", "sh", "-c", 'umask 077; cat > "$1"', "sh", f"{remote}/{name}"]
            with (stage / name).open("rb") as local:
                host_call(shlex.join(command), stdin=local, timeout=300)
        checksums = [f"{digest(stage / name)}  {remote}/{name}" for name in names]
        host_call(shlex.join(["sudo", "-n", "sha256sum", "--check", "--status"]),
                  data=("\n".join(checksums) + "\n").encode())
        args = ["--source", SOURCE, "--expected", BASE, "--run-id", str(BROWSER_RUN), "--attempt", "1",
                "--archive", f"{remote}/{ARCHIVE}", "--provenance", f"{remote}/{PROOF}",
                "--archive-digest", archive_digest, "--provenance-digest", digest(stage / PROOF),
                "--audit-report", f"{remote}/{AUDIT}"]
        launcher = ["sudo", "-n", "python3", "-I", f"{remote}/{HOST}"]
        host_call(shlex.join(launcher + ["verify-seev-webhook", *args]), timeout=300, step="webhook preflight")
        require(approve_source(client, approval["pullRequest"]) == approval,
                "The exact owner approval changed after staging.")
        host_call(shlex.join(launcher + ["apply-seev-webhook", *args]), data=dotenv_key(env_file),
                  timeout=1200, step="webhook activation")
    finally:
        host_call(shlex.join(["sudo", "-n", "rm", "-f", *(f"{remote}/{name}" for name in names)])
                  + " && " + shlex.join(["sudo", "-n", "rmdir", remote]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pr", type=runtime.number, required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check-review", action="store_true")
    mode.add_argument("--apply", metavar="ENV_FILE", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        token = os.environ.pop("GH_TOKEN", None) or subprocess.check_output(
            ["gh", "auth", "token", "-h", "github.com"], stderr=subprocess.DEVNULL, timeout=30).decode().strip()
        os.environ["GH_TOKEN"] = token
        try:
            client = runtime.GitHub()
        finally:
            del os.environ["GH_TOKEN"]
        require(runtime.verify_repository(client)["id"] == REPO_ID, "Wrong Tickets repository.")
        if args.check_review:
            pr, _ = verify_approval(client, args.pr, merged=False)
            print(pr["head"]["sha"])
            return 0
        approval = approve_source(client, args.pr)
        with tempfile.TemporaryDirectory(prefix="tickets-webhook-", dir=Path(tempfile.gettempdir()).resolve()) as tmp:
            stage = Path(tmp)
            archive_digest, audit = unpack_runtime(client, stage)
            proof = dict(version=1, source=SOURCE, expectedActive=BASE, sourceTree=TREE, candidateTree=TREE,
                         candidateSha=SOURCE, runtimeRun=str(LINUX_RUN), runtimeAttempt=1,
                         candidateRun=str(BROWSER_RUN), candidateAttempt=1, repository=runtime.REPOSITORY,
                         ancestryVerified=True, migrations=[], archiveSha256=archive_digest, dependencyAudit=audit,
                         changedFiles=collector.git(ROOT, "diff", "--no-renames", "--name-only",
                                                     BASE, SOURCE).decode().splitlines(),
                         candidateVerification=browser_proof(client, stage / "browser"),
                         seevWebhookApproval=approval)
            (stage / HOST).write_bytes((OPS / HOST).read_bytes())
            (stage / PROOF).write_text(json.dumps(proof, sort_keys=True) + "\n")
            deploy(client, approval, stage, archive_digest, args.apply)
        print(f"Approved webhook-only runtime applied: {SOURCE}")
        return 0
    except (KeyError, OSError, RuntimeError, ValueError, subprocess.SubprocessError, zipfile.BadZipFile) as error:
        # Exception chains, subprocess streams and dotenv input are never emitted.
        message = error.args[0] if type(error) is ValueError else "Webhook release stopped; inspect private evidence."
        print(message, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
