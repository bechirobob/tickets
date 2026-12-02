"""One-release stage receipt, emitted after the canonical verify-ci recheck.

The consumer takes independently selected review pins and a repository-scoped
read-only GitHub client (runtime_release.GitHub's api and command methods).
A receipt entered by an operator or obtained from the staging directory cannot
authenticate itself. Exporting the receipt does not grant release admission.
"""
from datetime import datetime, timezone
import hashlib
import io
import json
from pathlib import Path
import re
import zipfile

REPOSITORY = "bechirobob/tickets"
RELEASE = ".github/workflows/tickets-code-release.yml"
RUNTIME = ".github/workflows/vps-runtime.yml"
BROWSERS = ".github/workflows/candidate-parallel-checks.yml"
BRANCH = "release/seev-hermes-verifier-20261201"
TREE = "1d9db673f0c07b09884ec58e20dd5651dbd55c45"
CONTROL_TREE = "342e4b94974fcdf632d5e929259a07ef00522ee1"
ACTIVE = "78799f643909452de46b36fb3c0e3c4b8c730382"
ARCHIVE = "tickets-vps-runtime.tar.gz"
OPERATOR_BLOBS = {
    "code-release.py": "e6c128d97251c0d4db3bc5ba7043dc074777d8e8",
    "inspect-mail-service-readonly.py": "819baa97ef82c687c52ed288daf49db6486f0a21",
}
FILES = frozenset({ARCHIVE, "npm-audit.json", "provenance.json", *OPERATOR_BLOBS})
RECEIPT_FILE = "stage-receipt.json"
PUBLISH_STEP = "Publish exact Seev staging receipt"
HEX40 = re.compile(r"[a-f0-9]{40}")
HEX64 = re.compile(r"[a-f0-9]{64}")


class EvidenceError(ValueError):
    pass


def require(value, message):
    if not value:
        raise EvidenceError(message)


def pairs(entries):
    result = dict(entries)
    require(len(result) == len(entries), "Duplicate JSON field")
    return result


def positive(value):
    return type(value) is int and 0 < value < 10**20


def pins(expected):
    hashes = {"source", "tree", "operator", "active", "candidate", "workflow_sha", "workflow_blob"}
    numbers = {"runtime_run", "runtime_attempt", "candidate_run", "candidate_attempt"}
    require(type(expected) is dict and set(expected) == hashes | numbers, "Incomplete independent release pins")
    require(all(isinstance(expected[k], str) and HEX40.fullmatch(expected[k]) for k in hashes)
            and all(positive(expected[k]) for k in numbers), "Invalid immutable release pins")
    require(expected["tree"] == TREE and expected["active"] == ACTIVE
            and expected["operator"] not in (expected["source"], expected["candidate"])
            and expected["runtime_run"] != expected["candidate_run"], "Unexpected Seev release family")


