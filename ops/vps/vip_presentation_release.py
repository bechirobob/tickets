#!/usr/bin/env python3
"""Read-only evidence collector for the single approved Tickets VIP presentation.

Use a trusted checkout with the exact controls head and full Git history, and
an existing read-only GitHub token. The collector does not execute downloaded
code, contact the VPS, write to GitHub or authorize activation.
"""

import argparse
from datetime import datetime, timezone
import os
from pathlib import Path, PurePosixPath
import posixpath
import re
import stat
import subprocess
import sys
import tarfile
import tempfile
import types
from typing import Any, cast
import zipfile
import zlib

import candidate_build as browser_build
import parallel_candidate as verifier
import parallel_candidate_control as collector
import public_runtime_guard as privacy
import runtime_release as runtime
from tickets_table_payments_release import (AUDIT, CHECKOUT, MAX_ZIP, SETUP_NODE, UPLOAD,
                                            ReadOnlyGitHub, extract_zip, github_ref, same_repo, write_host_inputs)
import vip_presentation_pins as pins

ROOT = Path(__file__).resolve().parents[2]
require = collector.require
# These existing verifier dependencies must be byte-identical to reviewed main.
HISTORICAL = tuple(f"ops/vps/{name}.py" for name in (
    "candidate_build", "parallel_candidate", "parallel_candidate_control", "public_runtime_guard",
    "runtime_release", "tickets_table_payments_pins", "tickets_table_payments_release",
)) + (".github/workflows/tickets-release-operator-checks.yml",)
LINUX_STEPS = (
    "Set up job", CHECKOUT, "Authenticate candidate and stage the untouched parent audit", SETUP_NODE,
    "Audit locked dependencies", "Run npm ci --no-audit", "Verify the installed dependencies",
    "Run npm run typecheck", "Verify VPS presentation, payment regressions and package integrity",
    "Run npm run build:vps", "Package the exact audited VPS runtime", "Smoke-test the extracted VPS runtime",
    UPLOAD, f"Post {SETUP_NODE}", f"Post {CHECKOUT}", "Complete job",
)

def verify_approval(client, number, *, merged=False):
    pr = client.api(f"pulls/{number}")
    require(type(pr["number"]) is int and pr["number"] == number and pr["draft"] is False
            and pr["base"]["ref"] == "main" and pr["head"]["ref"] == pins.REVIEW_BRANCH
            and pr["user"]["type"] == "User" and type(pr["user"]["id"]) is int
            and pr["user"]["id"] > 0 and pr["user"]["id"] != pins.OWNER_ID
            and pr["user"]["login"].casefold() != pins.OWNER
            and all(same_repo(pr[side]["repo"]) for side in ("base", "head")),
            "Expected the non-draft, non-owner, same-repo Tickets VIP presentation PR to main.")
    require(pr["state"] == ("closed" if merged else "open") and pr["merged"] is merged,
            "Expected a merged approval PR for host inputs or an open approval PR for review.")
    head, base = (collector.full_sha(pr[side]["sha"]) for side in ("head", "base"))
    main = github_ref(client, "main")
    require(base in (pins.MAIN_BASE, main) and head not in (base, main, pins.BASE, pins.SOURCE, pins.LINUX_SHA)
            and (merged or (github_ref(client, pins.REVIEW_BRANCH) == head and main == pins.MAIN_BASE)),
            "Review head or main changed during collection.")
    seen: set[int] = set()
    decisions: dict[int, tuple[tuple[int, int], dict[str, Any]]] = {}
    for page in range(1, 21):
        reviews: Any = client.api(f"pulls/{number}/reviews?per_page=100&page={page}")
        require(type(reviews) is list and len(reviews) <= 100, "Review inventory is incomplete.")
        for review in cast(list[dict[str, Any]], reviews):
            require(type(review) is dict, "Malformed GitHub review entry.")
            identifier, reviewer = review["id"], review["user"]["id"]
            require(type(identifier) is int and identifier > 0 and identifier not in seen
                    and type(reviewer) is int and reviewer > 0, "Review inventory changed or is malformed.")
            seen.add(identifier)
            state = review["state"]
            require(state in {"APPROVED", "CHANGES_REQUESTED", "DISMISSED", "COMMENTED", "PENDING"},
                    "Unexpected GitHub review state.")
            if state in {"COMMENTED", "PENDING"}:
                continue
            key = (verifier.timestamp(review["submitted_at"]), identifier)
            if reviewer not in decisions or key > decisions[reviewer][0]:
                decisions[reviewer] = (key, review)
        if len(reviews) < 100:
            break
    else:
        require(False, "Review inventory exceeds the complete collection bound.")
    decision = decisions.get(pins.OWNER_ID, (None, {}))[1]
    owner = decision.get("user", {})
    require(decision.get("state") == "APPROVED" and decision.get("commit_id") == head
            and decision.get("author_association") == "OWNER" and owner.get("login") == pins.OWNER
            and owner.get("type") == "User", "The repository owner's current formal approval of this exact head is required.")
    require(all(review["state"] != "CHANGES_REQUESTED" for _, review in decisions.values()),
            "The release PR still has a changes-requested review.")
    require((merged or github_ref(client, pins.REVIEW_BRANCH) == head) and github_ref(client, "main") == main,
            "Review head or main changed during collection.")
    require(verifier.timestamp(pr["created_at"]) <= verifier.timestamp(decision["submitted_at"]),
            "The exact-head approval must not predate the PR.")
    result = {"pullRequest": number, "reviewedHead": head, "baseCommit": base, "mainCommit": main,
              "reviewer": pins.OWNER, "reviewerId": pins.OWNER_ID, "reviewId": decision["id"],
              "submittedAt": decision["submitted_at"]}
    if merged:
        merge = collector.full_sha(pr["merge_commit_sha"])
        require(merge not in (head, pins.MAIN_BASE, pins.BASE, pins.SOURCE)
                and main == merge
                and verifier.timestamp(decision["submitted_at"]) <= verifier.timestamp(pr["merged_at"]),
                "The formal approval must precede the controls merge, which must still be the main tip.")
        result["mergeCommit"] = merge
    return result

