"""Prepare the independently reviewed Seev cutover on Parrot. Never connects to Hermes."""
import argparse
import datetime as dt
import hashlib
import importlib.util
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

REPO = "bechirobob/tickets"
REPO_ID = 1330037012
BASE = "bbb8db82bd239f0000e8693499aa0f6cd2114247"
SOURCE = "1d30462070894e1363a15dca326808279933d781"
TREE = "57decf76bde4ed4203eb0645547edd5eafb1b87b"
CONTROL = "63d39a25a3c9134e307a75b4e9eb543d9513b0d9"
SNAPSHOT = "38da0d0f3c90e2e4d8224611c31dd509463f3a3d"
BRANCH = "release/tickets-seevplus-key-rotation-20261128"
CARRIER = "5d405c45b548467eeba8955f316dbc7f2c59fbf6"
CARRIER_BRANCH = "checks/seev-hermes-isolated-20261130"
PRODUCER = ".github/workflows/seev-hermes-isolated-checks.yml"
POLICY = ".github/seev-hermes/admit.py"
PR_BRANCH = "review/seev-hermes-one-release-20261130"
RUN = 46502501483
ARTIFACT = 15420056068
ZIP_SIZE = 62094824
ZIP_SHA = "17ccdc22a481683b1452c340d55d30ffd4b0769e7f354b6c1adb0a9b4f008913"
TAR_SHA = "0f3d522c4671390100f912a30c63b16232efc2e3ac14c4a06cb7ca402fc58dd9"
ARCHIVE = "tickets-vps-runtime.tar.gz"
APP = {"lib/seevplus.ts", "tests/seevplus.test.ts", "docs/runbooks/seevplus.md"}
CONTROLS = {"ops/vps/" + p for p in ("code-release.py", "test_code_release.py",
                                      "box_office_standby_boundary.py", "test_box_office_standby_boundary.py")}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def git(*args):
    return subprocess.check_output(["git", "--no-replace-objects", *args])


def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def source_checks(main):
    require(git("rev-parse", "HEAD^{tree}").decode().strip() == TREE and
            git("rev-parse", "HEAD").decode().strip() == SOURCE and
            not git("status", "--porcelain"), "Expected the clean, pinned release checkout")
    for ancestor, child in ((BASE, main), (BASE, CONTROL), (BASE, SNAPSHOT),
                            (SNAPSHOT, SOURCE), (CONTROL, SOURCE)):
        git("merge-base", "--is-ancestor", ancestor, child)
    for revision, allowed in ((CONTROL, CONTROLS), (SNAPSHOT, APP), (SOURCE, APP | CONTROLS)):
        paths = git("diff", "--name-only", "--no-renames", "-z", BASE, revision).decode().split("\0")
        require(set(paths[:-1]) == allowed and paths[-1] == "", "Release file inventory differs")
    for name in sorted(APP | CONTROLS):
        reviewed = CONTROL if name in CONTROLS else SNAPSHOT
        require(git("ls-tree", SOURCE, "--", name) == git("ls-tree", reviewed, "--", name)
                and git("ls-tree", SOURCE, "--", name).startswith(b"100644 blob "), "Overlay differs: " + name)
    require(git("rev-parse", CARRIER + ":" + PRODUCER).strip() == b"e78c7d85c997670b7a24bb0eb4b419a5a0d9f130",
            "Runtime producer workflow changed")


