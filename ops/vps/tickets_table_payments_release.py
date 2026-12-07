#!/usr/bin/env python3
"""Read-only evidence collector for the mixed Tickets table payments release.

Use a trusted local checkout with full history and the review head fetched.
Set an existing read-only GH_TOKEN or GITHUB_TOKEN (Actions, Contents and PRs).
Check an open approval PR or prepare private inputs only after that approval
lands on main. JSON on stdout is evidence, not activation authority. Downloaded
artifacts are never executed. No mode touches the VPS or writes to GitHub.
"""

import argparse
from datetime import datetime, timezone
import os
from pathlib import Path, PurePosixPath
import posixpath
import re
import shutil
import stat
import sys
import tarfile
import tempfile
import time
import types
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
import zipfile
import zlib

import candidate_build as browser_build
import parallel_candidate as verifier
import parallel_candidate_control as collector
import public_runtime_guard as privacy
import runtime_release as runtime
import tickets_table_payments_pins as pins

OPS = Path(__file__).resolve().parent
ROOT = OPS.parents[1]
HISTORICAL = tuple(f"ops/vps/{name}.py" for name in (
    "parallel_candidate", "parallel_candidate_control", "runtime_release", "public_runtime_guard", "candidate_build",
))
MODIFIED_CONTROLS = (
    pins.DEPLOY, pins.HOST, "ops/vps/recovery_maintenance_test_support.py", "ops/vps/test_code_release.py",
    "ops/vps/test_yorkeway_release.py", "tests/browser-environment.test.mjs", "tests/d1-recovery-privacy.test.mjs",
)
CHANGED_CONTROLS = (*pins.ADDED_CONTROLS, *MODIFIED_CONTROLS)
CONTROLS = (*CHANGED_CONTROLS, *HISTORICAL)
MAX_ZIP = 256 * 1024 ** 2
AUDIT = "npm-audit.json"
CHECKOUT = "Run actions/checkout@11d5960a326750d5838078e36cf38b85af677262"
SETUP_NODE = "Run actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020"
UPLOAD = "Run actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02"
LINUX_STEPS = (
    "Set up job", CHECKOUT, "Authenticate candidate and stage the untouched parent audit", SETUP_NODE,
    "Audit locked dependencies", "Run npm ci --no-audit", "Verify the installed dependencies",
    "Run npm run typecheck", "Verify payment behavior on the VPS SQLite adapter and test packaging",
    "Run npm run build:vps", "Package the exact audited VPS runtime",
    "Smoke-test the extracted archive and SQLite upgrade through 0074 and 0075", UPLOAD,
    f"Post {SETUP_NODE}", f"Post {CHECKOUT}", "Complete job",
)
require = collector.require


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class ReadOnlyGitHub:
    def __init__(self):
        token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
        require(bool(token) and re.fullmatch(r"[A-Za-z0-9_]+", token),
                "An existing GitHub read token (GH_TOKEN or GITHUB_TOKEN) is required.")
        self.opener = build_opener(NoRedirect())
        self.headers = {"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json",
                        "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "tickets-table-payments-evidence"}

    def request(self, suffix):
        require(re.fullmatch(r"[A-Za-z0-9_./?=&-]*", suffix) and ".." not in suffix,
                "Unsafe GitHub endpoint.")
        url = f"https://api.github.com/repos/{pins.REPOSITORY}/{suffix}".rstrip("/")
        return Request(url, headers=self.headers, method="GET")

    def api(self, suffix):
        try:
            with self.opener.open(self.request(suffix), timeout=30) as response:
                require(response.status == 200, "GitHub metadata did not return HTTP 200.")
                return collector.strict_json(response.read(collector.MAX_JSON + 1))
        except HTTPError as error:
            with error:
                require(False, f"GitHub metadata GET failed (HTTP {error.code}); check access and evidence IDs.")

    def repository(self):
        return self.api("")

    def download(self, suffix, destination, *, limit):
        require(re.fullmatch(r"actions/(jobs/[1-9][0-9]*/logs|artifacts/[1-9][0-9]*/zip)", suffix),
                "Unexpected GitHub evidence download endpoint.")
        try:
            response = self.opener.open(self.request(suffix), timeout=30)
        except HTTPError as error:
            with error:
                require(error.code == 302, f"GitHub evidence GET failed (HTTP {error.code}).")
                location = error.headers.get("Location", "")
            target = urlsplit(location)
            require(target.scheme == "https" and target.netloc == target.hostname and (
                re.fullmatch(r"productionresultssa[0-9]+\.blob\.core\.windows\.net", target.hostname or "")
                or target.hostname == "results-receiver.actions.githubusercontent.com"),
                "GitHub evidence redirect is not an allowed Actions storage host.")
            # Never forward the token or follow additional redirects.
            response = self.opener.open(Request(location, method="GET"), timeout=30)
        deadline, count = time.monotonic() + 180, 0
        with response, destination.open("xb") as output:
            require(response.status == 200, "GitHub evidence download did not return HTTP 200.")
            while True:
                require(time.monotonic() < deadline, "GitHub evidence download timed out.")
                block = response.read1(min(1024 * 1024, limit - count + 1))
                if not block:
                    break
                count += len(block)
                require(count <= limit, "GitHub evidence exceeds its size bound.")
                output.write(block)
        require(count > 0, "GitHub returned empty evidence.")

    def stream(self, suffix, destination, *, max_size):
        self.download(suffix, destination, limit=max_size)


def same_repo(value):
    return (isinstance(value, dict) and type(value.get("id")) is int and value["id"] == pins.REPO_ID
            and value.get("full_name") == pins.REPOSITORY)


def github_ref(client, branch):
    value = client.api(f"git/ref/heads/{branch}")
    require(value["ref"] == f"refs/heads/{branch}" and value["object"]["type"] == "commit",
            "Unexpected GitHub branch ref.")
    return collector.full_sha(value["object"]["sha"])


def verify_approval(client, number, *, merged=False):
    pr = client.api(f"pulls/{number}")
    require(type(pr["number"]) is int and pr["number"] == number and pr["draft"] is False
            and pr["base"]["ref"] == "main" and pr["head"]["ref"] == pins.REVIEW_BRANCH
            and pr["user"]["type"] == "User" and type(pr["user"]["id"]) is int
            and pr["user"]["id"] > 0 and pr["user"]["id"] != pins.OWNER_ID
            and pr["user"]["login"].casefold() != pins.OWNER
            and all(same_repo(pr[side]["repo"]) for side in ("base", "head")),
            "Expected the non-draft, non-owner, same-repo Tickets table payments PR to main.")
    require(pr["state"] == ("closed" if merged else "open") and pr["merged"] is merged,
            "Expected a merged approval PR for host inputs or an open approval PR for review.")
    head, base = (collector.full_sha(pr[side]["sha"]) for side in ("head", "base"))
    main = github_ref(client, "main")
    require(head not in (base, main, pins.BASE, pins.SOURCE) and (merged or (
            github_ref(client, pins.REVIEW_BRANCH) == head and main == base)),
            "Review head or main changed during collection.")
    seen, decisions = set(), {}
    for page in range(1, 21):
        reviews = client.api(f"pulls/{number}/reviews?per_page=100&page={page}")
        require(type(reviews) is list and len(reviews) <= 100, "Review inventory is incomplete.")
        for review in reviews:
            identifier, reviewer = review["id"], review["user"]["id"]
            require(type(identifier) is int and identifier > 0 and identifier not in seen
                    and type(reviewer) is int and reviewer > 0, "Review inventory changed or is malformed.")
            seen.add(identifier)
            state = review["state"]
            require(state in {"APPROVED", "CHANGES_REQUESTED", "DISMISSED", "COMMENTED", "PENDING"},
                    "Unexpected GitHub review state.")
            if state in {"COMMENTED", "PENDING"}:
                continue
            key = verifier.timestamp(review["submitted_at"]), identifier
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
                and verifier.timestamp(decision["submitted_at"]) <= verifier.timestamp(pr["merged_at"]),
                "The formal approval of the exact PR head must precede its merge.")
        result["mergeCommit"] = merge
    return result