def parents(revision):
    return collector.git(ROOT, "rev-list", "--parents", "-n", "1", revision).decode("ascii").split()[1:]


def delta(before, after):
    raw = collector.git(ROOT, "diff", "--name-status", "--no-renames", "--no-ext-diff", "--no-textconv",
                        "--no-relative", "-z", before, after, "--").decode("ascii").split("\0")
    require(raw[-1] == "" and len(raw) % 2 == 1, "Invalid Git delta inventory.")
    return list(zip(raw[::2], raw[1::2]))


def verify_deploy_overlay(raw, parent):
    start = raw.index(b"    paths-ignore:\n")
    end = raw.index(b"  workflow_dispatch:\n", start)
    ignored = raw[start:end].splitlines()
    require(collector.git_object_id(b"blob", raw) == pins.DEPLOY_BLOB
            and collector.git_object_id(b"blob", parent) == pins.DEPLOY_BASE_BLOB
            and raw.count(pins.DEPLOY_ADDITION) == 1 and pins.DEPLOY_ADDITION in raw[start:end]
            and raw.replace(pins.DEPLOY_ADDITION, b"", 1) == parent
            and all(ignored.count(f"      - '{path}'".encode()) == 1
                    for path in (*pins.ADDED_CONTROLS, *pins.MODIFIED_CONTROLS)),
            "Ordinary deployment must differ only by the exact literal VIP controls exclusions.")


