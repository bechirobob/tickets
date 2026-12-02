#!/usr/bin/env python3
"""Download the pinned proposal and verify its harmless custody challenge on Benjamin's Parrot."""
import argparse
import fcntl
import hashlib
import importlib
import io
import json
import os
from pathlib import Path
import pwd
import re
import resource
import shutil
import socket
import ssl
import stat
import subprocess
import sys
import tempfile
import tarfile
import zipfile

HERE = Path(__file__).resolve().parent
OWNER = "bechirob"
CERT_BLOB = "446d62412be4fc754c3ef66315e4d443e3dd312d"
CERT_DER_SHA256 = "951dd64f6cee46c94290bc50fe219e999ceb1229cd325b4073df8acf904fe3e3"
COMMITMENT = "9e1a3b13812bbaf99ecb6fbca8f8f2485bb88a7498dc99300a513305e65df2c1"
MANIFEST_SHA256 = "520f920fcd085b5551b6f325f90e5720cab50e6713f04086210e455b683a81d1"
ZIP_SHA256 = "adf40380f5f0e7d260baaea206d53f4cce8a46ad5dd9ad5316c6a8b646fb48d6"
AGE_SHA256 = "6626cb0c408c915ed7a0142e07a372407b7026acc851ae9850bdfed17f5707af"
AGE_ARCHIVE_SHA256 = "63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd"
KEY_ID = 152929397
FINGERPRINT = "SHA256:hXu/kupAbbTBmDLy5kWyvSMruqnznRKZwhoAdh1V2bA"
SIZES = {"recipient.pem": 65536, "report-key.age": 65536, "challenge.cms": 2**20,
         "stage-receipt.json": 65536}
MODULES = {"stage_evidence": "ab56a87774974027a60b6c3de055c44d412127ab",
           "stage_private_inputs": "9aa1b6886f9c6b8df7bb678282e31f5757dea3a0"}


class Refused(ValueError):
    pass


def require(ok, reason):
    if not ok:
        raise Refused(reason)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def git_blob(raw):
    return hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()


def read(path, maximum):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as handle:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= maximum, "Unexpected file size/type")
        data = handle.read(maximum + 1)
        require(len(data) == info.st_size, "File changed during verification")
        return data


def checked_json(raw):
    def unique(pairs):
        value = dict(pairs)
        require(len(value) == len(pairs), "Duplicate JSON field")
        return value
    return json.loads(raw, object_pairs_hook=unique)


def download(arguments, maximum, directory):
    # A GitHub CLI failure or an oversized response leaves only temporary public bytes.
    with tempfile.TemporaryFile(dir=directory) as target:
        subprocess.run(["/usr/bin/gh", *arguments], cwd=directory, stdout=target, stdin=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, check=True, timeout=600,
                       env={**os.environ, "GH_HOST": "github.com", "GH_PROMPT_DISABLED": "1"},
                       preexec_fn=lambda: resource.setrlimit(resource.RLIMIT_FSIZE, (maximum, maximum)))
        target.seek(0)
        return target.read(maximum + 1)


def zip_inputs(raw):
    require(len(raw) == 7976 and sha(raw) == ZIP_SHA256, "Original proposal ZIP pin differs")
    sizes = SIZES | {"manifest.json": 65536}
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        require(sorted(archive.namelist()) == sorted(sizes), "Unexpected ZIP members")
        for item in archive.infolist():
            require(0 < item.file_size <= sizes[item.filename], "Oversized ZIP member")
        return {name: archive.read(name) for name in sizes}


