"""Private five-file receiver. The transport never executes a staged file."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile
import urllib.request

ACTIVE = "78799f643909452de46b36fb3c0e3c4b8c730382"
TREE = "1d9db673f0c07b09884ec58e20dd5651dbd55c45"
LIMITS = {
    "tickets-vps-runtime.tar.gz": 2**31 - 1,
    "provenance.json": 8 * 1024**2,
    "npm-audit.json": 8 * 1024**2,
    "code-release.py": 8 * 1024**2,
    "inspect-mail-service-readonly.py": 1024**2,
}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("Unexpected version redirect")


def active_revision():
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    request = urllib.request.Request("http://127.0.0.1:3119/api/version",
                                     headers={"Host": "tickets.becoreops.com", "Cache-Control": "no-cache"})
    with opener.open(request, timeout=10) as response:
        data = response.read(4097)
        require(response.status == 200 and len(data) <= 4096, "Unexpected version response")
    value = json.loads(data)
    require(value.get("service") == "becore-tickets", "Unexpected live service")
    return value.get("revision")


def private_dir(path):
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and stat.S_IMODE(info.st_mode) == 0o700, "Unsafe stage directory")


def regular_private(path):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
            and info.st_nlink == 1 and stat.S_IMODE(info.st_mode) == 0o600, "Unsafe staged file")


def receive(root, revision, args, source):
    """root is a trusted private directory. The CLI fixes its location on Hermes."""
    verb, run, attempt, *tail = args
    require(all(re.fullmatch(r"[1-9][0-9]{0,19}", n) for n in (run, attempt)), "Invalid attempt")
    name = f"seev-{run}-{attempt}"
    root.mkdir(mode=0o700, exist_ok=True)
    private_dir(root)
    final = root / name
    if verb == "begin":
        require(not tail and revision() == ACTIVE, "Live revision differs")
        require(not os.path.lexists(final), "This attempt already has a sealed stage")
        return Path(tempfile.mkdtemp(prefix=f".{name}-", dir=root)).name

    token, *tail = tail
    require(re.fullmatch(r"\." + name + r"-[A-Za-z0-9_]{8}", token), "Unknown private stage")
    pending = root / token
    private_dir(pending)
    if verb == "abort":
        require(not tail, "Unexpected abort arguments")
        shutil.rmtree(pending)
        return ""
    if verb == "put":
        filename, length, expected = tail
        require(filename in LIMITS and re.fullmatch(r"[1-9][0-9]{0,9}", length)
                and int(length) <= LIMITS[filename] and re.fullmatch(r"[0-9a-f]{64}", expected),
                "Invalid file manifest")
        remaining = int(length)
        digest = hashlib.sha256()
        fd = os.open(pending / filename, os.O_WRONLY | os.O_EXCL | os.O_CREAT, 0o600)
        with os.fdopen(fd, "wb") as target:
            while remaining:
                chunk = source.read(min(remaining, 1024**2))
                require(chunk, "Incomplete file upload")
                target.write(chunk)
                digest.update(chunk)
                remaining -= len(chunk)
            require(not source.read(1) and digest.hexdigest() == expected, "Upload digest differs")
        return ""
    require(verb in ("verify", "seal") and not tail, "Unknown receiver operation")
    raw = source.read(16385)
    require(len(raw) <= 16384, "Oversized seal")
    seal = json.loads(raw)
    require(seal["schema"] == "tickets-seev-stage/v1" and seal["verify_only"] is True
            and seal["repository"] == "bechirobob/tickets" and seal["pins"]["active"] == ACTIVE
            and seal["pins"]["tree"] == TREE and seal["run"] == int(run)
            and seal["attempt"] == int(attempt), "Incorrect seal identity")
    require(set(seal["files"]) == set(LIMITS), "Incorrect seal inventory")
    def stamp(filename):
        path = pending / filename
        regular_private(path)
        st = path.lstat()
        return [st.st_dev, st.st_ino, st.st_size, st.st_ctime_ns, st.st_mtime_ns]
    if verb == "verify":
        require({p.name for p in pending.iterdir()} == set(LIMITS), "Unexpected stage contents")
        stamps = {}
        for filename, expected in seal["files"].items():
            stamps[filename] = stamp(filename)
            with (pending / filename).open("rb") as staged:
                require(hashlib.file_digest(staged, "sha256").hexdigest() == expected
                        and stamp(filename) == stamps[filename], "Staged bytes changed")
        with os.fdopen(os.open(pending / "stage-receipt.json", os.O_EXCL | os.O_CREAT | os.O_WRONLY, 0o600),
                       "wb") as record:
            record.write(raw)
        stamps["stage-receipt.json"] = stamp("stage-receipt.json")
        with os.fdopen(os.open(pending / ".checked", os.O_EXCL | os.O_CREAT | os.O_WRONLY, 0o600),
                       "w") as record:
            json.dump(stamps, record)
        return ""
    expected_files = set(LIMITS) | {"stage-receipt.json"}
    require({p.name for p in pending.iterdir()} == expected_files | {".checked"}, "Incomplete verified stage")
    regular_private(pending / ".checked")
    require((pending / "stage-receipt.json").read_bytes() == raw, "Seal receipt differs")
    fd = os.open(root, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        require(not os.path.lexists(final), "Another stage already sealed this attempt")
        require(revision() == ACTIVE, "Live revision changed during transfer")
        require(json.loads((pending / ".checked").read_text()) ==
                {k: stamp(k) for k in expected_files}, "Staged file changed since verification")
        (pending / ".checked").unlink()
        pending.rename(final)
    finally:
        os.close(fd)
    return name


if __name__ == "__main__":
    try:
        os.umask(0o077)
        require(os.geteuid() == 0, "Receiver requires the private host staging identity")
        print(receive(Path("/run/tickets-seev-staging"), active_revision, sys.argv[1:], sys.stdin.buffer))
    except Exception as error:
        # Do not emit staging payloads, private paths or service responses.
        sys.exit("Private staging request refused (" + type(error).__name__ + ")")