def verify_control_delta(base, head):
    records = collector.git(ROOT, "diff", "--name-status", "--no-renames", "--no-ext-diff",
                            "--no-textconv", "-z", base, head, "--").decode().split("\0")
    expected = {*(('A', path) for path in pins.ADDED_CONTROLS), *(('M', path) for path in MODIFIED_CONTROLS)}
    require(len(records) == 2 * len(expected) + 1 and not records[-1]
            and set(zip(records[::2], records[1::2])) == expected,
            "The review or merge differs from the exact controls-only path inventory.")


def reviewed_controls(approval):
    base, head, main = (approval[key] for key in ("baseCommit", "reviewedHead", "mainCommit"))
    merge = approval.get("mergeCommit")
    revisions = {pins.MAIN_BASE, base, head, main}
    if merge:
        revisions.add(merge)
    for revision in revisions:
        collector.commit_tree(ROOT, revision)
    for ancestor, descendant in ((pins.MAIN_BASE, base), (pins.MAIN_BASE, main), (pins.MAIN_BASE, head),
                                 (pins.BROWSER_BASE, main)):
        collector.git(ROOT, "merge-base", "--is-ancestor", ancestor, descendant)
    verify_control_delta(pins.MAIN_BASE, head)
    if merge:
        collector.git(ROOT, "merge-base", "--is-ancestor", merge, main)
        parents = collector.git(ROOT, "rev-list", "--parents", "-n", "1", merge).decode().split()
        require(len(parents) == 2 or (len(parents) == 3 and parents[2] == head),
                "The PR merge is not a squash or exact-head merge of reviewed controls.")
        collector.git(ROOT, "merge-base", "--is-ancestor", pins.MAIN_BASE, parents[1])
        verify_control_delta(parents[1], merge)
    result = {}
    for path in CONTROLS:
        blob, raw = collector.control_blob(ROOT, head, path)
        local = ROOT / path
        info = local.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and not info.st_mode & 0o111
                and local.read_bytes() == raw,
                "Running control differs from the approved revision: " + path)
        if path in HISTORICAL:
            require((blob, raw) == collector.control_blob(ROOT, pins.MAIN_BASE, path)
                    == collector.control_blob(ROOT, base, path), "Historical control drifted: " + path)
        if merge:
            require((blob, raw) == collector.control_blob(ROOT, merge, path)
                    == collector.control_blob(ROOT, main, path), "Merged or main control bytes differ: " + path)
        if path == pins.LINUX_WORKFLOW:
            require(blob == pins.LINUX_BLOB and (blob, raw) == collector.control_blob(ROOT, pins.LINUX_SHA, path),
                    "Reviewed Linux workflow differs from the published producer bytes.")
        if path == pins.DEPLOY:
            prior_blob, prior = collector.control_blob(ROOT, pins.MAIN_BASE, path)
            start = raw.index(b"    paths-ignore:\n")
            end = raw.index(b"  workflow_dispatch:\n", start)
            require(blob == pins.DEPLOY_BLOB and prior_blob == pins.DEPLOY_BASE_BLOB
                    and raw.count(pins.DEPLOY_ADDITION) == 1 and pins.DEPLOY_ADDITION in raw[start:end]
                    and raw.replace(pins.DEPLOY_ADDITION, b"", 1) == prior,
                    "Reviewed Cloudflare workflow must change only the exact paths-ignore entries.")
        result[path] = blob
    return result


