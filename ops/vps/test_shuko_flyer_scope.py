"""Offline release-scope checks; no host or provider access."""
import unittest
from unittest.mock import patch
from test_shuko_release import release


class ShukoFlyerScopeTests(unittest.TestCase):
    def test_only_the_authenticated_flyer_attempt_clears_the_host_scope(self):
        lane = dict(head_branch=release.SHUKO_FLYER_BRANCH, event='workflow_dispatch',
                    schema='tickets-parallel-candidate/v2', workflow_blob=release.SHUKO_FLYER_WORKFLOW)
        files = sorted(release.SHUKO_FLYER_CHANGED)
        flags = dict(enable_crypto=False, enable_first_host=False, recover_prepared=False)
        run = lambda paths, proof, overrides: release.verify_shuko_flyer_host_scope(
            release.SHUKO_FLYER_LIVE, paths, dict(candidateVerification=proof), **(flags | overrides))
        run(files, lane, {})
        for changes, evidence, overrides in (
            (files + ['lib/paystack.ts'], lane, {}),
            (files + [files[0]], lane, {}),
            (files, lane | dict(workflow_blob='0' * 40), {}),
            (files, lane | dict(head_branch='main'), {}),
            (files, lane | dict(event='push'), {}),
            (files, lane, dict(enable_crypto=True)),
            (files, lane, dict(enable_first_host=True)),
            (files, lane, dict(recover_prepared=True)),
        ):
            with self.subTest(changes=changes, evidence=evidence, overrides=overrides):
                with self.assertRaises(release.ReleaseError):
                    run(changes, evidence, overrides)

    def test_focused_branch_is_never_admitted_on_an_ordinary_push(self):
        self.assertTrue(release.admitted_parallel_ref('workflow_dispatch', release.SHUKO_FLYER_BRANCH))
        self.assertFalse(release.admitted_parallel_ref('push', release.SHUKO_FLYER_BRANCH))
