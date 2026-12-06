from pathlib import Path
import tempfile
from types import SimpleNamespace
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

    def test_first_attempt_timestamp_requires_the_same_authenticated_workflow(self):
        start = "2026-12-06T15:21:37Z"
        repository = {"id": release.REPO_ID}
        run = dict(id=release.BROWSER_RUN, run_attempt=1, head_sha=release.SOURCE,
                   head_branch=release.CANDIDATE_BRANCH, path=release.collector.WORKFLOW,
                   event="workflow_dispatch", status="completed", conclusion="success",
                   created_at="2026-12-06T15:21:38Z", run_started_at=start,
                   updated_at="2026-12-06T15:52:38Z", repository=repository, head_repository=repository)
        workflow = {**run, "created_at": start}

        def workflow_record(endpoint):
            self.assertEqual(endpoint, f"actions/runs/{release.BROWSER_RUN}")
            return workflow

        client = SimpleNamespace(api=workflow_record)
        self.assertEqual(release.browser_run_timestamps(client, run), workflow)
        self.assertIs(release.browser_run_timestamps(None, workflow), workflow)
        for field, value in (("head_sha", "a" * 40), ("run_attempt", 2), ("created_at", run["created_at"]),
                             ("head_repository", {"id": 1})):
            with self.subTest(field=field):
                old = workflow[field]
                workflow[field] = value
                with self.assertRaisesRegex(ValueError, "cannot be reconciled"):
                    release.browser_run_timestamps(client, run)
                workflow[field] = old
        with self.assertRaisesRegex(ValueError, "cannot be reconciled"):
            release.browser_run_timestamps(client, {**run, "created_at": "2026-12-06T15:21:39Z"})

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