def authenticate_source(client):
    require(collector.git(ROOT, "rev-parse", "--is-shallow-repository") == b"false\n",
            "Full Git history is required.")
    for revision in (pins.BASE, pins.BROWSER_BASE, pins.LINUX_SHA):
        collector.commit_tree(ROOT, revision)
    require(collector.commit_tree(ROOT, pins.SOURCE) == pins.TREE
            and collector.git(ROOT, "rev-list", "--parents", "-n", "1", pins.SOURCE).decode().split()
            == [pins.SOURCE, pins.BASE], "Candidate is not the exact pinned child of the live source.")
    collector.git(ROOT, "merge-base", "--is-ancestor", pins.BROWSER_BASE, pins.BASE)
    for path in collector.CONTROL_PATHS:
        require(collector.control_blob(ROOT, pins.SOURCE, path)
                == collector.control_blob(ROOT, pins.BROWSER_BASE, path),
                "Candidate browser control differs from the trusted baseline: " + path)
    require(collector.control_blob(ROOT, pins.LINUX_SHA, pins.LINUX_WORKFLOW)[0] == pins.LINUX_BLOB,
            "Linux workflow blob differs from the pinned producer.")
    for branch, revision in ((pins.CANDIDATE_BRANCH, pins.SOURCE), (pins.LINUX_BRANCH, pins.LINUX_SHA)):
        require(github_ref(client, branch) == revision, "Published release evidence branch drifted: " + branch)
    raw = collector.git(ROOT, "diff", "--raw", "--full-index", "--no-abbrev", "--no-renames", "--no-ext-diff",
                        "--no-textconv", "--no-color", "--no-relative", "-O", os.devnull, pins.BASE, pins.SOURCE, "--")
    records = raw.decode("ascii").split("\n")
    require(records.pop() == "" and len(records) == pins.PATH_COUNT and collector.digest(raw) == pins.DELTA
            and all(line.count("\t") == 1 and "\r" not in line for line in records),
            "Candidate exact raw blob/mode inventory differs.")
    changed = [record.split("\t", 1)[1] for record in records]
    require(len(set(changed)) == len(changed) and tuple(path for path in changed if path.startswith("drizzle/")) == pins.MIGRATIONS,
            "Candidate migration inventory differs.")
    return records, changed


