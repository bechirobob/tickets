"""Focused Shuko scope regression: no host access, deployment, or network."""
import importlib.util
from pathlib import Path
import unittest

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
