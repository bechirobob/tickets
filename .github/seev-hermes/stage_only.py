"""Transfer an admitted Seev package without activating it.

The release lead supplies independent release pins and the existing authenticated
read-only GitHub client. The receiver is sent from this reviewed tool directory.
There is deliberately no production command-line entry point in the rehearsal.
"""
from datetime import datetime, timezone
from functools import cache
import hashlib
import io
import json
import os
from pathlib import Path
import re
import resource
import shlex
import stat
import subprocess
import tempfile
import zipfile

from stage_evidence import (BROWSERS, BRANCH, FILES, RELEASE, REPOSITORY, RUNTIME,
                            admit_receipt, checked_run, export_receipt)


RECEIVER_BLOB = "1ca75cfc477a3a577bc43bd8c08f49230079c7cf"


@cache
def receiver_program():
    raw = Path(__file__).with_name("stage_receiver.py").read_bytes()
    if hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest() != RECEIVER_BLOB:
        raise ValueError("The receiver differs from this reviewed transport")
    return raw.decode("utf-8")


def hermes_exchange(arguments, payload=None):
    # Same fixed destination and private SSH transport as admit.stage_on_hermes.
    # The small receiver runs independently of every uploaded file.
    receiver = receiver_program()
    command = shlex.join(["python3", "-IB", "-c", receiver, *arguments])
    io_args = {"input": payload} if isinstance(payload, bytes) else {"stdin": payload or subprocess.DEVNULL}
    completed = subprocess.run(["tailscale", "ssh", "root@hermes", command], **io_args,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=720, check=True)
    return completed.stdout.decode("ascii").strip()


def verified_receipt(client, expected, run, attempt):
    return {"schema": "tickets-seev-stage/v1", "repository": REPOSITORY, "verify_only": True,
            "pins": expected, "run": run, "attempt": attempt,
            "files": admit_receipt(client, expected, run, attempt)}


def ciphertext_zip(client, artifact_id, size):
    """Fixed read-only binary endpoint. Larger custody ZIPs exceed GitHub.command's JSON limit."""
    if type(artifact_id) is not int or artifact_id <= 0 or not 0 < size <= 32 * 1024**2:
        raise ValueError("Invalid encrypted artifact transfer")
    args = ["gh", "api", "--hostname", "github.com", "--method", "GET",
            f"repos/{REPOSITORY}/actions/artifacts/{artifact_id}/zip"]
    with tempfile.TemporaryFile() as target:
        subprocess.run(args, stdout=target, stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       env=client.env, timeout=180, check=True,
                       preexec_fn=lambda: resource.setrlimit(resource.RLIMIT_FSIZE, (size, size)))
        target.seek(0)
        return target.read(size + 1)


def private_envelope(client, expected, verify_run, verify_attempt, download=ciphertext_zip):
    """Retrieve the encrypted private pair from the same canonical GitHub attempt."""
    receipt = verified_receipt(client, expected, verify_run, verify_attempt)
    name = f"seev-stage-private-{verify_run}-{verify_attempt}"
    inventory = client.api(f"actions/runs/{verify_run}/artifacts?per_page=100")
    if len(inventory["artifacts"]) != inventory["total_count"] or inventory["total_count"] > 100:
        raise ValueError("Incomplete custody artifact inventory")
    matches = [v for v in inventory["artifacts"] if v["name"] == name]
    if len(matches) != 1:
        raise ValueError("Expected one private ciphertext artifact for this attempt")
    artifact = matches[0]
    cap = 32 * 1024**2
    if (type(artifact["id"]) is not int or artifact["id"] <= 0 or artifact["expired"] is not False
            or datetime.fromisoformat(artifact["expires_at"]) <= datetime.now(timezone.utc)
            or not 0 < artifact["size_in_bytes"] <= cap
            or artifact["workflow_run"]["id"] != verify_run
            or artifact["workflow_run"]["head_sha"] != expected["workflow_sha"]):
        raise ValueError("Expired or mismatched custody artifact")
    raw = download(client, artifact["id"], artifact["size_in_bytes"])
    if len(raw) != artifact["size_in_bytes"] or "sha256:" + hashlib.sha256(raw).hexdigest() != artifact["digest"]:
        raise ValueError("Custody artifact transport digest differs")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        if archive.namelist() != ["private-inputs.cms"] or not 0 < archive.infolist()[0].file_size <= cap:
            raise ValueError("Unexpected custody artifact members")
        envelope = archive.read("private-inputs.cms")
    return envelope, hashlib.sha256(envelope).hexdigest(), receipt