def exact_run(client, run_id, *, workflow, sha, branch, event, label):
    endpoint = f"actions/runs/{run_id}"
    identity = client.api(f"actions/workflows/{Path(workflow).name}")
    workflow_id = collector.number(identity["id"])
    require(identity["path"] == workflow, f"Unexpected {label} workflow identity.")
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


def extract_zip(client, directory, artifact, limits):
    size = artifact["size_in_bytes"]
    require(type(size) is int and 0 < size <= MAX_ZIP and re.fullmatch(r"sha256:[a-f0-9]{64}", artifact["digest"]),
            "Invalid Actions artifact size or digest.")
    directory.mkdir(mode=0o700)
    bundle = directory / "actions-artifact.zip"
    client.download(f"actions/artifacts/{collector.number(artifact['id'])}/zip", bundle, limit=size)
    require(bundle.stat().st_size == size and "sha256:" + runtime.digest_file(bundle) == artifact["digest"],
            "Actions artifact ZIP digest or size differs.")
    with zipfile.ZipFile(bundle) as archive:
        entries = archive.infolist()
        require(sorted(item.filename for item in entries) == sorted(limits) and not archive.comment,
                "Unexpected Actions artifact ZIP files.")
        for item in entries:
            require(item.orig_filename == item.filename and not item.flag_bits & 1
                    and stat.S_IFMT(item.external_attr >> 16) in (0, stat.S_IFREG)
                    and item.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                    and 0 < item.file_size <= limits[item.filename], "Unsafe or oversized artifact ZIP entry.")
            with archive.open(item) as source, (directory / item.filename).open("xb") as target:
                count = 0
                for block in iter(lambda: source.read(1024 * 1024), b""):
                    count += len(block)
                    require(count <= item.file_size, "Expanded artifact ZIP entry exceeds its declared size.")
                    target.write(block)
                require(count == item.file_size, "Artifact ZIP entry size differs.")