def reviewed_controls(approval):
    head = approval["reviewedHead"]
    merge = approval.get("mergeCommit")
    require(collector.git(ROOT, "rev-parse", "--is-shallow-repository") == b"false\n"
            and collector.git(ROOT, "rev-parse", "HEAD").strip().decode("ascii") in (head, merge),
            "Run the collector from the full exact reviewed or merged controls checkout.")
    collector.commit_tree(ROOT, pins.MAIN_BASE)
    head_tree = collector.commit_tree(ROOT, head)
    require(parents(head) == [pins.MAIN_BASE], "Reviewed controls must be one commit on the pinned main merge.")
    expected = {*(('A', path) for path in pins.ADDED_CONTROLS), *(('M', path) for path in pins.MODIFIED_CONTROLS)}
    changes = delta(pins.MAIN_BASE, head)
    require(len(changes) == len(expected) and set(changes) == expected,
            "The reviewed head must contain only the exact VIP controls inventory.")
    if merge:
        require(parents(merge) in ([pins.MAIN_BASE], [pins.MAIN_BASE, head])
                and collector.commit_tree(ROOT, merge) == head_tree and approval["mainCommit"] == merge,
                "Authenticated main does not contain the exact independently reviewed controls tree.")
    else:
        require(approval["baseCommit"] == approval["mainCommit"] == pins.MAIN_BASE,
                "The open controls PR must target the exact main baseline.")
    result = {}
    for path in (*pins.ADDED_CONTROLS, *pins.MODIFIED_CONTROLS, *HISTORICAL):
        blob, raw = collector.control_blob(ROOT, head, path)
        local = ROOT / path
        info = local.lstat()
        require(local.resolve(strict=True) == local and stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                and not info.st_mode & 0o111 and local.read_bytes() == raw,
                "Running control differs from the approved revision: " + path)
        if path in HISTORICAL:
            require((blob, raw) == collector.control_blob(ROOT, pins.MAIN_BASE, path),
                    "An existing verifier dependency drifted: " + path)
        if path in pins.MODIFIED_CONTROLS:
            collector.control_blob(ROOT, pins.MAIN_BASE, path)
        if path == pins.LINUX_WORKFLOW:
            require(blob == pins.LINUX_BLOB and (blob, raw) == collector.control_blob(ROOT, pins.LINUX_SHA, path),
                    "Reviewed Linux workflow differs from the published producer bytes.")
        if path == pins.DEPLOY:
            verify_deploy_overlay(raw, collector.control_blob(ROOT, pins.MAIN_BASE, path)[1])
        result[path] = blob
    return result


def source_inventory():
    require(collector.git(ROOT, "rev-parse", "--is-shallow-repository") == b"false\n",
            "Full Git history is required.")
    for revision in (pins.BASE, pins.BROWSER_BASE):
        collector.commit_tree(ROOT, revision)
    require(collector.commit_tree(ROOT, pins.SOURCE) == pins.TREE and parents(pins.SOURCE) == [pins.BASE],
            "Candidate is not the exact pinned child of the live source.")
    collector.git(ROOT, "merge-base", "--is-ancestor", pins.BROWSER_BASE, pins.BASE)
    for path in collector.CONTROL_PATHS:
        require(collector.control_blob(ROOT, pins.SOURCE, path) == collector.control_blob(ROOT, pins.BROWSER_BASE, path),
                "Candidate browser control differs from the trusted baseline: " + path)
    require(collector.control_blob(ROOT, pins.BROWSER_BASE, collector.WORKFLOW)[0] == pins.BROWSER_BLOB,
            "Browser workflow differs from the trusted pin.")
    raw = collector.git(ROOT, "diff", "--raw", "--full-index", "--no-abbrev", "--no-renames", "--no-ext-diff",
                        "--no-textconv", "--no-color", "--no-relative", "-O", os.devnull, pins.BASE, pins.SOURCE, "--")
    inventory = raw.decode("ascii").split("\n")
    require(inventory.pop() == "" and len(inventory) == pins.PATH_COUNT and collector.digest(raw) == pins.DELTA
            and all(line.count("\t") == 1 and "\r" not in line for line in inventory),
            "Candidate exact raw blob/mode inventory differs.")
    return inventory, [record.split("\t", 1)[1] for record in inventory]


def authenticate_source(client):
    inventory = source_inventory()
    for branch, revision in ((pins.CANDIDATE_BRANCH, pins.SOURCE), (pins.LINUX_BRANCH, pins.LINUX_SHA)):
        require(github_ref(client, branch) == revision, "Published release evidence branch drifted: " + branch)
    for revision in (pins.LINUX_SHA, pins.LINUX_PARENT):
        collector.commit_tree(ROOT, revision)
    require(parents(pins.LINUX_SHA) == [pins.LINUX_PARENT] and parents(pins.LINUX_PARENT) == [pins.MAIN_BASE]
            and delta(pins.MAIN_BASE, pins.LINUX_PARENT) == delta(pins.MAIN_BASE, pins.LINUX_SHA)
                == [("A", pins.LINUX_WORKFLOW)]
            and collector.control_blob(ROOT, pins.LINUX_SHA, pins.LINUX_WORKFLOW)[0] == pins.LINUX_BLOB,
            "Linux workflow is not the exact workflow-only overlay of reviewed main.")
    return inventory

