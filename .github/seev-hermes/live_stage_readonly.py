"""Aggregate-only SeevCash staging preflight. Never reads provider keys."""
import fcntl
import hashlib
import json
import os
import pwd
import sqlite3
import stat
import subprocess
import sys
import time

SOURCE = "234948b82ac47a83d918b02931b3922f2ffa436d"
ACTIVE = "78799f643909452de46b36fb3c0e3c4b8c730382"
MAIN = "afa729c23a415304e744947cd7590485a0a960ec"
PINS = {
    "active": ACTIVE, "candidate": "58ea8a7474dba7a85219d611aefe7579e147f124", "candidate_attempt": 1,
    "candidate_run": 46892572678, "operator": "79ec26e385d7a23c3475e3413a36fd281b2b2791",
    "runtime_attempt": 1, "runtime_run": 46887702436, "source": SOURCE, "tree": "b9a4112ae37c7fbe90f08ceb2fcf095e2f178aaf",
    "workflow_blob": "ff615bf5a2740f3f7e0d830c0105b757638c0d3f", "workflow_sha": MAIN,
}
FILES = {
    "code-release.py": "445414967935bd595bed9c69b7e1a185b47b7bad276fa4b9b95721cd79b1061c",
    "inspect-mail-service-readonly.py": "7bc91b1b3b4354d0135cf068126a8f2bdcce5a16017ea514955f1fe5c8008558",
    "npm-audit.json": "e2cee673d7fc5db8c141d721ffa8f0041662031c615a109ed585e274b4c1fe88",
    "provenance.json": "076627e29c84ae175441730736c9829b07760c34da1c33b18334e7e727bb0c9c",
    "tickets-vps-runtime.tar.gz": "6161fcf0a1d58714b0c9f497c4c72cbed13379692f0f1e3e26648ca605835c29",
}
QUERY = """SELECT
    (SELECT count(*) FROM orders WHERE payment_provider='seevplus' AND payment_environment='production' AND status='payment_pending'),
    (SELECT count(*) FROM installment_charges c JOIN installment_plans p ON p.order_id=c.order_id
     WHERE p.provider='seevplus' AND p.environment='production' AND c.state IN ('pending','review'))
"""
def require(ok, reason):
    if not ok:
        raise ValueError(reason)

def pairs(p):
    d = dict(p)
    require(len(p) == len(d), "receipt-fields")
    return d

def protected(st, directory=False):
    require(st.st_uid == 0 and ((stat.S_ISDIR(st.st_mode) and stat.S_IMODE(st.st_mode) == 0o700)
            if directory else (stat.S_ISREG(st.st_mode) and stat.S_IMODE(st.st_mode) == 0o600 and st.st_nlink == 1)),
            "stage-permissions")

def read(stage, file, bound):
    fd = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=stage)
    with os.fdopen(fd, "rb") as f:
        s = os.fstat(f.fileno())
        protected(s)
        require(0 < s.st_size <= bound, "stage-size")
        result = f.read(bound + 1) if file == "stage-receipt.json" else hashlib.file_digest(f, "sha256").hexdigest()
        after = os.fstat(f.fileno())
        require((s.st_size, s.st_ctime_ns, s.st_mtime_ns) == (after.st_size, after.st_ctime_ns, after.st_mtime_ns),
                "stage-changed-during-read")
        return result

def verify_stage(base):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY
    root = os.open(base, flags)
    try:
        protected(os.fstat(root), True)
        stage = os.open("seev-46898246939-1", flags, dir_fd=root)
        try:
            protected(os.fstat(stage), True)
            require(set(os.listdir(stage)) == set(FILES) | {"stage-receipt.json"}, "stage-inventory")
            receipt = json.loads(read(stage, "stage-receipt.json", 16384), object_pairs_hook=pairs)
            require(receipt == {"attempt": 1, "files": FILES, "pins": PINS, "repository": "bechirobob/tickets",
                    "run": 46898246939, "schema": "tickets-seev-stage/v1", "verify_only": True}, "stage-receipt")
            for name, expected in FILES.items():
                require(read(stage, name, 1024**3) == expected, "stage-digest")
        finally:
            os.close(stage)
    finally:
        os.close(root)

def prop(name):
    return subprocess.check_output(["systemctl", "show", "becore-tickets.service", "--property", name, "--value"],
                                   encoding="utf-8", timeout=5).strip()

def inspect():
    lock = os.open("/run/lock/becore-tickets-deploy.lock", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        info = os.fstat(lock)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1, "deploy-lock")
        fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
        require(prop("WorkingDirectory") == "/srv/becore-tickets/releases/" + ACTIVE
                and prop("ActiveState") == "active" and prop("NeedDaemonReload") == "no", "active-service")
        verify_stage("/run/tickets-seev-staging")
        service = pwd.getpwnam("becore-tickets")
        db = "/var/lib/becore-tickets/tickets.sqlite"
        st = os.lstat(db)
        require(service.pw_uid > 0 and stat.S_ISREG(st.st_mode) and st.st_uid == service.pw_uid
                and st.st_nlink == 1 and stat.S_IMODE(st.st_mode) == 0o600, "database-identity")
        os.setgroups([])
        os.setgid(service.pw_gid)
        os.setuid(service.pw_uid)
        with sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=5) as connection:
            connection.execute("PRAGMA query_only=ON")
            end = time.monotonic() + 10
            connection.set_progress_handler(lambda: int(time.monotonic() >= end), 1000)
            counts = connection.execute(QUERY).fetchone()
            require(connection.total_changes == 0, "database-write-check")
        print(json.dumps({"readOnly":True,"stageRun":46898246939,"stageAttempt":1,"verifiedFiles":5,
                          "activeRevision":ACTIVE,"pendingOrders":counts[0],"unresolvedInstallmentCharges":counts[1],
                          "databaseWrites":0,"credentialsRead":False,"serviceChanges":0}, sort_keys=True))
        return 0 if counts == (0, 0) else 2
    finally:
        os.close(lock)

if __name__ == "__main__":
    try:
        sys.exit(inspect())
    except Exception as err:
        if type(err) is ValueError and str(err) in {
            "receipt-fields","stage-permissions","stage-size","stage-changed-during-read","stage-inventory",
            "stage-receipt","stage-digest","deploy-lock","active-service","database-identity","database-write-check",
        }:
            print("Read-only preflight stopped: " + str(err),file=sys.stderr)
        else:
            print("Read-only preflight stopped; private details suppressed.",file=sys.stderr)
        sys.exit(1)