def browser_proof(client, directory):
    blob, workflow = collector.control_blob(ROOT, pins.BROWSER_BASE, collector.WORKFLOW)
    require(blob == pins.BROWSER_BLOB, "Browser workflow differs from the trusted pin.")
    current, run = exact_run(client, pins.BROWSER_RUN, workflow=collector.WORKFLOW, sha=pins.SOURCE,
                             branch=pins.CANDIDATE_BRANCH, event="workflow_dispatch", label="browser")
    document = client.api(f"actions/runs/{pins.BROWSER_RUN}/attempts/{pins.ATTEMPT}/jobs?per_page=100")
    jobs = document["jobs"]
    require(document["total_count"] == len(jobs) == len(collector.JOBS), "Browser job inventory is incomplete.")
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
    return proof


def linux_artifact(client):
    _, run = exact_run(client, pins.LINUX_RUN, workflow=pins.LINUX_WORKFLOW, sha=pins.LINUX_SHA,
                       branch=pins.LINUX_BRANCH, event="push", label="Linux")
    endpoint = f"actions/runs/{pins.LINUX_RUN}"
    document = client.api(f"{endpoint}/attempts/{pins.ATTEMPT}/jobs?per_page=100")
    require(document["total_count"] == len(document["jobs"]) == 1, "Expected one Linux producer job.")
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
    require(artifacts["total_count"] == len(artifacts["artifacts"]) == 1, "Expected one Linux artifact.")
    artifact = artifacts["artifacts"][0]
    owner = artifact["workflow_run"]
    now = verifier.current_time(datetime.now(timezone.utc))
    created, updated, expires = (verifier.timestamp(artifact[key]) for key in ("created_at", "updated_at", "expires_at"))
    require((owner["id"], owner["repository_id"], owner["head_repository_id"], owner["head_branch"], owner["head_sha"])
            == (pins.LINUX_RUN, pins.REPO_ID, pins.REPO_ID, pins.LINUX_BRANCH, pins.LINUX_SHA)
            and artifact["id"] == pins.LINUX_ARTIFACT_ID and artifact["name"] == pins.LINUX_ARTIFACT
            and artifact["expired"] is False and lower <= created <= updated <= min(upper, now) < expires
            and now < expires,
            "Linux artifact identity, expiry or upload interval differs.")
    require(client.api(f"actions/artifacts/{pins.LINUX_ARTIFACT_ID}") == artifact, "Linux artifact metadata changed.")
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


def runtime_contents(path):
    # Inspect the archive in place. Do not follow links, extract the runtime, or
    # run its Node binary. Match all copied operations and SQL to Git objects.
    copies = runtime_copies()
    seen, digests, links, total, release = {}, {}, {}, 0, {}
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
                with archive.extractfile(item) as stream:
                    require(privacy.hash_stream(stream, inspect=True).hex() == copies.pop(name),
                            "Archived migration or operation differs from candidate Git bytes.")
            elif name == "release.json":
                require(item.size <= 65536, "Runtime manifest is oversized.")
                with archive.extractfile(item) as stream:
                    release = collector.strict_json(stream.read())
            elif name in {"bin/node", "package.json"}:
                with archive.extractfile(item) as stream:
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
                stream = archive.extractfile(item)
                if stream is None:
                    raise collector.CollectionError("Missing regular runtime archive contents.")
                with stream:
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
    return release