def exact_run(client, run_id, *, workflow, sha, branch, event, workflow_id, label):
    endpoint = f"actions/runs/{run_id}"
    identity = client.api(f"actions/workflows/{Path(workflow).name}")
    require(type(identity["id"]) is int and identity["id"] == workflow_id and identity["path"] == workflow, f"Unexpected {label} workflow identity.")
    current, attempt = client.api(endpoint), client.api(f"{endpoint}/attempts/{pins.ATTEMPT}")
    for run in (current, attempt):
        require(all(type(run[k]) is int for k in ("id", "run_attempt", "workflow_id"))
                and (run["id"], run["run_attempt"], run["path"], run["head_sha"], run["head_branch"],
                     run["event"], run["workflow_id"]) == (run_id, pins.ATTEMPT, workflow, sha, branch, event, workflow_id)
                and all(same_repo(run[side]) for side in ("repository", "head_repository")),
                f"{label} run does not match the pinned first attempt and repository.")
        require((run["status"], run["conclusion"]) == ("completed", "success"),
                f"Pinned {label} run {run_id} is not completed successfully.")
    return current, attempt

def browser_proof(client, directory):
    blob, workflow = collector.control_blob(ROOT, pins.BROWSER_BASE, collector.WORKFLOW)
    require(blob == pins.BROWSER_BLOB, "Browser workflow differs from the trusted pin.")
    current, run = exact_run(client, pins.BROWSER_RUN, workflow=collector.WORKFLOW, sha=pins.SOURCE,
                             branch=pins.CANDIDATE_BRANCH, event="workflow_dispatch",
                             workflow_id=pins.BROWSER_WORKFLOW_ID, label="browser")
    document = client.api(f"actions/runs/{pins.BROWSER_RUN}/attempts/{pins.ATTEMPT}/jobs?per_page=100")
    jobs = document["jobs"]
    require(type(document["total_count"]) is int and document["total_count"] == len(jobs) == len(collector.JOBS), "Browser job inventory is incomplete.")
    created, started = (verifier.timestamp(run[field]) for field in ("created_at", "run_started_at"))
    if created > started:
        # GitHub sometimes records first-attempt creation one second after run creation.
        fields = {"created_at", "jobs_url", "logs_url"}
        require(created - started == 10**9 and verifier.timestamp(current["created_at"]) == started
                and {k: v for k, v in run.items() if k not in fields}
                == {k: v for k, v in current.items() if k not in fields}, "Browser attempt timestamps disagree.")
        run = current
    expected = dict(repository=pins.REPOSITORY, source_sha=pins.SOURCE, source_tree=pins.TREE,
                    audit_trusted_base=pins.BROWSER_BASE, workflow_blob=blob, run_id=pins.BROWSER_RUN,
                    run_attempt=pins.ATTEMPT, now=datetime.now(timezone.utc))
    verifier.verify_run_jobs(run, jobs, workflow, **expected)
    directory.mkdir(mode=0o700)
    with collector.Directory(directory) as store:
        logs, _ = collector.stream_logs(client, store, jobs)
    artifact_id = verifier.producer_artifact_id(run, jobs, logs, workflow, **expected)
    artifact = client.api(f"actions/artifacts/{artifact_id}")
    proof = verifier.verify_evidence(run, jobs, artifact, logs, workflow, **expected)
    build = directory / "artifact"
    extract_zip(client, build, artifact, {browser_build.ARCHIVE: browser_build.MAX_ARCHIVE,
                                         browser_build.MANIFEST: browser_build.MAX_MANIFEST})
    identity = dict(repository=pins.REPOSITORY, source_sha=pins.SOURCE, source_tree=pins.TREE,
                    workflow_sha=pins.SOURCE, audit_trusted_base=pins.BROWSER_BASE, run_id=str(pins.BROWSER_RUN),
                    run_attempt=str(pins.ATTEMPT), lock_sha256=source_sha256("package-lock.json"),
                    node="v22.23.4", browsers=list(browser_build.BROWSERS))
    browser_build.validate(build, identity, proof["artifact"]["archive_sha256"], proof["artifact"]["manifest_sha256"])
    require(client.api(f"actions/artifacts/{artifact_id}") == artifact,
            "Browser build artifact metadata changed during collection.")
    return proof