def export_receipt(files, expected, dispatch):
    """Read the five verified files from a trusted runner after its final verify-ci."""
    pins(expected)
    require(set(files) == FILES, "Incomplete five-file staging package")
    exact_dispatch = {"repository": REPOSITORY, "workflow_sha": expected["workflow_sha"],
                      "event": "workflow_dispatch", "ref": "refs/heads/main", "verify_only": True,
                      "candidate_mode": "parallel-v1", "enable_crypto": False,
                      "enable_first_host": False, "inspect_failed_release": False, "recover_prepared": ""}
    require(set(dispatch) == set(exact_dispatch) | {"run", "attempt"}
            and all(type(dispatch[k]) is type(v) and dispatch[k] == v for k, v in exact_dispatch.items())
            and positive(dispatch["run"]) and positive(dispatch["attempt"]), "Expected canonical verify-only dispatch")
    files = {name: Path(path) for name, path in files.items()}
    digests = {}
    for name, path in files.items():
        require(path.is_file() and not path.is_symlink(), "Invalid verified staging input")
        if name in OPERATOR_BLOBS or name == "provenance.json":
            raw = path.read_bytes()
            digests[name] = hashlib.sha256(raw).hexdigest()
            if name == "provenance.json":
                proof = json.loads(raw, object_pairs_hook=pairs)
            else:
                git_blob = hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()
                require(git_blob == OPERATOR_BLOBS[name], "Independently reviewed operator input differs")
        else:
            with path.open("rb") as stream:
                digests[name] = hashlib.file_digest(stream, "sha256").hexdigest()

    fields = {"version": 1, "source": expected["source"], "expectedActive": ACTIVE,
              "sourceTree": TREE, "candidateTree": TREE, "candidateSha": expected["candidate"],
              "runtimeRun": str(expected["runtime_run"]), "runtimeAttempt": expected["runtime_attempt"],
              "candidateRun": str(expected["candidate_run"]), "candidateAttempt": expected["candidate_attempt"],
              "repository": REPOSITORY, "ancestryVerified": True, "migrations": [], "archiveSha256": digests[ARCHIVE]}
    require(all(type(proof.get(k)) is type(v) and proof[k] == v for k, v in fields.items()),
            "The canonical provenance does not identify the pinned release")
    browser = proof.get("candidateVerification", {})
    require(browser.get("schema") == "tickets-parallel-candidate/v2" and browser.get("head_branch") == BRANCH
            and browser.get("event") == "workflow_dispatch" and browser.get("audit_trusted_base") == expected["operator"]
            and browser.get("workflow_blob") == "9437b186644e1b44820fd7ae02bd4a129b97269a",
            "Provenance lacks the reviewed parallel browser proof")
    audit = proof.get("dependencyAudit", {})
    require(audit.get("status") == "clean" and audit.get("reportSha256") == digests["npm-audit.json"],
            "The private clean audit does not match the staged report")
    return {"schema": "tickets-seev-stage/v1", "verify_only": True, "repository": REPOSITORY,
            "pins": dict(expected), "run": dispatch["run"], "attempt": dispatch["attempt"], "files": digests}


def checked_run(client, run_id, attempt, workflow, branch, event, head):
    run = client.api(f"actions/runs/{run_id}")
    require(run.get("repository", {}).get("full_name") == REPOSITORY
            and run.get("head_repository", {}).get("full_name") == REPOSITORY
            and (run.get("id"), run.get("run_attempt"), run.get("path"), run.get("head_branch"),
                 run.get("event"), run.get("head_sha"), run.get("status"), run.get("conclusion"))
            == (run_id, attempt, workflow, branch, event, head, "completed", "success"),
            "Stale or untrusted workflow run")