def linux_proof(client, directory):
    artifact, producer = linux_artifact(client)
    extract_zip(client, directory, artifact, {runtime.ARCHIVE: MAX_ZIP, runtime.CHECKSUM: 128, AUDIT: collector.MAX_JSON})
    archive_digest = runtime.digest_file(directory / runtime.ARCHIVE)
    require((directory / runtime.CHECKSUM).read_bytes() == f"{archive_digest}  {runtime.ARCHIVE}\n".encode(),
            "Linux runtime checksum differs.")
    raw = (directory / AUDIT).read_bytes()
    report = collector.strict_json(raw)
    counts = report["metadata"]["vulnerabilities"]
    require(type(report.get("auditReportVersion")) is int and report["auditReportVersion"] == 2
            and set(counts) == {"info", "low", "moderate", "high", "critical", "total"}
            and all(type(value) is int and value == 0 for value in counts.values())
            and report["vulnerabilities"] == {}, "The locked production dependency audit did not pass.")
    manifest = runtime_contents(directory / runtime.ARCHIVE)
    return dict(producer, runId=pins.LINUX_RUN, attempt=pins.ATTEMPT, workflow=pins.LINUX_WORKFLOW,
                producerSha=pins.LINUX_SHA, workflowBlob=pins.LINUX_BLOB, artifactId=artifact["id"],
                artifactName=pins.LINUX_ARTIFACT, artifactSize=artifact["size_in_bytes"],
                artifactDigest=artifact["digest"], artifactExpiresAt=artifact["expires_at"],
                archiveSha256=archive_digest, runtimeManifest=manifest,
                dependencyAudit=dict(status="clean", npmExitCode=0, reportSha256=collector.digest(raw), size=len(raw)))


def reviewed_host(approval, controls, inventory, changed):
    # Execute only a verified review-control blob from Git, never the copy
    # delivered in the candidate archive or a subsequent local file read.
    blob, raw = collector.control_blob(ROOT, approval["reviewedHead"], pins.HOST)
    require(blob == controls[pins.HOST], "Reviewed host blob changed during collection.")
    host = types.ModuleType("tickets_reviewed_host")
    host.__file__ = str(ROOT / pins.HOST)
    exec(compile(raw, host.__file__, "exec"), host.__dict__)
    try:
        require(host.table_payment_inventory_paths(inventory) == changed,
                "Host and collector disagree on the exact candidate inventory.")
        plan = host.migration_plan(changed)
        require(tuple(item["path"] for item in plan) == pins.MIGRATIONS,
                "The reviewed host migration plan differs.")
        for item in plan:
            git_blob, sql = collector.control_blob(ROOT, pins.SOURCE, item["path"])
            require(item["blob"] == git_blob and item["sha256"] == collector.digest(sql),
                    "Candidate SQL differs from the reviewed host migration plan.")
            host.reviewed_migration(sql, item)
    except host.ReleaseError as error:
        raise collector.CollectionError(str(error)) from error
    return host, raw, plan


def host_provenance(host, approval, linux, browser, inventory, changed, plan):
    proof = dict(version=1, repository=pins.REPOSITORY, source=pins.SOURCE, expectedActive=pins.BASE,
                 sourceTree=pins.TREE, candidateTree=pins.TREE, candidateSha=pins.SOURCE, ancestryVerified=True,
                 archiveSha256=linux["archiveSha256"], candidateVerification=browser,
                 dependencyAudit=linux["dependencyAudit"], candidateRun=str(pins.BROWSER_RUN),
                 candidateAttempt=pins.ATTEMPT, runtimeRun=str(pins.LINUX_RUN), runtimeAttempt=pins.ATTEMPT,
                 changedFiles=changed, migrations=plan, tablePaymentInventory=inventory,
                 tablePaymentApproval={key: approval[key] for key in ("pullRequest", "reviewedHead", "reviewer", "mergeCommit")})
    try:
        host.validate_parallel_proof(browser, repository=pins.REPOSITORY, candidate=pins.SOURCE, tree=pins.TREE,
                                     run_id=proof["candidateRun"], attempt=pins.ATTEMPT)
        host.verify_table_payment_host_scope(pins.BASE, pins.SOURCE, proof, changed,
                                             run_id=proof["candidateRun"], attempt=str(pins.ATTEMPT),
                                             enable_crypto=False, enable_first_host=False, recover_prepared=False,
                                             seev_webhook=False)
    except host.ReleaseError as error:
        raise collector.CollectionError(str(error)) from error
    return proof