def inputs(artifact_dir, directory):
    sizes = SIZES | {"manifest.json": 65536}
    if artifact_dir is None:
        raw_zip = download(["api", "--hostname", "github.com",
                            "repos/bechirobob/tickets/actions/artifacts/15576353798/zip"], 7976, directory)
        files = zip_inputs(raw_zip)
    else:
        require({p.name for p in artifact_dir.iterdir()} == set(sizes), "Unexpected offline packet members")
        files = {name: read(artifact_dir / name, cap) for name, cap in sizes.items()}
    raw = files.pop("manifest.json")
    require(sha(raw) == MANIFEST_SHA256, "Reviewed manifest digest differs")
    manifest = checked_json(raw)
    require((manifest["proposal_run"], manifest["proposal_attempt"]) == (46823975870, 1)
            and manifest["owner_login"] == "bechirobob" and manifest["owner_ssh_key_id"] == KEY_ID
            and manifest["owner_ssh_fingerprint"] == FINGERPRINT, "Unexpected recovery identity")
    require(manifest["files"] == {name: sha(data) for name, data in files.items()},
            "Artifact members differ from the reviewed manifest")
    der = ssl.PEM_cert_to_DER_cert(files["recipient.pem"].decode("ascii"))
    require(git_blob(files["recipient.pem"]) == CERT_BLOB == manifest["certificate_blob"]
            and sha(der) == CERT_DER_SHA256 == manifest["certificate_der_sha256"]
            and COMMITMENT == manifest["response_commitment"]
            and AGE_SHA256 == manifest["age_binary_sha256"], "Reviewed public pins differ")
    return files | {"manifest.json": raw}


def downloaded_age(directory):
    archive = download(["release", "download", "v1.4.0", "--repo", "github.com/FiloSottile/age",
                        "--pattern", "age-v1.4.0-linux-amd64.tar.gz", "--output", "-"], 19429511, directory)
    require(len(archive) == 19429511 and sha(archive) == AGE_ARCHIVE_SHA256, "Official age archive pin differs")
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as tar:
        item = tar.getmember("age/age")
        require(item.isfile() and item.size == 7020545, "Unexpected age executable")
        with tar.extractfile(item) as source:
            binary = source.read()
    require(sha(binary) == AGE_SHA256, "Official age executable pin differs")
    target = directory / "age"
    target.write_bytes(binary)
    target.chmod(0o700)
    return target


def open_challenge(identity, age, files, ram):
    # These exact module blobs were reviewed at fc6ed0e. A shallow checkout works.
    for name, blob in MODULES.items():
        code = read(HERE / (name + ".py"), 2**20)
        require(git_blob(code) == blob, "Unexpected rehearsal implementation")
        (ram / (name + ".py")).write_bytes(code)
    sys.path.insert(0, str(ram))
    custody = importlib.import_module("stage_private_inputs")
    require(identity.is_absolute() and age.is_absolute(), "Use explicit absolute executable and identity paths")
    key_stat = identity.lstat()
    require(stat.S_ISREG(key_stat.st_mode) and key_stat.st_uid == os.getuid()
            and stat.S_IMODE(key_stat.st_mode) in (0o400, 0o600), "Unsafe owner identity file")
    fd = os.open(age, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as binary:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid in (0, os.getuid())
                and info.st_mode & 0o111 and not info.st_mode & 0o022 and info.st_size <= 100 * 2**20
                and hashlib.file_digest(binary, "sha256").hexdigest() == AGE_SHA256, "Unreviewed age executable")
        # The vetted age executable alone opens Benjamin's specified SSH identity.
        # The unwrapped report recipient exists only on protected tmpfs.
        key = ram / "report-recipient.key"
        with key.open("xb") as out:
            subprocess.run([f"/proc/self/fd/{fd}", "--decrypt", "-i", identity], input=files["report-key.age"],
                           stdout=out, check=True, timeout=300, env={"PATH": "/usr/bin:/bin", "TMPDIR": str(ram)},
                           pass_fds=(fd,))
    cert = ram / "recipient.pem"
    cert.write_bytes(files["recipient.pem"])
    restored = custody.open_private_inputs(files["challenge.cms"], checked_json(files["stage-receipt.json"]),
                cert, CERT_DER_SHA256, key, ram, envelope_sha256=sha(files["challenge.cms"]))
    challenge = checked_json(read(restored / "npm-audit.json", 65536))["challenge"]
    require(type(challenge) is str and re.fullmatch(r"[0-9a-f]{64}", challenge), "Incorrect challenge")
    response = sha(b"becore-report-custody-owner-v1\x00" + bytes.fromhex(challenge))
    require(sha(bytes.fromhex(response)) == COMMITMENT, "Owner challenge commitment differs")
    return response


