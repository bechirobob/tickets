"""Exercise the private-byte custody transport with disposable local certificate fixtures."""
import base64
import hashlib
import json
import os
from pathlib import Path
import ssl
import stat
import subprocess
import sys
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import stage_private_inputs as custody
from test_stage_evidence import make_inputs, stage


def disposable_recipient(root, name):
    cert, key = root / (name + ".pem"), root / (name + ".key")
    # Synthetic recipient exists only inside this test's private temp directory.
    subprocess.run(["/usr/bin/openssl", "req", "-x509", "-newkey", "rsa:2048", "-noenc",
                    "-keyout", key, "-out", cert, "-subj", "/CN=Synthetic-" + name, "-days", "1"],
                   env={"PATH": "/usr/bin:/bin", "OPENSSL_CONF": os.devnull},
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, check=True, timeout=30)
    key.chmod(0o600)
    return cert, key, custody.sha(ssl.PEM_cert_to_DER_cert(cert.read_text()))


class PrivateInputsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        root = tempfile.TemporaryDirectory()
        cls.addClassCleanup(root.cleanup)
        cls.recipient = disposable_recipient(Path(root.name), "A")
        cls.other = disposable_recipient(Path(root.name), "B")

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.dest = root / "output"
        self.dest.mkdir(mode=0o700)
        pins, dispatch, files = make_inputs(root)
        files["npm-audit.json"].write_bytes(b'{ "marker" : "custody-fixture-private" }\r\n')
        proof = json.loads(files["provenance.json"].read_bytes())
        proof["dependencyAudit"]["reportSha256"] = custody.sha(files["npm-audit.json"].read_bytes())
        files["provenance.json"].write_bytes(json.dumps(proof, indent=2).encode() + b"\n\n")
        self.receipt = stage.export_receipt(files, pins, dispatch)
        self.files = {name: files[name] for name in custody.NAMES}
        self.cert, self.key, self.fp = self.recipient
        self.envelope = custody.seal_private_inputs(self.files, self.receipt, self.cert, self.fp)

    def open(self, **args):
        options = dict(envelope=self.envelope, receipt=self.receipt, recipient_cert=self.cert,
                       recipient_sha256=self.fp, recipient_key=self.key, private_parent=self.dest,
                       envelope_sha256=custody.sha(self.envelope))
        return custody.open_private_inputs(**(options | args))

    def test_survives_runner_deletion_and_preserves_private_bytes(self):
        # Assert OpenSSL recognizes authenticated enveloping and the fixed cipher.
        meta = subprocess.check_output(["/usr/bin/openssl","cms","-cmsout","-print","-inform","DER"],
                                       input=self.envelope, stderr=subprocess.DEVNULL)
        self.assertIn(b"id-smime-ct-authEnvelopedData", meta)
        self.assertIn(b"aes-256-gcm", meta.lower())
        self.assertNotIn(b"custody-fixture-private", self.envelope)
        self.assertNotIn(b"provenance.json", self.envelope)
        original = {name: path.read_bytes() for name, path in self.files.items()}
        for path in self.files.values():
            path.unlink()
        sealed = self.open()
        self.assertEqual(set(original), {p.name for p in sealed.iterdir()})
        for name, data in original.items():
            self.assertEqual((sealed / name).read_bytes(), data)
            self.assertEqual(stat.S_IMODE((sealed / name).stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(sealed.stat().st_mode), 0o700)
        with self.assertRaises(ValueError):
            self.open()

    def test_rejects_substitution_bad_recipient_and_changed_receipt(self):
        mutated = self.envelope[:-1] + bytes([self.envelope[-1] ^ 1])
        for options in (dict(envelope_sha256="0"*64), dict(recipient_cert=self.other[0]),
                        dict(recipient_key=self.other[1]),
                        dict(envelope=mutated, envelope_sha256=custody.sha(mutated)),
                        dict(receipt=self.receipt | {"attempt": self.receipt["attempt"] + 1})):
            with self.subTest(test=list(options)), self.assertRaises(ValueError):
                self.open(**options)
            self.assertEqual(list(self.dest.iterdir()), [])

    def test_producer_requires_both_exact_inputs(self):
        for mapping in ({}, dict(self.files, extra=self.files["npm-audit.json"]),
                        {"provenance.json": self.files["provenance.json"]}):
            with self.assertRaises(ValueError):
                custody.seal_private_inputs(mapping, self.receipt, self.cert, self.fp)
        with self.assertRaises(ValueError):
            custody.seal_private_inputs(self.files, self.receipt, self.cert, "0" * 64)
        self.files["provenance.json"].write_bytes(b"changed")
        with self.assertRaises(ValueError):
            custody.seal_private_inputs(self.files, self.receipt, self.cert, self.fp)

    def test_verified_decryption_never_publishes_partial_or_tampered_pair(self):
        contents = {k:base64.b64encode(p.read_bytes()).decode() for k,p in self.files.items()}
        for files in ({"npm-audit.json": contents["npm-audit.json"]}, contents | {"extra":"eA=="},
                      contents | {"provenance.json":"eA=="}):
            raw = custody.encode({"schema":custody.SCHEMA, "receipt_sha256":custody.binding(self.receipt),
                                  "files":files})
            der = custody.cms(["-encrypt","-binary","-outform","DER","-aes-256-gcm","-recip",str(self.cert)],raw)
            with self.assertRaises(ValueError):
                self.open(envelope=der, envelope_sha256=custody.sha(der))
            self.assertEqual(list(self.dest.iterdir()), [])

    def test_rejects_nonprivate_destination(self):
        self.dest.chmod(0o755)
        with self.assertRaisesRegex(ValueError, "Private output directory required"):
            self.open()
        self.assertEqual(list(self.dest.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
