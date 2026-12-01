#!/usr/bin/env python3
"""Run the approved Shuko release from Parrot using its existing gh session."""

import argparse
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import time
from urllib.parse import urlencode

REPO = "bechirobob/tickets"
REPO_ID = 1330037012
OWNER = "bechirobob"
PR = 458
BRANCH = "release/tickets-shuko-visual-20261201"
CANDIDATE = "e42f6f804179a4fc2b25ca51440780d1fdd14f25"
TREE = "5eca8f0bf4dd03e63b4e8e63be5be4ce2f6538c7"
CONTROL = "1c3e06a1fac7c822f2014d26425fac6e3dc7576e"
EXPECTED_ACTIVE = "a8e8ddfa76cb5ba85c96012d047315d057465fae"
CANDIDATE_WORKFLOW = "candidate-parallel-checks.yml"
RUNTIME_WORKFLOW = "vps-runtime.yml"
RELEASE_WORKFLOW = "tickets-code-release.yml"
CANDIDATE_BLOB = "940e94dc091851d70818c162ac7d47d8de8dbfe9"
VERIFIER_BLOB = "fc846d2f874baff7f92f1e3c5a3faa92c6f75353"
RUNTIME_BLOB = "5451d4327770551a8c02d71dd4ecd4fcef5c7da0"
RELEASE_BLOB = "f7877dec7c650e4a14600c3c24347444e38aefed"
VERIFIER = "ops/vps/parallel_candidate.py"
DATA_OPERATOR = "ops/vps/shuko_checkout_terms.py"
DATA_REVISION = "dd28b33742d239191be81eb109fcffb900a41d9a"
DATA_DIGEST = "8bb4edcb26ab3a88143f52b4f6eed6084e45d6a50ebb572cc4de157095117e51"
ACTIVATE_STEP = "Apply reversible Tickets-only code transaction"
PROVENANCE_STEP = "Reconfirm exact CI attempts immediately before the host transaction"
TIMEOUT = 60 * 60


class ReleaseError(RuntimeError):
    pass


class DispatchRejected(ReleaseError):
    pass


def require(condition, message):
    if not condition:
        raise ReleaseError(message)


def progress(message):
    print(message, flush=True)


def workflow_path(workflow):
    return f".github/workflows/{workflow}"