def independent_review(client, pr_id, main):
    pr = client.api(f"pulls/{pr_id}")
    head = pr["head"]["sha"]
    require(re.fullmatch(r"[a-f0-9]{40}", head) and pr["merged"] is True and
            pr["base"]["ref"] == "main" and pr["head"]["ref"] == PR_BRANCH and
            all(pr[k]["repo"]["id"] == REPO_ID for k in ("head", "base")), "Merged release-policy PR required")
    git("merge-base", "--is-ancestor", pr["merge_commit_sha"], main)
    raw = Path(__file__).read_bytes()
    for revision in (head, pr["merge_commit_sha"], main):
        require(git("show", revision + ":" + POLICY) == raw, "Executing policy differs from reviewed main")
    reviews = client.api(f"pulls/{pr_id}/reviews?per_page=100")
    require(len(reviews) < 100, "Review history exceeds bounded inventory")
    decisions = {}
    for item in sorted(reviews, key=lambda v: v["id"]):
        if item["state"] in {"APPROVED", "CHANGES_REQUESTED", "DISMISSED"}:
            decisions[item["user"]["login"]] = item
    require(all(v["state"] != "CHANGES_REQUESTED" for v in decisions.values()), "Changes requested")
    for login, item in decisions.items():
        if (item["state"] == "APPROVED" and item["commit_id"] == head and item["user"]["type"] == "User"
                and login != pr["user"]["login"] and re.fullmatch(r"[A-Za-z0-9-]+", login)):
            if client.api(f"collaborators/{login}/permission")["permission"] in {"admin", "write", "maintain"}:
                return head
    raise ValueError("Independent maintainer approval of the exact PR head is required")


def runtime_identity(client):
    run = client.api(f"actions/runs/{RUN}/attempts/1")
    require((run["id"], run["run_attempt"], run["path"], run["head_sha"], run["head_branch"], run["event"],
             run["status"], run["conclusion"]) == (RUN, 1, PRODUCER, CARRIER, CARRIER_BRANCH, "push",
                                                   "completed", "success")
            and all(run[k]["id"] == REPO_ID for k in ("repository", "head_repository")), "Runtime producer differs")
    inventory = client.api(f"actions/runs/{RUN}/attempts/1/jobs?per_page=100")
    jobs = inventory["jobs"]
    require(inventory["total_count"] == len(jobs) == 2 and
            {(j["name"], j["id"]) for j in jobs} == {("runtime", 142143959025), ("controls", 142143959595)}
            and all(j["run_id"] == RUN and j["head_sha"] == CARRIER and j["status"] == "completed"
                    and j["conclusion"] == "success" for j in jobs), "Runtime jobs differ")
    a = client.api(f"actions/artifacts/{ARTIFACT}")
    require((a["id"], a["name"], a["digest"], a["size_in_bytes"], a["expired"]) ==
            (ARTIFACT, "seev-hermes-1d304620", "sha256:" + ZIP_SHA, ZIP_SIZE, False)
            and dt.datetime.fromisoformat(a["expires_at"]) > dt.datetime.now(dt.timezone.utc)
            and (a["workflow_run"]["id"], a["workflow_run"]["head_sha"], a["workflow_run"]["repository_id"],
                 a["workflow_run"]["head_repository_id"]) == (RUN, CARRIER, REPO_ID, REPO_ID),
            "Runtime artifact is missing, expired or belongs to another producer")


def unpack_artifact(archive, stage):
    require(archive.stat().st_size == ZIP_SIZE and sha(archive) == ZIP_SHA, "Runtime ZIP differs")
    with zipfile.ZipFile(archive) as z:
        require(sorted(z.namelist()) == [ARCHIVE, ARCHIVE + ".sha256"] and
                z.read(ARCHIVE + ".sha256") == f"{TAR_SHA}  {ARCHIVE}\n".encode(), "Runtime checksum differs")
        with z.open(ARCHIVE) as src, (stage / ARCHIVE).open("xb") as dest:
            shutil.copyfileobj(src, dest)
    require(sha(stage / ARCHIVE) == TAR_SHA, "Runtime archive differs")


def module(path):
    spec = importlib.util.spec_from_file_location(path.stem.replace("-", "_"), path)
    obj = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(obj)
    return obj


