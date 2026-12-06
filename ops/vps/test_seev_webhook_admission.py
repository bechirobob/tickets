from pathlib import Path
import tempfile
import unittest

import seev_webhook_release as release


class ReviewClient:
    def __init__(self):
        repository = {"id": release.REPO_ID}
        self.pull = {"number": 500, "base": {"ref": "main", "repo": repository},
                     "head": {"ref": release.REVIEW_BRANCH, "repo": repository, "sha": "a" * 40},
                     "user": {"id": 1}, "draft": False, "state": "open", "merged": False}
        self.review = {"id": 1, "state": "APPROVED", "commit_id": "a" * 40,
                       "author_association": "OWNER", "submitted_at": "2026-12-06T17:00:00Z",
                       "user": {"id": release.OWNER_ID, "login": release.OWNER, "type": "User"}}
        self.reviews = [self.review]

    def api(self, endpoint):
        if endpoint == "pulls/500":
            return self.pull
        if endpoint == "pulls/500/reviews?per_page=100":
            return self.reviews
        raise AssertionError("Unexpected API endpoint")


class WebhookAdmissionTest(unittest.TestCase):
    def test_only_owner_approval_on_exact_revision_counts(self):
        client = ReviewClient()
        release.verify_approval(client, 500, merged=False)
        for replacement in ({"commit_id": "b" * 40}, {"state": "COMMENTED"},
                            {"user": {**client.review["user"], "id": 2}}):
            with self.subTest(replacement=replacement):
                client.reviews = [{**client.review, **replacement}]
                with self.assertRaisesRegex(ValueError, "Bob's formal approval"):
                    release.verify_approval(client, 500, merged=False)
        client.reviews = [client.review, {**client.review, "id": 2, "state": "DISMISSED"}]
        with self.assertRaisesRegex(ValueError, "Bob's formal approval"):
            release.verify_approval(client, 500, merged=False)

    def test_open_pull_cannot_authorize_activation(self):
        with self.assertRaisesRegex(ValueError, "land on main"):
            release.verify_approval(ReviewClient(), 500, merged=True)

    def test_dotenv_reads_only_one_literal(self):
        key = b"synthetic_" + b"x" * 33
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / ".env"
            path.write_bytes(b'UNRELATED=$(exit 1)\nexport SEEV_WEBHOOK_SECRET="' + key + b'" # note\n')
            self.assertEqual(release.dotenv_key(path), key + b"\n")
            path.write_bytes(path.read_bytes() + b"SEEV_WEBHOOK_SECRET=" + key + b"\n")
            with self.assertRaisesRegex(ValueError, "one SEEV_WEBHOOK_SECRET"):
                release.dotenv_key(path)
            path.write_bytes(b"SEEV_WEBHOOK_SECRET=$(cat /some/file)\n")
            with self.assertRaisesRegex(ValueError, "expected production format"):
                release.dotenv_key(path)


if __name__ == "__main__":
    unittest.main()
