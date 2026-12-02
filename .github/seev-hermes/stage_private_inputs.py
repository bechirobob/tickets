"""Optional private custody of two canonical verify-only inputs between runners.

Use a separately approved public RSA certificate. Supply the authenticated
verify-only receipt on both sides and the original artifact member digest on
retrieval. The canonical successful verify-only job is still the evidence
authority. This module has no network client and performs no host operation.
"""
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import ssl
import stat
import subprocess
import tempfile

import stage_evidence as evidence


NAMES = {"provenance.json", "npm-audit.json"}
MAX_INPUT = 8 * 1024**2
MAX_ENVELOPE = 23 * 1024**2
SCHEMA = "tickets-seev-private-inputs/v1"


def require(value, reason):
    if not value:
        raise ValueError(reason)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def binding(receipt):
    require(isinstance(receipt, dict) and set(receipt) ==
            {"schema", "verify_only", "repository", "pins", "run", "attempt", "files"} and
            receipt["schema"] == "tickets-seev-stage/v1" and receipt["verify_only"] is True
            and receipt["repository"] == evidence.REPOSITORY and evidence.positive(receipt["run"])
            and evidence.positive(receipt["attempt"]) and isinstance(receipt["files"], dict)
            and set(receipt["files"]) == evidence.FILES
            and all(type(h) is str and re.fullmatch("[0-9a-f]{64}", h)
                    for h in receipt["files"].values()), "Invalid canonical receipt")
    evidence.pins(receipt["pins"])
    return sha(encode(receipt))


def read_regular(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as data:
        info = os.fstat(data.fileno())
        require(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= limit, "Invalid input file")
        raw = data.read(limit + 1)
        require(len(raw) == info.st_size, "Input file changed")
        return raw


def cms(args, raw):
    result = subprocess.run(["/usr/bin/openssl", "cms", *args], input=raw,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=60,
                            env={"PATH": "/usr/bin:/bin", "OPENSSL_CONF": os.devnull})
    require(result.returncode == 0, "CMS envelope operation refused")
    return result.stdout


def pinned_cert(source, fingerprint, temp):
    raw = read_regular(source, 65536).decode("ascii")
    der = ssl.PEM_cert_to_DER_cert(raw)
    require(type(fingerprint) is str and sha(der) == fingerprint, "Recipient certificate differs")
    # Use a frozen copy to ensure encryption uses the bytes we fingerprinted.
    cert = temp / "recipient.pem"
    cert.write_text(ssl.DER_cert_to_PEM_cert(der), encoding="ascii")
    return str(cert)


def seal_private_inputs(files, receipt, recipient_cert, recipient_sha256):
    """Return one DER envelope. Only ciphertext is suitable for retention."""
    receipt_hash = binding(receipt)
    require(set(files) == NAMES, "Unexpected private input inventory")
    payloads = {}
    for name in sorted(NAMES):
        raw = read_regular(files[name], MAX_INPUT)
        require(sha(raw) == receipt["files"][name], "Private input differs from receipt")
        payloads[name] = base64.b64encode(raw).decode("ascii")
    contents = encode({"schema": SCHEMA, "receipt_sha256": receipt_hash, "files": payloads})
    with tempfile.TemporaryDirectory() as tmp:
        cert = pinned_cert(recipient_cert, recipient_sha256, Path(tmp))
        return cms(["-encrypt", "-binary", "-outform", "DER", "-aes-256-gcm", "-recip", cert,
                    "-keyopt", "rsa_padding_mode:oaep", "-keyopt", "rsa_oaep_md:sha256",
                    "-keyopt", "rsa_mgf1_md:sha256"], contents)


def open_private_inputs(envelope, receipt, recipient_cert, recipient_sha256, recipient_key,
                        private_parent, *, envelope_sha256):
    """Publish the two exact plaintext files together inside an existing private directory."""
    receipt_hash = binding(receipt)
    require(isinstance(envelope, bytes) and 0 < len(envelope) <= MAX_ENVELOPE and
            sha(envelope) == envelope_sha256, "Envelope differs from authenticated custody artifact")
    root = Path(private_parent)
    info = root.lstat()
    require(stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700 and
            info.st_uid == os.geteuid(), "Private output directory required")
    with tempfile.TemporaryDirectory() as tmp:
        cert = pinned_cert(recipient_cert, recipient_sha256, Path(tmp))
        decoded = cms(["-decrypt", "-binary", "-inform", "DER", "-recip", cert,
                       "-inkey", str(recipient_key)], envelope)
    require(len(decoded) <= MAX_ENVELOPE, "Oversized decoded inputs")
    data = json.loads(decoded, object_pairs_hook=evidence.pairs)
    require(isinstance(data, dict) and set(data) == {"schema", "receipt_sha256", "files"} and
            data["schema"] == SCHEMA and data["receipt_sha256"] == receipt_hash and
            isinstance(data["files"], dict) and set(data["files"]) == NAMES,
            "Envelope belongs to another receipt or inventory")
    files = {}
    for name in sorted(NAMES):
        raw = base64.b64decode(data["files"][name], validate=True)
        require(0 < len(raw) <= MAX_INPUT and sha(raw) == receipt["files"][name],
                "Decrypted private input differs from receipt")
        files[name] = raw
    # No plaintext reaches disk until both files match the authenticated receipt.
    pending = Path(tempfile.mkdtemp(dir=root, prefix=".pending-"))
    dest = root / f"private-inputs-{receipt['run']}-{receipt['attempt']}"
    try:
        for name, raw in files.items():
            with os.fdopen(os.open(pending / name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as out:
                out.write(raw)
        lock = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX)
            require(not os.path.lexists(dest), "Custody inputs already published")
            pending.rename(dest)
        finally:
            os.close(lock)
    finally:
        if pending.exists():
            shutil.rmtree(pending)
    return dest