def browser_proof(client, collector, verifier, operator, run_id, directory):
    path = collector.WORKFLOW
    for name in collector.CONTROL_PATHS:
        require(collector.control_blob(Path.cwd(), SOURCE, name) == collector.control_blob(Path.cwd(), BASE, name),
                "Candidate browser controls differ from the independently merged live baseline")
    blob, workflow = collector.control_blob(Path.cwd(), BASE, path)
    run, jobs = collector.authenticated_inventory(client, candidate=SOURCE, run_id=run_id, attempt=1)
    require(run["head_branch"] == BRANCH and run["event"] == "workflow_dispatch", "Wrong browser dispatch")
    expected = dict(repository=REPO, source_sha=SOURCE, source_tree=TREE, audit_trusted_base=BASE,
                    workflow_blob=blob, run_id=run_id, run_attempt=1, now=dt.datetime.now(dt.timezone.utc))
    verifier.verify_run_jobs(run, jobs, workflow, **expected)
    with collector.Directory(directory) as evidence:
        collector.stream_logs(client, evidence, jobs)
        logs, _ = collector.read_logs(evidence, jobs)
    artifact = verifier.producer_artifact_id(run, jobs, logs, workflow, **expected)
    proof = verifier.verify_evidence(run, jobs, client.api(f"actions/artifacts/{artifact}"), logs, workflow, **expected)
    operator.validate_parallel_proof(proof, repository=REPO, candidate=SOURCE, tree=TREE,
                                     run_id=str(run_id), attempt=1, baseline=BASE)
    return proof


def stage_on_hermes(stage, browser_run):
    # Fixed Tickets-only destination on a private root-owned tmpfs. No restart here.
    ssh = ["tailscale", "ssh", "root@hermes"]
    remote = subprocess.check_output(ssh + ["umask 077 && mktemp -d /run/tickets-seev-XXXXXXXXXX"],
                                     text=True, timeout=30).strip()
    require(re.fullmatch(r"/run/tickets-seev-[A-Za-z0-9]{10}", remote), "Unexpected private staging path")
    names = [ARCHIVE, "code-release.py", "inspect-mail-service-readonly.py", "npm-audit.json", "provenance.json"]
    checks = []
    for name in names:
        path = stage / name
        with path.open("rb") as data:
            subprocess.run(ssh + [f"umask 077 && cat > {remote}/{name}"], stdin=data, check=True, timeout=180)
        checks.append(f"{sha(path)}  {name}")
    verify = "cd " + remote + " && printf '%s\\n' " + shlex.join(checks) + " | sha256sum --check --status"
    subprocess.run(ssh + [verify], check=True, timeout=60)
    command = ["python3", "code-release.py", "apply", "--source", SOURCE, "--expected", BASE,
               "--run-id", str(browser_run), "--attempt", "1", "--archive", f"{remote}/{ARCHIVE}",
               "--provenance", f"{remote}/provenance.json", "--audit-report", f"{remote}/npm-audit.json",
               "--archive-digest", TAR_SHA, "--provenance-digest", sha(stage / "provenance.json")]
    print("In an interactive tailscale ssh root@hermes terminal, run:")
    print("test -t 0 && " + verify + " && " + shlex.join(command))
    print("Wait for the operator's hidden fresh-key prompt before using the provider control.")