def linux_artifact(client):
    _, run = exact_run(client, pins.LINUX_RUN, workflow=pins.LINUX_WORKFLOW, sha=pins.LINUX_SHA,
                       branch=pins.LINUX_BRANCH, event="push", workflow_id=pins.LINUX_WORKFLOW_ID, label="Linux")
    endpoint = f"actions/runs/{pins.LINUX_RUN}"
    document = client.api(f"{endpoint}/attempts/{pins.ATTEMPT}/jobs?per_page=100")
    require(type(document["total_count"]) is int and document["total_count"] == len(document["jobs"]) == 1, "Expected one Linux producer job.")
    job = document["jobs"][0]
    runner_id = collector.number(job["runner_id"])
    job_id = collector.number(job["id"])
    require((job["name"], job["run_id"], job["run_attempt"], job["head_sha"], job["status"], job["conclusion"])
            == ("runtime", pins.LINUX_RUN, pins.ATTEMPT, pins.LINUX_SHA, "completed", "success")
            and job["labels"] == ["ubuntu-24.04"] and job["runner_group_name"] == "GitHub Actions"
            and job["runner_name"] == f"GitHub Actions {runner_id}", "Linux producer job identity differs.")
    steps = job["steps"]
    require(tuple(step["name"] for step in steps) == LINUX_STEPS
            and all((step["status"], step["conclusion"]) == ("completed", "success") for step in steps),
            "Linux build, audit, smoke or upload steps did not all succeed.")
    upload = next(step for step in steps if step["name"] == UPLOAD)
    lower, upper = verifier.interval(upload)
    start, end = verifier.interval(job)
    require(verifier.timestamp(run["run_started_at"]) <= start <= lower <= upper <= end
            <= verifier.timestamp(run["updated_at"], end=True), "Linux upload is outside the producer interval.")
    artifacts = client.api(f"{endpoint}/artifacts?per_page=100")
    require(type(artifacts["total_count"]) is int and artifacts["total_count"] == len(artifacts["artifacts"]) == 1, "Expected one Linux artifact.")
    artifact = artifacts["artifacts"][0]
    owner = artifact["workflow_run"]
    now = verifier.current_time(datetime.now(timezone.utc))
    created, updated, expires = (verifier.timestamp(artifact[key]) for key in ("created_at", "updated_at", "expires_at"))
    require((owner["id"], owner["repository_id"], owner["head_repository_id"], owner["head_branch"], owner["head_sha"])
            == (pins.LINUX_RUN, pins.REPO_ID, pins.REPO_ID, pins.LINUX_BRANCH, pins.LINUX_SHA)
            and type(artifact["id"]) is int and artifact["id"] == pins.LINUX_ARTIFACT_ID
            and artifact["name"] == pins.LINUX_ARTIFACT and artifact["digest"] == pins.LINUX_ARTIFACT_DIGEST
            and artifact["expired"] is False and lower <= created <= updated <= min(upper, now) < expires
            and now < expires,
            "Linux artifact identity, expiry or upload interval differs.")
    require(client.api(f"actions/artifacts/{artifact['id']}") == artifact, "Linux artifact metadata changed.")
    return artifact, {"workflowId": run["workflow_id"], "jobId": job_id,
                      "stepsSha256": collector.digest(collector.canonical(steps))}

def source_sha256(path):
    return collector.digest(collector.control_blob(ROOT, pins.SOURCE, path)[1])

def runtime_copies():
    raw = collector.git(ROOT, "ls-tree", "-r", "-z", pins.SOURCE, "--", "drizzle", "ops/vps")
    copies = {}
    for line in raw.split(b"\0")[:-1]:
        meta, name = line.decode().split("\t", 1)
        mode, kind, _ = meta.split()
        require((mode, kind) == ("100644", "blob"), "Unexpected runtime copy origin type.")
        folder, path = ("migrations", name[8:]) if name.startswith("drizzle/") else ("operations", name[8:])
        copies[f"{folder}/{path}"] = source_sha256(name)
    return copies

