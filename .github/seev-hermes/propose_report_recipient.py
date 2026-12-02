"""Prepare one candidate for owner review. Only encrypted or public files leave tmpfs."""
import base64
import hashlib
import json
import os
from pathlib import Path
import resource
import secrets
import shutil
import ssl
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import stage_private_inputs as custody
from test_stage_evidence import make_inputs, stage

BASE = "fc6ed0e5a5e2795c724f8d078e6313da678521cb"
BRANCH = "refs/heads/rehearsal/seev-report-recipient-proof-20261202"
KEY_ID = 152929397
FINGERPRINT = "SHA256:hXu/kupAbbTBmDLy5kWyvSMruqnznRKZwhoAdh1V2bA"


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def check(ok, message):
    if not ok:
        raise ValueError(message)


def run(*args, data=None):
    return subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          timeout=60, check=True, env={"PATH": "/usr/bin:/bin", "OPENSSL_CONF": os.devnull}).stdout


def prepare(age, public_inventory, output):
    check(os.environ["GITHUB_REPOSITORY_ID"] == "1330037012" and os.environ["GITHUB_REPOSITORY"] == "bechirobob/tickets"
          and os.environ["GITHUB_REF"] == BRANCH and os.environ["GITHUB_EVENT_NAME"] == "push"
          and os.environ["GITHUB_RUN_ATTEMPT"] == "1", "Wrong rehearsal identity")
    check(run("git", "rev-parse", "HEAD^").decode().strip() == BASE
          and run("git", "rev-parse", "HEAD").decode().strip() == os.environ["GITHUB_SHA"],
          "Rehearsal source changed")
    keys = [entry["key"] for entry in json.loads(public_inventory.read_bytes()) if entry["id"] == KEY_ID]
    check(len(keys) == 1, "Expected owner's registered public identity")
    fields = keys[0].split()
    check(len(fields) in (2,3) and fields[0] == "ssh-ed25519" and
          "SHA256:" + base64.b64encode(hashlib.sha256(base64.b64decode(fields[1], validate=True)).digest()).decode().rstrip("=")
          == FINGERPRINT, "Published owner identity changed")
    owner_public = " ".join(fields[:2])
    check(run("stat", "-f", "-c", "%T", "/dev/shm").strip() == b"tmpfs", "Private tmpfs unavailable")
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.umask(0o077)
    output.mkdir(mode=0o700)
    with tempfile.TemporaryDirectory(dir="/dev/shm") as name:
        area = Path(name)
        key, cert = area/"report.pem", output/"recipient.pem"
        run("/usr/bin/openssl","req","-new","-x509","-newkey","rsa:3072","-noenc","-sha256","-days","14",
            "-subj","/CN=BeCore Tickets private build reports 20261202",
            "-addext","basicConstraints=critical,CA:FALSE","-addext","keyUsage=critical,keyEncipherment",
            "-keyout",str(key),"-out",str(cert))
        cert_pin = sha(ssl.PEM_cert_to_DER_cert(cert.read_text()))
        cert_blob = run("git","hash-object",str(cert)).decode().strip()
        run(str(age),"-r",owner_public,"-o",str(output/"report-key.age"),str(key))
        wrapped = (output/"report-key.age").read_bytes()
        check(wrapped.startswith(b"age-encryption.org/v1\n-> ssh-ed25519 ") and
              b"PRIVATE KEY" not in wrapped, "Unexpected escrow format")

        expected, dispatch, inputs = make_inputs(area)
        challenge = secrets.token_hex(32)
        inputs["npm-audit.json"].write_text(json.dumps({"purpose":"harmless report custody proof","challenge":challenge}))
        proof = json.loads(inputs["provenance.json"].read_bytes())
        proof["dependencyAudit"]["reportSha256"] = sha(inputs["npm-audit.json"].read_bytes())
        inputs["provenance.json"].write_text(json.dumps(proof))
        receipt = stage.export_receipt(inputs, expected, dispatch)
        (output/"stage-receipt.json").write_text(json.dumps(receipt,sort_keys=True)+"\n")
        private = {n: inputs[n] for n in custody.NAMES}
        cipher = custody.seal_private_inputs(private, receipt, cert, cert_pin)
        (output/"challenge.cms").write_bytes(cipher)
        for path in private.values():
            path.unlink()
        restored = custody.open_private_inputs(cipher,receipt,cert,cert_pin,key,area,envelope_sha256=sha(cipher))
        check(all(sha((restored/n).read_bytes()) == receipt["files"][n] for n in private),"Recovery digest mismatch")
        recovered = json.loads((restored/"npm-audit.json").read_bytes())["challenge"]
        check(recovered == challenge, "Challenge mismatch")
        response = hashlib.sha256(b"becore-report-custody-owner-v1\x00"+bytes.fromhex(recovered)).digest()
        commitment = sha(response)
        key.unlink()
    names = {"recipient.pem","report-key.age","challenge.cms","stage-receipt.json"}
    check({x.name for x in output.iterdir()} == names, "Unexpected output")
    manifest = dict(schema="becore/report-recipient-proposal/v1",files={n:sha((output/n).read_bytes()) for n in sorted(names)},
                    certificate_blob=cert_blob,certificate_der_sha256=cert_pin,owner_login="bechirobob",
                    owner_ssh_key_id=KEY_ID,owner_ssh_fingerprint=FINGERPRINT,response_commitment=commitment,
                    proposal_run=int(os.environ["GITHUB_RUN_ID"]),proposal_attempt=1,
                    proposal_sha=os.environ["GITHUB_SHA"],base_sha=BASE,
                    age_binary_sha256=sha(age.read_bytes()),nonproduction_decryption="both original report digests matched")
    (output/"manifest.json").write_text(json.dumps(manifest,sort_keys=True,indent=2)+"\n")
    print("Harmless challenge decrypted and both original digests matched; owner recovery is pending.")
    print("Public certificate Git blob",cert_blob)
    print("Public certificate DER SHA-256",cert_pin)


if __name__ == "__main__":
    prepare(*(Path(arg).resolve() for arg in sys.argv[1:]))