def admit_receipt(client, expected, verify_run, verify_attempt, *, runner_direct=False):
    """Get the original attempt-bound GitHub artifact, verify the receipt and return its five digests."""
    pins(expected)
    require(positive(verify_run) and positive(verify_attempt)
            and verify_run not in (expected["runtime_run"], expected["candidate_run"]), "Invalid verify-only run")
    def current_runs_and_refs():
        for branch, head in (("main", expected["workflow_sha"]), (BRANCH, expected["candidate"])):
            require(client.api("git/ref/heads/" + branch).get("object", {}).get("sha") == head, "Branch moved")
        checked_run(client, verify_run, verify_attempt, RELEASE, "main", "workflow_dispatch", expected["workflow_sha"])
        checked_run(client, expected["runtime_run"], expected["runtime_attempt"], RUNTIME, "main", "push", expected["source"])
        checked_run(client, expected["candidate_run"], expected["candidate_attempt"], BROWSERS, BRANCH,
                    "workflow_dispatch", expected["candidate"])

    current_runs_and_refs()
    for commit, tree in ((expected["source"], TREE), (expected["operator"], CONTROL_TREE), (expected["candidate"], TREE)):
        require(client.api("git/commits/" + commit).get("tree", {}).get("sha") == tree, "Reviewed tree differs")
    workflow = client.api("contents/" + RELEASE + "?ref=" + expected["workflow_sha"])
    require(workflow.get("type") == "file" and workflow.get("sha") == expected["workflow_blob"],
            "Workflow differs from the independently reviewed receipt producer")
    jobs = client.api(f"actions/runs/{verify_run}/attempts/{verify_attempt}/jobs?per_page=100")
    require(len(jobs["jobs"]) == jobs["total_count"] <= 100, "Incomplete verify-only job inventory")
    release = [j for j in jobs["jobs"] if j.get("name") == "release"]
    require(len(release) == 1 and release[0].get("run_id") == verify_run
            and release[0].get("head_sha") == expected["workflow_sha"]
            and release[0].get("status") == "completed" and release[0].get("conclusion") == "success",
            "Missing exact verify-only job")
    required = {"Reconfirm exact CI attempts immediately before the host transaction": "success",
                "Record verification-only result": "success", PUBLISH_STEP: "success",
                "Encrypt verified private Seev inputs": "success",
                "Publish encrypted Seev staging inputs": "success",
                "Connect existing dedicated Tickets identity": "skipped",
                "Inspect loaded credential binding metadata without reading secret values": "skipped",
                "Apply reversible Tickets-only code transaction": "skipped"}
    if runner_direct:
        required.update({"Encrypt verified private Seev inputs": "skipped",
                         "Publish encrypted Seev staging inputs": "skipped",
                         PUBLISH_STEP: "skipped",
                         "Connect for exact Seev staging only": "success",
                         "Stage exact Seev files without activation": "success",
                         "Publish exact runner-stage receipt": "success"})
    for name, status in required.items():
        matches = [step for step in release[0]["steps"] if step["name"] == name]
        require(len(matches) == 1 and matches[0].get("status") == "completed"
                and matches[0].get("conclusion") == status, "Missing verify-only evidence step: " + name)
    listing = client.api(f"actions/runs/{verify_run}/artifacts?per_page=100")
    require(len(listing["artifacts"]) == listing["total_count"] <= 100, "Incomplete verification artifact inventory")
    prefix = "seev-runner-stage-receipt" if runner_direct else "seev-stage-receipt"
    name = f"{prefix}-{verify_run}-{verify_attempt}"
    found = [a for a in listing["artifacts"] if a.get("name") == name]
    require(len(found) == 1, "Expected exactly one receipt for this verify-only attempt")
    artifact = found[0]
    require(positive(artifact["id"]) and artifact.get("expired") is False
            and datetime.fromisoformat(artifact["expires_at"]) > datetime.now(timezone.utc)
            and 0 < artifact["size_in_bytes"] <= 65536 and artifact["workflow_run"]["id"] == verify_run
            and artifact["workflow_run"]["head_sha"] == expected["workflow_sha"], "Unusable receipt artifact")
    raw = client.command(["api", "--hostname", "github.com", "--method", "GET",
                          f"repos/{REPOSITORY}/actions/artifacts/{artifact['id']}/zip"])
    require(len(raw) == artifact["size_in_bytes"]
            and "sha256:" + hashlib.sha256(raw).hexdigest() == artifact.get("digest"), "Receipt archive digest differs")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        require(archive.namelist() == [RECEIPT_FILE] and archive.infolist()[0].file_size <= 16384,
                "Unexpected receipt archive content")
        receipt = json.loads(archive.read(RECEIPT_FILE), object_pairs_hook=pairs)
    identity = {"schema": "tickets-seev-stage/v1", "verify_only": True, "repository": REPOSITORY,
                "pins": expected, "run": verify_run, "attempt": verify_attempt}
    # Canonical JSON distinguishes typed booleans from integers even in nested pins.
    require(type(receipt) is dict and set(receipt) == set(identity) | {"files"} and
            json.dumps({k: receipt[k] for k in identity}, sort_keys=True) == json.dumps(identity, sort_keys=True),
            "Receipt does not match the independently selected admission")
    digests = receipt["files"]
    require(type(digests) is dict and set(digests) == FILES
            and all(type(d) is str and HEX64.fullmatch(d) for d in digests.values()), "Incomplete receipt digests")
    current_runs_and_refs()
    return digests