def store_wrapped(home, fingerprint, files):
    parent = home
    info = home.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid()
            and not info.st_mode & 0o022, "Unsafe owner home")
    for part in (".local", "share", "becore", "tickets", "report-custody"):
        parent /= part
        parent.mkdir(mode=0o700, exist_ok=True)
        info = parent.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid()
                and not info.st_mode & 0o022, "Unsafe custody directory")
    require(stat.S_IMODE(parent.stat().st_mode) == 0o700, "The custody root must be private")
    lock = os.open(parent, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX)
        dest = parent / fingerprint
        if os.path.lexists(dest):
            info = dest.lstat()
            require(stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700
                    and info.st_uid == os.getuid() and {p.name for p in dest.iterdir()} == set(files),
                    "Existing owner custody differs")
            for name, data in files.items():
                file = dest / name
                info = file.lstat()
                require(info.st_uid == os.getuid() and info.st_nlink == 1 and stat.S_IMODE(info.st_mode) == 0o600
                        and read(file, len(data)) == data, "Existing custody bytes or permissions differ")
            return
        pending = Path(tempfile.mkdtemp(dir=parent, prefix=".incoming-"))
        try:
            for name, data in files.items():
                with (pending / name).open("xb") as out:
                    out.write(data)
                    out.flush()
                    os.fsync(out.fileno())
            dfd = os.open(pending, os.O_DIRECTORY)
            try:
                os.fsync(dfd)
            finally:
                os.close(dfd)
            pending.rename(dest)
            os.fsync(lock)
        finally:
            if pending.exists():
                shutil.rmtree(pending)
    finally:
        os.close(lock)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--identity", type=Path, required=True, help="Absolute path to Benjamin's existing SSH identity")
    parser.add_argument("--artifact-dir", type=Path, help="Offline directory containing the five verified packet members")
    parser.add_argument("--age", type=Path, help="Absolute path to the pinned age v1.4.0 Linux AMD64 executable")
    args = parser.parse_args()
    require(sys.flags.isolated and sys.dont_write_bytecode, "Invoke with python3 -IB")
    owner = pwd.getpwuid(os.getuid())
    require(os.getuid() == os.geteuid() != 0 and owner.pw_name == OWNER
            and socket.gethostname().lower() == "parrot", "Run at Benjamin's bechirob account on Parrot")
    require(sys.stdin.isatty() and sys.stdout.isatty() and sys.stderr.isatty(), "Use Benjamin's private terminal")
    require(subprocess.check_output(["/usr/bin/findmnt","-n","-o","FSTYPE","-T","/dev/shm"],
                                    text=True, timeout=10).strip() == "tmpfs", "Protected tmpfs required")
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    with tempfile.TemporaryDirectory(prefix="becore-public-proof-") as workspace:
        directory = Path(workspace)
        files = inputs(args.artifact_dir, directory)
        age = args.age or downloaded_age(directory)
        with tempfile.TemporaryDirectory(dir="/dev/shm", prefix="becore-owner-receipt-") as temp:
            response = open_challenge(args.identity, age, files, Path(temp))
    store_wrapped(Path(owner.pw_dir), CERT_DER_SHA256, files)
    print(json.dumps({"certificate_blob": CERT_BLOB, "certificate_der_sha256": CERT_DER_SHA256,
                      "owner_challenge_response": response}, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, TypeError, KeyError, OSError, tarfile.TarError, zipfile.BadZipFile, subprocess.SubprocessError) as error:
        print("Acceptance stopped: " + (str(error) if isinstance(error, Refused) else type(error).__name__),
              file=sys.stderr)
        sys.exit(1)