def gh(*args, timeout=120):
    env = dict(os.environ, GH_PROMPT_DISABLED="1", GH_PAGER="cat", NO_COLOR="1")
    env.pop("GH_DEBUG", None)
    try:
        result = subprocess.run(
            ["gh", *args], env=env, capture_output=True, timeout=timeout, check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ReleaseError(f"GitHub CLI unavailable or timed out during {args[0]}.") from exc
    if result.returncode and args[:2] == ("workflow", "run"):
        endpoint = rb"https://api\.github\.com/repos/bechirobob/tickets/actions/workflows/[^/\s]+/dispatches"
        for line in result.stderr.splitlines():
            if re.search(rb"HTTP (401|403)(?:[^0-9]|$)", line) and re.search(endpoint, line):
                raise DispatchRejected("GitHub explicitly denied the workflow dispatch. Check Parrot's gh authorization.")
    require(result.returncode == 0, f"GitHub CLI {args[0]} failed (exit {result.returncode}).")
    return result.stdout


def api(endpoint, *, repo=True, raw=False):
    if repo:
        endpoint = f"repos/{REPO}/{endpoint}".rstrip("/")
    accept = "application/vnd.github.raw+json" if "/contents/" in endpoint else "application/vnd.github+json"
    timeout = 240 if endpoint.endswith("/logs") else 120
    result = gh("api", "--hostname", "github.com", "--method", "GET", "-H", f"Accept: {accept}", endpoint,
                timeout=timeout)
    return result if raw else json.loads(result)


def blob(path, revision, expected):
    raw = api(f"contents/{path}?ref={revision}", raw=True)
    git_blob = b"blob " + str(len(raw)).encode("ascii") + b"\0" + raw
    require(hashlib.sha1(git_blob).hexdigest() == expected, f"Reviewed file differs at {path}.")
    return raw


def ref(branch):
    response = api(f"git/ref/heads/{branch}")
    require(response["ref"] == f"refs/heads/{branch}" and response["object"]["type"] == "commit",
            "Unexpected branch ref.")
    return response["object"]["sha"]


def review():
    pr = api(f"pulls/{PR}")
    require(
        pr["number"] == PR
        and pr["head"]["ref"] == BRANCH
        and pr["head"]["sha"] == CANDIDATE
        and pr["head"]["repo"]["id"] == pr["base"]["repo"]["id"] == REPO_ID
        and pr["base"]["ref"] == "main",
        "PR #458 no longer points to the exact reviewed branch and candidate.",
    )
    require(pr["state"] == "open" or pr["merged"] is True, "PR #458 closed without merging.")
    return pr


def reviewed_merge(pr):
    if not pr["merged"]:
        require(ref("main") == CONTROL, "Main moved before the reviewed PR merge.")
        return None
    source = pr["merge_commit_sha"]
    require(re.fullmatch(r"[a-f0-9]{40}", source or ""), "PR #458 has no valid merge SHA.")
    merge = api(f"git/commits/{source}")
    require(
        merge["sha"] == source and merge["tree"]["sha"] == TREE
        and [parent["sha"] for parent in merge["parents"]] == [CONTROL, CANDIDATE]
        and ref("main") == source,
        "Main is not the reviewed PR merge with the exact tree and ordered parents.",
    )
    return source


def run_matches(run, workflow, branch, event, source):
    return (
        run["path"] == workflow_path(workflow) and run["head_branch"] == branch
        and run["event"] == event and run["head_sha"] == source
        and run["repository"]["id"] == run["head_repository"]["id"] == REPO_ID
        and (event == "push" or run["actor"]["login"] == OWNER)
    )


def find_run(workflow, branch, event, source):
    query = urlencode({"branch": branch, "event": event, "head_sha": source, "per_page": 100})
    page = api(f"actions/runs?{query}")
    require(page["total_count"] == len(page["workflow_runs"]), "Unexpected number of workflow runs.")
    runs = [run for run in page["workflow_runs"]
            if run["path"] == workflow_path(workflow)]
    require(len(runs) <= 1, f"More than one exact {workflow} run. Review the Actions page.")
    if not runs:
        return None
    run = runs[0]
    require(run_matches(run, workflow, branch, event, source) and run["run_attempt"] == 1,
            f"The {workflow} run does not match the approved first attempt.")
    require(type(run["id"]) is int and run["id"] > 0, "Invalid workflow run ID.")
    return run


def wait_for(description, operation):
    deadline = time.monotonic() + TIMEOUT
    progress(description)
    while time.monotonic() < deadline:
        result = operation()
        if result is not None:
            return result
        time.sleep(15)
    raise ReleaseError("Waited one hour. Run the same command to resume monitoring.")


def request_once(state, workflow, branch, source, inputs):
    marker = state / f"{workflow}-{source}.requested"
    if marker.exists():
        progress(f"A {workflow} request was already recorded. Looking up its run.")
        return
    # Persist before submitting. Losing the CLI response must never send twice.
    with marker.open("x", encoding="ascii") as request:
        request.write(json.dumps(inputs, sort_keys=True) + "\n")
        request.flush()
        os.fsync(request.fileno())
    sync_directory(state)
    fields = [arg for key, val in inputs.items() for arg in ("-f", f"{key}={val}")]
    progress(f"Requesting {workflow} on {branch}.")
    try:
        gh("workflow", "run", workflow, "--repo", REPO, "--ref", branch, *fields)
    except DispatchRejected:
        marker.unlink()
        sync_directory(state)
        raise
    except ReleaseError as exc:
        raise ReleaseError(f"{exc} A request may have reached GitHub. Repeat the command to look it up.") from exc


def sync_directory(path):
    directory = os.open(path, os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def finished_run(workflow, branch, event, source, *, allow_failure=False):
    last_status = None

    def observe():
        nonlocal last_status
        run = find_run(workflow, branch, event, source)
        if run is None:
            return None
        status = run["status"]
        if status != last_status:
            progress(f"{workflow} is {status} at https://github.com/{REPO}/actions/runs/{run['id']}")
            last_status = status
        if status != "completed":
            return None
        require(allow_failure or run["conclusion"] == "success",
                f"{workflow} finished with conclusion {run['conclusion']}.")
        attempt = api(f"actions/runs/{run['id']}/attempts/1")
        require(attempt["id"] == run["id"] and attempt["run_attempt"] == 1
                and attempt["status"] == "completed" and attempt["conclusion"] == run["conclusion"]
                and run_matches(attempt, workflow, branch, event, source),
                "Exact successful workflow attempt could not be confirmed.")
        return attempt

    return wait_for(f"Waiting for {workflow}.", observe)


def run_jobs(run):
    jobs = api(f"actions/runs/{run['id']}/attempts/1/jobs?per_page=100")
    require(jobs["total_count"] == len(jobs["jobs"]), "Unexpected number of workflow jobs.")
    require(all(job["run_id"] == run["id"] and job["run_attempt"] == 1
                and job["head_sha"] == run["head_sha"] for job in jobs["jobs"]),
            "A workflow job does not belong to the exact attempt.")
    return jobs["jobs"]


def job_log(job):
    require(type(job["id"]) is int and job["id"] > 0, "Invalid workflow job ID.")
    return api(f"actions/jobs/{job['id']}/logs", raw=True)


def confirm_candidate(run, workflow_bytes, verifier_bytes):
    verifier = {"__name__": "verified_parallel_candidate", "__file__": VERIFIER}
    exec(compile(verifier_bytes, VERIFIER, "exec"), verifier)
    jobs = run_jobs(run)
    progress("Reading authenticated build and browser job logs.")
    logs = {job["id"]: job_log(job) for job in jobs}
    expected = dict(
        repository=REPO, source_sha=CANDIDATE, source_tree=TREE, audit_trusted_base=CONTROL,
        workflow_blob=CANDIDATE_BLOB, run_id=run["id"], run_attempt=1, now=datetime.now(timezone.utc),
    )
    artifact = verifier["producer_artifact_id"](run, jobs, logs, workflow_bytes, **expected)
    verifier["verify_evidence"](run, jobs, api(f"actions/artifacts/{artifact}"), logs, workflow_bytes, **expected)
    progress(f"Candidate verified in all three browsers. Build artifact {artifact} matches the receipts.")


def successful_step(jobs, job_name, step_name):
    selected = [job for job in jobs if job["name"] == job_name]
    require(len(selected) == 1 and selected[0]["status"] == "completed"
            and selected[0]["conclusion"] == "success", f"Required job {job_name} did not succeed.")
    steps = [step for step in selected[0]["steps"] if step["name"] == step_name]
    require(len(steps) == 1 and steps[0]["status"] == "completed"
            and steps[0]["conclusion"] == "success", f"Required step {step_name} did not succeed.")


def merge_after_candidate():
    pr = review()
    source = reviewed_merge(pr)
    if source:
        return source
    require(pr["base"]["sha"] == CONTROL and ref(BRANCH) == CANDIDATE, "PR base or candidate moved before merging.")
    planned = pr["merge_commit_sha"]
    require(re.fullmatch(r"[a-f0-9]{40}", planned or ""), "GitHub has no reviewed PR merge preview yet.")
    preview = api(f"git/commits/{planned}")
    require(preview["tree"]["sha"] == TREE and [parent["sha"] for parent in preview["parents"]] == [CONTROL, CANDIDATE],
            "GitHub's PR merge preview differs from the reviewed tree or parents.")
    require(ref("main") == CONTROL, "Main moved before merging PR #458.")
    progress("Merging approved PR #458 with its exact reviewed head.")
    try:
        gh("pr", "merge", str(PR), "--repo", REPO, "--merge", "--match-head-commit", CANDIDATE)
    except ReleaseError:
        source = reviewed_merge(review())
        if source:
            return source
        raise
    return wait_for("Waiting for the reviewed PR merge to reach main.", lambda: reviewed_merge(review()))


def confirm_release_inputs(jobs, source, runtime_run, candidate_run):
    release_job = next(job for job in jobs if job["name"] == "release")
    log = re.sub(rb"\x1b\[[0-9;]*m", b"", job_log(release_job))
    expected = {
        "SOURCE_SHA": source, "OPERATOR_SHA": CONTROL, "EXPECTED_ACTIVE": EXPECTED_ACTIVE,
        "RUNTIME_RUN": runtime_run["id"], "CANDIDATE_RUN": candidate_run["id"], "CANDIDATE_MODE": "parallel-v1",
        "VERIFY_ONLY": "false", "INSPECT_MODE": "false", "ENABLE_CRYPTO": "false", "ENABLE_FIRST_HOST": "false",
    }
    for name, value in expected.items():
        label = re.escape(name.encode("ascii"))
        rows = re.findall(rb"^\d{4}-\d{2}-\d{2}T[0-9:.]+Z[ \t]+" + label + rb":[ \t]*([^\r\n]+)", log, re.M)
        require(rows and {value_found.strip() for value_found in rows} == {str(value).encode("ascii")},
                f"The production workflow log lacks the exact {name} value.")


def update_checkout_terms(source):
    require(re.fullmatch(r"[a-f0-9]{40}", source), "Invalid deployed revision.")
    operator = api(f"contents/{DATA_OPERATOR}?ref={DATA_REVISION}", raw=True)
    require(hashlib.sha256(operator).hexdigest() == DATA_DIGEST, "Reviewed checkout operator digest differs.")
    progress("Applying and verifying the approved Shuko checkout terms on Hermes.")
    result = subprocess.run(
        ["tailscale", "ssh", "root@hermes", f"python3 -IB - --revision {source}"],
        input=operator, check=False, timeout=180,
    )
    require(result.returncode == 0, "Hermes checkout terms did not complete. Repeat the command to verify or resume.")


def release(state):
    require(api("user", repo=False)["login"] == OWNER, "Parrot's gh session must use the repository owner.")
    repo = api("")
    require(repo["id"] == REPO_ID and repo["full_name"] == REPO, "Repository identity differs.")
    pr = review()
    source = reviewed_merge(pr)
    candidate = api(f"git/commits/{CANDIDATE}")
    require(candidate["sha"] == CANDIDATE and candidate["tree"]["sha"] == TREE
            and CONTROL in [parent["sha"] for parent in candidate["parents"]],
            "Candidate tree or reviewed control parent differs.")
    workflow_bytes = blob(workflow_path(CANDIDATE_WORKFLOW), CANDIDATE, CANDIDATE_BLOB)
    verifier_bytes = blob(VERIFIER, CONTROL, VERIFIER_BLOB)
    if not source and not find_run(CANDIDATE_WORKFLOW, BRANCH, "workflow_dispatch", CANDIDATE):
        require(ref(BRANCH) == CANDIDATE and not review()["merged"] and ref("main") == CONTROL,
                "Candidate or main moved before the browser workflow request.")
        request_once(state, CANDIDATE_WORKFLOW, BRANCH, CANDIDATE, {
            "expected_source": CANDIDATE, "trusted_base": CONTROL,
        })

    candidate_run = finished_run(CANDIDATE_WORKFLOW, BRANCH, "workflow_dispatch", CANDIDATE)
    existing_release = source and find_run(RELEASE_WORKFLOW, "main", "workflow_dispatch", source)
    if existing_release:
        # The canonical release rechecks fresh candidate evidence before activation.
        # Reuse only that exact run's verified transaction, even after browser artifact expiry.
        progress("An exact release run already exists. Checking its recorded provenance and result.")
    else:
        confirm_candidate(candidate_run, workflow_bytes, verifier_bytes)
    source = source or merge_after_candidate()
    progress(f"Reviewed PR #458 merged to main at {source}.")
    blob(workflow_path(RUNTIME_WORKFLOW), source, RUNTIME_BLOB)
    blob(workflow_path(RELEASE_WORKFLOW), source, RELEASE_BLOB)
    runtime_run = finished_run(RUNTIME_WORKFLOW, "main", "push", source)
    runtime_jobs = run_jobs(runtime_run)
    successful_step(runtime_jobs, "verify", "Publish verified public runtime release")
    successful_step(runtime_jobs, "handoff", "Inspect current data and private connection readiness")
    progress("Main runtime artifact and VPS handoff passed.")

    if not existing_release and not find_run(RELEASE_WORKFLOW, "main", "workflow_dispatch", source):
        require(reviewed_merge(review()) == source, "Main moved before the deployment request.")
        request_once(state, RELEASE_WORKFLOW, "main", source, {
            "trusted_base": CONTROL, "source_sha": source, "runtime_run": runtime_run["id"],
            "candidate_run": candidate_run["id"], "expected_active": EXPECTED_ACTIVE, "candidate_mode": "parallel-v1",
        })
    release_run = finished_run(RELEASE_WORKFLOW, "main", "workflow_dispatch", source, allow_failure=True)
    release_jobs = run_jobs(release_run)
    successful_step(release_jobs, "release", PROVENANCE_STEP)
    successful_step(release_jobs, "release", ACTIVATE_STEP)
    confirm_release_inputs(release_jobs, source, runtime_run, candidate_run)
    progress(f"Hermes code activation passed at {source}. Release run {release_run['id']}.")
    require(release_run["conclusion"] == "success",
            "Code activated, but a subsequent release check failed. Stopped before checkout terms.")
    update_checkout_terms(source)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state-dir", type=Path, required=True,
                        help="Private Parrot directory. Reuse it if the command is interrupted.")
    args = parser.parse_args()
    try:
        os.umask(0o077)
        args.state_dir.mkdir(mode=0o700, exist_ok=True)
        info = args.state_dir.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and info.st_mode & 0o077 == 0,
                "Use a private state directory owned by your Parrot account.")
        with os.fdopen(os.open(args.state_dir / "lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            release(args.state_dir)
    except KeyboardInterrupt:
        progress("Monitoring stopped. Run the same command to resume.")
        return 130
    except (ReleaseError, ValueError, KeyError, TypeError, OSError, subprocess.TimeoutExpired) as exc:
        if isinstance(exc, (ReleaseError, ValueError)):
            progress(str(exc))
        else:
            progress(f"Stopped on unexpected {type(exc).__name__}. No automatic retry was sent.")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