def regular_member(archive, item):
    stream = archive.extractfile(item)
    if stream is None:
        raise collector.CollectionError("Missing regular runtime archive contents.")
    return stream


def runtime_contents(path):
    # Inspect the archive in place. Do not follow links, extract the runtime, or
    # run its Node binary. Match all copied operations and SQL to Git objects.
    copies = runtime_copies()
    seen, digests, links, total, release = {}, {}, {}, 0, {}
    manifest_digest = None
    with tarfile.open(path, "r|gz") as archive:
        for item in archive:
            name = privacy.safe_name(item.name)
            total += item.size
            require(len(seen) < privacy.MAX_MEMBERS and name not in seen and item.size >= 0
                    and total <= privacy.MAX_BYTES and (item.isdir() or item.isreg() or item.issym() or item.islnk())
                    and not item.mode & 0o7000 and not item.sparse
                    and set(item.pax_headers) <= {"path", "linkpath", "mtime", "atime", "ctime"},
                    "Unexpected tar member, duplicate, or size.")
            if name in {"release.json", "package.json", "server.mjs", "bin/node"}:
                require(item.isreg() and item.size > 0, "Missing regular runtime entry point or manifest.")
            if name == "bin/node":
                require(item.mode & 0o111, "Packaged Node is not executable.")
            seen[name] = item.type
            if name.startswith(("operations/", "migrations/")) and not item.isdir():
                require(item.isreg() and item.mode == 0o644 and name in copies,
                        "Unexpected archived migration or operation.")
                with regular_member(archive, item) as stream:
                    require(privacy.hash_stream(stream, inspect=True).hex() == copies.pop(name),
                            "Archived migration or operation differs from candidate Git bytes.")
            elif name == "release.json":
                require(item.size <= 65536, "Runtime manifest is oversized.")
                with regular_member(archive, item) as stream:
                    raw = stream.read()
                    release = collector.strict_json(raw)
                    manifest_digest = collector.digest(raw)
            elif name in {"bin/node", "package.json"}:
                with regular_member(archive, item) as stream:
                    digests[name] = privacy.hash_stream(stream).hex()
            elif item.issym() or item.islnk():
                link = item.linkname
                require(name.startswith("node_modules/") and item.size == 0 and not link.startswith("/")
                        and "\\" not in link, "Unsafe runtime link.")
                target = privacy.safe_name(posixpath.normpath(posixpath.join(posixpath.dirname(name), link))
                                           if item.issym() else link)
                require(target.startswith("node_modules/")
                        and (item.issym() or seen.get(target) in tarfile.REGULAR_TYPES), "Unsafe runtime link target.")
                links[name] = target
            elif item.isreg():
                with regular_member(archive, item) as stream:
                    privacy.hash_stream(stream, inspect=True)
    required = {".", "client", "server", "node_modules", "migrations", "operations", "bin", "bin/node", *privacy.ROOT_FILES}
    require(not copies and required <= set(seen)
            and all(seen[name] == tarfile.DIRTYPE for name in {".", *privacy.ROOT_DIRS}),
            "Runtime archive inventory is incomplete.")
    require(all(seen.get(str(parent), tarfile.DIRTYPE) == tarfile.DIRTYPE
                for name in seen if name != "." for parent in PurePosixPath(name).parents if str(parent) != ".")
            and all(seen.get(target) in (*tarfile.REGULAR_TYPES, tarfile.LNKTYPE) for target in links.values()),
            "Runtime archive has a non-directory ancestor or dangling link.")
    require(isinstance(release, dict) and set(release) == {"revision", "dirty", "node", "platform", "nodeSha256",
            "rootLockSha256", "runtimeManifestSha256"}, "Unexpected Linux runtime manifest fields.")
    platform = release["platform"]
    require(release["revision"] == pins.SOURCE and release["dirty"] is False and release["node"] == "v24.22.1"
            and set(platform) == {"platform", "arch", "libc", "glibc"}
            and (platform["platform"], platform["arch"], platform["libc"]) == ("linux", "x64", "glibc")
            and re.fullmatch(r"[0-9]+\.[0-9]+", platform["glibc"])
            and release["nodeSha256"] == digests["bin/node"]
            and release["rootLockSha256"] == source_sha256("package-lock.json")
            and release["runtimeManifestSha256"] == digests["package.json"] == source_sha256("runtime/vps/package.json"),
            "Linux runtime manifest, platform, Node, or lock binding differs.")
    return release, manifest_digest