def write_host_inputs(output, archive_dir, host_raw, provenance):
    output.mkdir(mode=0o700)  # Do not overwrite or reuse any existing destination.
    result = {}
    try:
        for name, value in (("code-release.py", host_raw), ("provenance.json", collector.canonical(provenance)),
                            (runtime.ARCHIVE, None), (AUDIT, None)):
            target = output / name
            with target.open("xb") as stream:
                if value is not None:
                    stream.write(value)
                else:
                    with (archive_dir / name).open("rb") as source:
                        shutil.copyfileobj(source, stream)
            result[name] = runtime.digest_file(target)
        require(result[runtime.ARCHIVE] == provenance["archiveSha256"]
                and result[AUDIT] == provenance["dependencyAudit"]["reportSha256"],
                "Copied host inputs differ from verified evidence.")
    except (OSError, ValueError, RuntimeError):
        shutil.rmtree(output)
        raise
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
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
        owner = repo["owner"]
        require(same_repo(repo) and (owner["id"], owner["login"], owner["type"]) == (pins.OWNER_ID, pins.OWNER, "User"),
                "Wrong Tickets repository or owner.")
        merged = args.prepare_inputs is not None
        approval = verify_approval(client, args.pr, merged=merged)
        controls = reviewed_controls(approval)
        proof: dict[str, object] = dict(schema="tickets-table-payments-evidence/v1", repository=pins.REPOSITORY,
                                        activationAuthorized=False, mode="check-review", approval=approval,
                                        controls=controls)
        if not args.check_review:
            inventory, changed = authenticate_source(client)
            host, host_raw, plan = reviewed_host(approval, controls, inventory, changed)
            with tempfile.TemporaryDirectory(prefix="tickets-table-payments-", dir=Path(tempfile.gettempdir()).resolve()) as temp:
                directory = Path(temp)
                browser = browser_proof(client, directory / "browser")
                linux = linux_proof(client, directory / "linux")
                require(authenticate_source(client) == (inventory, changed), "Candidate changed during collection.")
                require(verify_approval(client, args.pr, merged=merged) == approval,
                        "Exact-head owner approval changed during collection.")
                proof.update(mode="verify-only", source=pins.SOURCE, sourceTree=pins.TREE, expectedActive=pins.BASE,
                             tablePaymentInventory=inventory, changedFiles=changed, browser=browser, linux=linux,
                             migrations=plan)
                if args.prepare_inputs is not None:
                    provenance = host_provenance(host, approval, linux, browser, inventory, changed, plan)
                    proof.update(mode="prepare-inputs", inputSha256=write_host_inputs(
                        args.prepare_inputs, directory / "linux", host_raw, provenance))
        else:
            require(verify_approval(client, args.pr) == approval, "Exact-head owner approval changed during collection.")
        print(collector.canonical(proof).decode(), end="")
        return 0
    except (collector.CollectionError, verifier.ParallelError, privacy.PublicRuntimeError,
            runtime.TransportError, browser_build.BuildError) as error:
        print(f"Tickets table payments evidence stopped: {error}", file=sys.stderr)
    except (OSError, EOFError, ValueError, KeyError, TypeError, IndexError, AttributeError, RuntimeError,
            tarfile.TarError, zipfile.BadZipFile, zlib.error):
        print("Tickets table payments evidence stopped: malformed or inaccessible evidence.", file=sys.stderr)
    finally:
        os.umask(old_umask)
    return 1


if __name__ == "__main__":
    sys.exit(main())