def stage_only(files, expected, client, verify_run, verify_attempt, exchange):
    """Publish one attempt atomically. A failure never promotes a partial upload."""
    return transfer(files, lambda: verified_receipt(client, expected, verify_run, verify_attempt),
                    verify_run, verify_attempt, exchange)


def stage_from_runner(files, expected, dispatch, client, exchange, *, prepared_receipt=None):
    """Rehearsal only: stage verified runner-local bytes, not an authorization to activate."""
    receipt = export_receipt(files, expected, dispatch)
    if prepared_receipt is not None and receipt != prepared_receipt:
        raise ValueError("The sealed runner inputs differ from the prepared receipt")
    run, attempt = receipt["run"], receipt["attempt"]
    if run in (expected["runtime_run"], expected["candidate_run"]):
        raise ValueError("The staging attempt must be distinct")
    # The caller must already have run canonical verify-ci and supply independently
    # selected workflow and source pins. Only a later successful hosted receipt can
    # make this staged copy eligible for a separate authorized activation.
    def refresh():
        for branch, sha in (("main", expected["workflow_sha"]), (BRANCH, expected["candidate"])):
            if client.api("git/ref/heads/" + branch).get("object", {}).get("sha") != sha:
                raise ValueError("A reviewed branch moved")
        workflow = client.api(f"contents/{RELEASE}?ref={expected['workflow_sha']}")
        if (workflow.get("type"), workflow.get("sha")) != ("file", expected["workflow_blob"]):
            raise ValueError("The reviewed workflow changed")
        active = client.api(f"actions/runs/{run}")
        if (active.get("repository", {}).get("full_name"),
            active.get("head_repository", {}).get("full_name"),
            active.get("id"), active.get("run_attempt"), active.get("path"),
            active.get("head_branch"), active.get("head_sha"), active.get("event"),
            active.get("status"), active.get("conclusion")) != (
                REPOSITORY, REPOSITORY, run, attempt, RELEASE, "main",
                expected["workflow_sha"], "workflow_dispatch", "in_progress", None):
            raise ValueError("The originating staging attempt is no longer active")
        checked_run(client, expected["runtime_run"], expected["runtime_attempt"], RUNTIME,
                    "main", "push", expected["source"])
        checked_run(client, expected["candidate_run"], expected["candidate_attempt"], BROWSERS,
                    BRANCH, "workflow_dispatch", expected["candidate"])
        return receipt
    return transfer(files, refresh, run, attempt, exchange)


def transfer(files, refresh, verify_run, verify_attempt, exchange):
    if set(files) != FILES:
        raise ValueError("The release must provide exactly the five staging inputs")
    receipt = refresh()
    identity = [str(verify_run), str(verify_attempt)]
    name = f"seev-{verify_run}-{verify_attempt}"
    token = exchange(["begin", *identity])
    if not re.fullmatch(r"\." + name + r"-[A-Za-z0-9_]{8}", token):
        raise ValueError("Unexpected private stage identity")
    try:
        for filename in sorted(FILES):
            fd = os.open(files[filename], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(fd, "rb") as src:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode):
                    raise ValueError("Unexpected staged input type")
                exchange(["put", *identity, token, filename, str(info.st_size), receipt["files"][filename]], src)
        raw = json.dumps(receipt, sort_keys=True).encode()
        exchange(["verify", *identity, token], raw)
        # Run the slow disk hashes before the final GitHub freshness check. The
        # private receiver checks file identities and the active revision again at rename.
        if refresh() != receipt:
            raise ValueError("Evidence changed during transfer")
        result = exchange(["seal", *identity, token], raw)
        if result != name:
            raise ValueError("Private stage completion could not be confirmed")
        if refresh() != receipt:
            raise ValueError("Sealed stage is stale and cannot be used")
        return result
    except BaseException:
        # Abort removes only this unsealed session. A lost response after a successful
        # seal leaves the verified directory intact; a retry cannot overwrite it.
        try:
            exchange(["abort", *identity, token])
        except (OSError, ValueError, subprocess.SubprocessError):
            pass
        raise