def linux_proof(client, directory):
    artifact, producer = linux_artifact(client)
    extract_zip(client, directory, artifact, {runtime.ARCHIVE: MAX_ZIP, runtime.CHECKSUM: 128, AUDIT: collector.MAX_JSON})
    archive_digest = runtime.digest_file(directory / runtime.ARCHIVE)
    require(archive_digest == pins.ARCHIVE_DIGEST
            and (directory / runtime.CHECKSUM).read_bytes() == f"{archive_digest}  {runtime.ARCHIVE}\n".encode(),
            "Linux runtime checksum differs.")
    raw = (directory / AUDIT).read_bytes()
    report = collector.strict_json(raw)
    counts = report["metadata"]["vulnerabilities"]
    require(type(report.get("auditReportVersion")) is int and report["auditReportVersion"] == 2
            and set(counts) == {"info", "low", "moderate", "high", "critical", "total"}
            and all(type(value) is int and value == 0 for value in counts.values())
            and report["vulnerabilities"] == {}, "The locked production dependency audit did not pass.")
    manifest, manifest_digest = runtime_contents(directory / runtime.ARCHIVE)
    require(manifest_digest == pins.MANIFEST_DIGEST and collector.digest(raw) == pins.AUDIT_DIGEST,
            "Linux manifest or clean raw dependency audit differs from the exact published artifact.")
    require(linux_artifact(client) == (artifact, producer), "Linux producer or artifact changed during collection.")
    return dict(producer, runId=pins.LINUX_RUN, attempt=pins.ATTEMPT, workflow=pins.LINUX_WORKFLOW,
                producerSha=pins.LINUX_SHA, workflowBlob=pins.LINUX_BLOB, artifactId=artifact["id"],
                artifactName=pins.LINUX_ARTIFACT, artifactSize=artifact["size_in_bytes"],
                artifactDigest=artifact["digest"], artifactExpiresAt=artifact["expires_at"],
                archiveSha256=archive_digest, runtimeManifest=manifest, manifestSha256=manifest_digest,
                dependencyAudit=dict(status="clean", npmExitCode=0, reportSha256=collector.digest(raw), size=len(raw)))

def reviewed_host(approval, controls, inventory, changed):
    # Only execute the locally trusted, reviewed Git blob; never any archive code.
    blob, raw = collector.control_blob(ROOT, approval["reviewedHead"], pins.HOST)
    require(blob == controls[pins.HOST], "Reviewed host blob changed during collection.")
    host = types.ModuleType("tickets_reviewed_vip_host")
    host.__file__ = str(ROOT / pins.HOST)
    exec(compile(raw, host.__file__, "exec"), host.__dict__)
    try:
        require(host.vip_presentation_inventory_paths(inventory) == changed and host.migration_plan(changed) == [],
                "Both host and collector must agree on the exact inventory and empty migration plan.")
    except host.ReleaseError as error:
        raise collector.CollectionError(str(error)) from error
    return host, raw


