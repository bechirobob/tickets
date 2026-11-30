"""Focused Shuko scope regression: no host access, deployment, or network."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

PARENT = Path(__file__).parent


def load(path):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


release = load(PARENT / 'code-release.py')
standby = load(PARENT / 'box_office_standby_boundary.py')


class ShukoReleaseTests(unittest.TestCase):
    def test_standby_and_host_pin_same_release(self):
        for key in ('SHUKO_LIVE', 'SHUKO_BASE_TREE', 'SHUKO_SNAPSHOT', 'SHUKO_SNAPSHOT_TREE', 'SHUKO_CONTROLS'):
            self.assertEqual(getattr(standby, key), getattr(release, key))

    def test_proof_inventory_and_configuration_are_exact(self):
        candidate = {'head_branch': release.SHUKO_BRANCH, 'event': 'workflow_dispatch',
                     'schema': 'tickets-parallel-candidate/v2', 'workflow_blob': release.SHUKO_WORKFLOW_BLOB}
        changes = sorted(release.SHUKO_BLOBS.keys() | release.SHUKO_CONTROLS)
        controls = dict(enable_crypto=False, enable_first_host=False, recover_prepared=False)

        def run(active=release.SHUKO_LIVE, changed=changes, evidence=candidate, **flags):
            release.verify_shuko_host_scope(active, changed, {'candidateVerification': evidence}, **(controls | flags))

        run()
        self.assertTrue(release.admitted_parallel_ref('workflow_dispatch', release.SHUKO_BRANCH))
        self.assertFalse(release.admitted_parallel_ref('push', release.SHUKO_BRANCH))
        for bad in [{'event': 'push'}, {'head_branch': release.DROP_ART_CANDIDATE_BRANCH},
                    {'workflow_blob': 'f' * 40}, {'schema': 'tickets-parallel-candidate-retry/v3'}]:
            with self.subTest(bad=bad), self.assertRaises(release.ReleaseError):
                run(evidence=candidate | bad)
        for changed in (changes[:-1], changes + changes[:1], changes + ['worker/payments.ts']):
            with self.subTest(changed=changed[-1]), self.assertRaises(release.ReleaseError):
                run(changed=changed)
        for flag in controls:
            with self.subTest(flag=flag), self.assertRaises(release.ReleaseError):
                run(**{flag: True})
        with self.assertRaises(release.ReleaseError):
            run(active=release.DROP_HOME_LIVE)


    def test_paid_inventory_and_candidate_do_not_accept_announcement_or_extras(self):
        evidence = {'head_branch': release.SHUKO_PAID_BRANCH, 'event': 'workflow_dispatch',
                    'schema': 'tickets-parallel-candidate/v2', 'workflow_blob': release.SHUKO_WORKFLOW_BLOB}
        changes = sorted(release.SHUKO_PAID_CHANGES)
        flags = dict(enable_crypto=False, enable_first_host=False, recover_prepared=False)
        run = lambda files, proof: release.verify_shuko_host_scope(
            release.SHUKO_LIVE, files, {'candidateVerification': proof}, **flags)
        run(changes, evidence)
        self.assertTrue(release.admitted_parallel_ref('workflow_dispatch', release.SHUKO_PAID_BRANCH))
        self.assertFalse(release.admitted_parallel_ref('push', release.SHUKO_PAID_BRANCH))
        with self.assertRaises(release.ReleaseError):
            run(changes, evidence | {'head_branch': release.SHUKO_BRANCH})
        with self.assertRaises(release.ReleaseError):
            run(changes + ['app/api/payments/seevplus/webhook/route.ts'], evidence)
        with self.assertRaises(release.ReleaseError):
            run(sorted(release.SHUKO_BLOBS.keys() | release.SHUKO_CONTROLS), evidence)

    def test_first_paid_push_uses_standby_exclusion(self):
        self.assertEqual(standby.SHUKO_PAID_CONTROL_DELTA, release.SHUKO_PAID_CONTROL_DELTA)
        self.assertEqual(standby.SHUKO_PAID_TREE, release.SHUKO_PAID_TREE)
        with patch.object(standby, 'tree', side_effect=[{}, {'lib/shuko-launch.ts': 1}]), \
                patch.object(standby, 'ancestor', return_value=True), \
                patch.object(standby, 'allow_cloudflare', return_value=False) as checked:
            self.assertFalse(standby.allow_shuko_paid_cloudflare(PARENT, before='before', head='head'))
            self.assertEqual(checked.call_args.kwargs['controls'], release.SHUKO_PAID_CONTROL_DELTA)
        with patch.object(standby, 'tree', side_effect=[{}, {'lib/shuko-launch.ts': 1}]), \
                patch.object(standby, 'ancestor', return_value=False), self.assertRaises(standby.BoundaryError):
            standby.allow_shuko_paid_cloudflare(PARENT, before='before', head='head')