def prepare(pr, browser_run, parent, stage_remote=False):
    os.umask(0o077)
    sys.dont_write_bytecode = True
    require(subprocess.check_output(["node", "-v"]).strip() == b"v24.22.1", "Use the shipping Node v24.22.1")
    root = Path(tempfile.mkdtemp(prefix="seev-admission-", dir=parent.resolve()))
    checkout = root / "source"
    subprocess.run(["git", "clone", "--quiet", "--no-checkout", "https://github.com/" + REPO + ".git",
                    str(checkout)], check=True)
    os.chdir(checkout)
    git("checkout", "--quiet", "--detach", SOURCE)
    source_checks("origin/main")
    ops = checkout / "ops/vps"
    transport = module(ops / "runtime_release.py")
    token = os.environ.get("GH_TOKEN") or subprocess.check_output(["gh", "auth", "token", "-h", "github.com"],
                                                                 text=True).strip()
    os.environ["GH_TOKEN"] = token
    client = transport.GitHub()
    del os.environ["GH_TOKEN"]
    require(transport.verify_repository(client)["id"] == REPO_ID, "Wrong Tickets repository")
    main = client.api("git/ref/heads/main")["object"]["sha"]
    require(git("rev-parse", "origin/main").decode().strip() == main, "Main moved during preparation")
    git("fetch", "--quiet", "--no-tags", "origin", f"refs/pull/{pr}/head")
    review = independent_review(client, pr, main)
    runtime_identity(client)
    operator = module(ops / "code-release.py")
    evidence = root / "browser"
    evidence.mkdir()
    browser = browser_proof(client, module(ops / "parallel_candidate_control.py"),
                            module(ops / "parallel_candidate.py"), operator, browser_run, evidence)
    stage = root / "private"
    stage.mkdir()
    archive = root / "runtime.zip"
    # gh follows GitHub's artifact redirect. Everything is pinned again before unpacking.
    with archive.open("xb") as out:
        subprocess.run(["gh", "api", "--hostname", "github.com", f"repos/{REPO}/actions/artifacts/{ARTIFACT}/zip"],
                       env=client.env, stdout=out, check=True, timeout=120,
                       preexec_fn=lambda: resource.setrlimit(resource.RLIMIT_FSIZE, (ZIP_SIZE, ZIP_SIZE)))
    unpack_artifact(archive, stage)
    audit = root / "audit"
    os.environ.update(BECORE_TRUSTED_BASE=BASE, BECORE_RELEASE_SHA=SOURCE,
                      RUNNER_TEMP=str(root), BECORE_AUDIT_DIRECTORY=str(audit))
    hook = checkout / "scripts/audit-release-dependencies.py"
    outputs = root / "audit-output"
    outputs.touch(mode=0o600)
    subprocess.run([sys.executable, "-I", hook, "--phase", "preinstall"], check=True,
                   env={**os.environ, "GITHUB_OUTPUT": str(outputs)})
    match = re.fullmatch(r"audit_receipt_sha256=([a-f0-9]{64})\n", outputs.read_text())
    require(match, "Missing private preinstall audit digest")
    os.environ["BECORE_PREINSTALL_RECEIPT_SHA256"] = match[1]
    subprocess.run(["npm", "ci", "--no-audit"], check=True)
    subprocess.run([sys.executable, "-I", hook, "--phase", "postinstall"], check=True)
    receipt = operator.verify_dependency_audit(audit, SOURCE)
    require(receipt["status"] == "clean", "This one-release rule requires a clean final dependency audit")
    operator.verify_changed_modes(BASE, SOURCE)
    changes = sorted(APP | CONTROLS)
    proof = dict(version=1, source=SOURCE, expectedActive=BASE, sourceTree=TREE, candidateTree=TREE,
                 candidateSha=SOURCE, runtimeRun=str(RUN), runtimeAttempt=1, candidateRun=str(browser_run),
                 candidateAttempt=1, repository=REPO, ancestryVerified=True, changedFiles=changes, migrations=[],
                 archiveSha256=TAR_SHA, candidateVerification=browser, dependencyAudit=receipt,
                 releaseTransport=dict(kind="seev-hermes-single-artifact", carrier=CARRIER, artifactId=ARTIFACT,
                                       zipSha256=ZIP_SHA, policyHead=review, policyPR=pr, policyMain=main))
    operator.verify_seev_rotation_host(BASE, changes, proof, enable_crypto=False, enable_first_host=False,
                                       recover_prepared=False)
    for name in ("code-release.py", "inspect-mail-service-readonly.py"):
        (stage / name).write_bytes(git("show", CONTROL + ":ops/vps/" + name))
    shutil.copyfile(audit / "npm-audit.json", stage / "npm-audit.json")
    require(git("status", "--porcelain") == b"", "Candidate checkout changed during final audit")
    (stage / "provenance.json").write_text(json.dumps(proof, sort_keys=True) + "\n")
    if stage_remote:
        current_main = client.api("git/ref/heads/main")["object"]["sha"]
        require(current_main == main and independent_review(client, pr, main) == review,
                "Policy changed during preparation")
        runtime_identity(client)
        stage_on_hermes(stage, browser_run)
    print(f"Reviewed private handoff: {stage}\nProvenance SHA-256: {sha(stage / 'provenance.json')}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--review-pr", type=int, required=True)
    parser.add_argument("--browser-run", type=int, required=True)
    parser.add_argument("--output-parent", type=Path, required=True)
    parser.add_argument("--stage", action="store_true", help="Transfer verified private inputs to Hermes")
    args = parser.parse_args()
    require(args.review_pr > 0 and args.browser_run > 0, "Positive review and browser run IDs required")
    prepare(args.review_pr, args.browser_run, args.output_parent, args.stage)