def host_provenance(host, approval, linux, browser, inventory, changed):
    proof = dict(version=1, repository=pins.REPOSITORY, source=pins.SOURCE, expectedActive=pins.BASE,
                 sourceTree=pins.TREE, candidateTree=pins.TREE, candidateSha=pins.SOURCE, ancestryVerified=True,
                 archiveSha256=linux["archiveSha256"], candidateVerification=browser,
                 dependencyAudit=linux["dependencyAudit"], candidateRun=str(pins.BROWSER_RUN),
                 candidateAttempt=pins.ATTEMPT, runtimeRun=str(pins.LINUX_RUN), runtimeAttempt=pins.ATTEMPT,
                 changedFiles=changed, migrations=[], vipPresentationInventory=inventory,
                 vipPresentationApproval={key: approval[key] for key in ("pullRequest", "reviewedHead", "reviewer", "mergeCommit")},
                 vipPresentationRuntime=dict(artifactId=linux["artifactId"], artifactDigest=linux["artifactDigest"],
                                             manifestSha256=linux["manifestSha256"]))
    try:
        host.verify_vip_presentation_host_scope(pins.BASE, pins.SOURCE, proof, run_id=str(pins.BROWSER_RUN),
                                                 attempt=str(pins.ATTEMPT))
    except host.ReleaseError as error:
        raise collector.CollectionError(str(error)) from error
    return proof


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--pr", required=True, type=collector.number)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--check-review", action="store_true", help="Check the open exact-head owner review and control bytes.")
    mode.add_argument("--verify-only", action="store_true", help="Verify review, source and both pinned Actions artifacts.")
    mode.add_argument("--prepare-inputs", type=Path, metavar="NEW_DIRECTORY",
                      help="After the reviewed controls merge, verify both producers and write private local host inputs.")
    args = parser.parse_args(argv)
    old_umask = os.umask(0o077)
    try:
        client = ReadOnlyGitHub()
        repo = runtime.verify_repository(client)
        if repo is None:
            raise collector.CollectionError("Missing GitHub repository metadata.")
        owner = repo["owner"]
        require(same_repo(repo) and (owner["id"], owner["login"], owner["type"]) == (pins.OWNER_ID, pins.OWNER, "User"),
                "Wrong Tickets repository or owner.")
        merged = args.prepare_inputs is not None
        approval = verify_approval(client, args.pr, merged=merged)
        controls = reviewed_controls(approval)
        report: dict[str, object] = dict(schema="tickets-vip-presentation-evidence/v1", repository=pins.REPOSITORY,
                                       activationAuthorized=False, mode="check-review", approval=approval, controls=controls)
        if not args.check_review:
            inventory, changed = authenticate_source(client)
            host, host_raw = reviewed_host(approval, controls, inventory, changed)
            with tempfile.TemporaryDirectory(prefix="tickets-vip-presentation-") as temp:
                directory = Path(temp)
                browser = browser_proof(client, directory / "browser")
                linux = linux_proof(client, directory / "linux")
                require(authenticate_source(client) == (inventory, changed), "Producer refs changed during collection.")
                require(verify_approval(client, args.pr, merged=merged) == approval
                        and reviewed_controls(approval) == controls, "Approval or controls changed during collection.")
                for run_id, workflow, sha, branch, event, workflow_id, label in (
                    (pins.BROWSER_RUN, collector.WORKFLOW, pins.SOURCE, pins.CANDIDATE_BRANCH,
                     "workflow_dispatch", pins.BROWSER_WORKFLOW_ID, "browser"),
                    (pins.LINUX_RUN, pins.LINUX_WORKFLOW, pins.LINUX_SHA, pins.LINUX_BRANCH,
                     "push", pins.LINUX_WORKFLOW_ID, "Linux"),
                ):
                    exact_run(client, run_id, workflow=workflow, sha=sha, branch=branch, event=event,
                              workflow_id=workflow_id, label=label)
                report.update(mode="verify-only", source=pins.SOURCE, sourceTree=pins.TREE, expectedActive=pins.BASE,
                              vipPresentationInventory=inventory, changedFiles=changed, browser=browser, linux=linux,
                              migrations=[])
                if args.prepare_inputs is not None:
                    provenance = host_provenance(host, approval, linux, browser, inventory, changed)
                    report.update(mode="prepare-inputs", inputSha256=write_host_inputs(
                        args.prepare_inputs, directory / "linux", host_raw, provenance))
        else:
            require(verify_approval(client, args.pr) == approval, "Exact-head owner approval changed during collection.")
        print(collector.canonical(report).decode(), end="")
        return 0
    except (collector.CollectionError, verifier.ParallelError, privacy.PublicRuntimeError,
            runtime.TransportError, browser_build.BuildError) as error:
        print(f"Tickets VIP presentation evidence stopped: {error}", file=sys.stderr)
    except (OSError, EOFError, ValueError, KeyError, TypeError, IndexError, AttributeError, RuntimeError,
            subprocess.SubprocessError, tarfile.TarError, zipfile.BadZipFile, zlib.error):
        print("Tickets VIP presentation evidence stopped: malformed or inaccessible evidence.", file=sys.stderr)
    finally:
        os.umask(old_umask)
    return 1


if __name__ == "__main__":
    sys.exit(main())
