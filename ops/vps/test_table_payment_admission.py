"""Exact-source and lock-only preflight tests; no live host or credentials."""
import io
import json
from pathlib import Path
import tarfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import test_code_release as existing
from test_parallel_admission import proof_fixture
from test_table_payment_migrations import SQL
import tickets_table_payments_pins as pins

release = existing.release
ROOT = Path(__file__).resolve().parents[2]


class TablePaymentAdmissionTests(unittest.TestCase):
    def setUp(self):
        self.base = release.GUEST_LIST_VISUAL_SOURCE
        self.source = pins.SOURCE
        self.tree = pins.TREE
        self.branch = pins.CANDIDATE_BRANCH
        self.flags = dict(enable_crypto=False, enable_first_host=False, recover_prepared=None, seev_webhook=False)
        self.plan = release.migration_plan(SQL)
        self.changed = ['app/example.ts', *SQL]
        self.inventory = [':100644 100644 ' + '1' * 40 + ' ' + '2' * 40 + ' M\tapp/example.ts',
                          *(f":000000 100644 {'0' * 40} {step['blob']} A\t{step['path']}" for step in self.plan)]
        self.pin = release.hashlib.sha256(('\n'.join(self.inventory) + '\n').encode()).hexdigest()
        self.lane = dict(head_branch=self.branch, event='workflow_dispatch', schema='tickets-parallel-candidate/v2',
                         workflow_blob=release.SEEV_RELEASE_BROWSER_WORKFLOW, audit_trusted_base=release.SEEV_RELEASE_LIVE)
        self.approval = dict(pullRequest=504, reviewedHead='a' * 40, reviewer='bechirobob', mergeCommit='b' * 40)
        self.proof = dict(candidateSha=self.source, sourceTree=self.tree, candidateTree=self.tree,
                          candidateRun=str(pins.BROWSER_RUN), candidateAttempt=1,
                          runtimeRun=str(pins.LINUX_RUN), runtimeAttempt=1,
                          candidateVerification=self.lane, tablePaymentApproval=self.approval,
                          tablePaymentInventory=self.inventory, migrations=self.plan)

    def scope(self, *, expected=None, source=None, proof=None, changed=None, flags=None):
        release.verify_table_payment_host_scope(
            self.base if expected is None else expected, self.source if source is None else source,
            self.proof if proof is None else proof, self.changed if changed is None else changed,
            run_id=str(pins.BROWSER_RUN), attempt='1', **(self.flags if flags is None else flags))

    def test_exact_git_inventory_and_direct_parent(self):
        if not (ROOT / '.git').exists():
            self.skipTest('The staged operator does not contain Git history.')
        with patch.object(release, 'git', side_effect=lambda *args: existing.checkout_git(ROOT, *args).decode().strip()):
            raw, paths = release.verify_table_payment_release_source(self.base, self.source)
            self.assertEqual(len(raw), pins.PATH_COUNT)
            self.assertIn(':100644 100644 be2227c4c1bd10ff2551136d39f7e8d560a6f0b0 '
                          '7284ed0cb7b8b2d911d11121b064d15479f1396d M\tstyles/ticket-editorial.css', raw)
            old = [line.replace('7284ed0cb7b8b2d911d11121b064d15479f1396d', '7fce8bbf669e3fdb72c230eb26d93a8f8d02e5da')
                   if line.endswith('\tstyles/ticket-editorial.css') else line for line in raw]
            self.assertEqual(release.hashlib.sha256(('\n'.join(old) + '\n').encode()).hexdigest(),
                             '9c42e60ae125f0aaa7b07b88d7c49067313765b0fdcf5d7f69648b108cdab89d')
            with self.assertRaisesRegex(release.ReleaseError, 'exact reviewed Git blob and mode inventory'):
                release.table_payment_inventory_paths(old)
            self.assertEqual([path for path in paths if path.startswith('drizzle/')], list(SQL))
            self.scope(proof={**self.proof, 'tablePaymentInventory': raw}, changed=paths)
            with self.assertRaisesRegex(release.ReleaseError, 'manual host admission'):
                release.vetted_changes(self.base, self.source)
        good = {'parents': self.source + ' ' + self.base, 'tree': self.tree, 'diff': '\n'.join(self.inventory)}
        for field, wrong in [('parents', self.source + ' ' + self.base + ' ' + 'a' * 40),
                             ('parents', self.source + ' ' + 'a' * 40), ('tree', '0' * 40)]:
            result = dict(good, **{field: wrong})
            with self.subTest(field=field, wrong=wrong), patch.object(
                    release, 'git', side_effect=lambda cmd, *args: result[{'rev-list': 'parents', 'rev-parse': 'tree', 'diff': 'diff'}[cmd]]), \
                    self.assertRaisesRegex(release.ReleaseError, 'sole parent and tree'):
                release.verify_table_payment_release_source(self.base, self.source)

    def test_dedicated_ref_does_not_change_historical_refs(self):
        self.assertTrue(release.admitted_parallel_ref('workflow_dispatch', self.branch))
        for event, branch in [('push', self.branch), ('pull_request', self.branch),
                              ('workflow_dispatch', 'release/tickets-table-payments-verified-20261206'),
                              ('workflow_dispatch', self.branch + '-other')]:
            self.assertFalse(release.admitted_parallel_ref(event, branch))
        self.assertTrue(release.admitted_parallel_ref('workflow_dispatch', release.GUEST_LIST_VISUAL_BRANCH))
        self.assertFalse(release.admitted_parallel_ref('push', release.GUEST_LIST_VISUAL_BRANCH))
        self.assertTrue(release.admitted_parallel_ref('push', 'improve/release-evidence-parallel-20261013'))

    def test_only_exact_scope_and_owner_receipt(self):
        with patch.object(release, 'TABLE_PAYMENT_DELTA', self.pin):
            self.scope(changed=self.changed[::-1])
            for key in ('candidateSha', 'sourceTree', 'candidateTree', 'candidateRun', 'candidateAttempt',
                        'runtimeRun', 'runtimeAttempt', 'candidateVerification', 'tablePaymentApproval',
                        'tablePaymentInventory', 'migrations'):
                with self.subTest(missing=key), self.assertRaises(release.ReleaseError):
                    self.scope(proof={name: val for name, val in self.proof.items() if name != key})
            for key, value in [('head_branch', release.GUEST_LIST_VISUAL_BRANCH), ('event', 'push'),
                               ('workflow_blob', '0' * 40), ('audit_trusted_base', self.base),
                               ('schema', 'tickets-parallel-candidate-retry/v3')]:
                with self.subTest(key=key), self.assertRaises(release.ReleaseError):
                    self.scope(proof=dict(self.proof, candidateVerification=dict(self.lane, **{key: value})))
            for key, value in [('reviewer', 'contributor'), ('pullRequest', True), ('mergeCommit', 'deadbeef'),
                               ('reviewedHead', self.source), ('mergeCommit', self.approval['reviewedHead'])]:
                with self.subTest(key=key), self.assertRaises(release.ReleaseError):
                    self.scope(proof=dict(self.proof, tablePaymentApproval=dict(self.approval, **{key: value})))
            for changed in (self.changed[:-1], self.changed + [self.changed[0]],
                            self.changed + ['ops/vps/code-release.py'], self.changed + ['drizzle/0076_other.sql']):
                with self.subTest(changed=changed), self.assertRaises(release.ReleaseError):
                    self.scope(changed=changed)
            for replacement in (self.inventory[0].replace('100644 100644', '100644 100755'),
                                self.inventory[0].replace('2' * 40, '3' * 40),
                                self.inventory[0].replace('1' * 40, '3' * 40)):
                with self.subTest(replacement=replacement), self.assertRaises(release.ReleaseError):
                    self.scope(proof=dict(self.proof, tablePaymentInventory=[replacement, *self.inventory[1:]]))
            # The concatenated digest alone cannot detect two records packed into
            # a single string to hide one path from changedFiles.
            with self.assertRaisesRegex(release.ReleaseError, 'blob and mode inventory'):
                self.scope(proof=dict(self.proof, tablePaymentInventory=[
                    '\n'.join(self.inventory[:2]), *self.inventory[2:]]), changed=self.changed[1:])
            for plan in (self.plan[::-1], self.plan[:-1], release.migration_plan([*SQL, *release.INSTALLMENT_MIGRATIONS])):
                with self.subTest(plan=plan), self.assertRaises(release.ReleaseError):
                    self.scope(proof=dict(self.proof, migrations=plan))
            for name in self.flags:
                with self.subTest(flag=name), self.assertRaises(release.ReleaseError):
                    self.scope(flags=dict(self.flags, **{name: True}))
            for key, error in [('candidateRun', 'exact manual browser'), ('runtimeRun', 'first-attempt Linux')]:
                with self.subTest(key=key), self.assertRaisesRegex(release.ReleaseError, error):
                    self.scope(proof=dict(self.proof, **{key: '123'}))
            with self.assertRaises(release.ReleaseError):
                self.scope(expected=release.SEEV_WEBHOOK_SOURCE)
            with self.assertRaises(release.ReleaseError):
                self.scope(source='0' * 40)

    def test_new_markers_fail_closed_even_when_other_identifiers_are_removed(self):
        other = '0' * 40
        scope = release.is_table_payment_host_release
        self.assertFalse(scope(other, other, {}, []))
        self.assertTrue(scope(self.base, other, {}, []))
        self.assertTrue(scope(other, self.source, {}, []))
        for proof in ({'candidateSha': self.source}, {'candidateTree': self.tree}, {'sourceTree': self.tree},
                      {'candidateVerification': self.lane}, {'tablePaymentApproval': None},
                      {'tablePaymentInventory': None}):
            with self.subTest(proof=proof):
                self.assertTrue(scope(other, other, proof, []))
        for migration in SQL:
            self.assertTrue(scope(other, other, {}, [migration]))

    def test_archive_uses_exact_regular_new_migration_bytes(self):
        def fixture(*, skipped=None, changed=None, mode=0o644):
            blob = io.BytesIO()
            with tarfile.open(fileobj=blob, mode='w') as archive:
                directory = tarfile.TarInfo('migrations')
                directory.type = tarfile.DIRTYPE
                archive.addfile(directory)
                for path, content in SQL.items():
                    if path == skipped:
                        continue
                    item = tarfile.TarInfo('migrations/' + Path(path).name)
                    item.mode = mode
                    if path == changed:
                        content += b'-- not the pinned blob\n'
                    item.size = len(content)
                    archive.addfile(item, io.BytesIO(content))
            blob.seek(0)
            return tarfile.open(fileobj=blob, mode='r:')

        with fixture() as archive:
            release.verify_table_payment_archive(archive, {item.name: item for item in archive})
        for params in ({'skipped': next(iter(SQL))}, {'changed': next(iter(SQL))}, {'mode': 0o755}):
            with self.subTest(params=params), fixture(**params) as archive, self.assertRaises(release.ReleaseError):
                release.verify_table_payment_archive(archive, {item.name: item for item in archive})

    def test_dedicated_preflight_is_verify_only(self):
        deployment = SimpleNamespace(source=self.source, expected=self.base, verify_exact_archive=Mock())
        self.assertEqual(release.Deployment.verify_table_payments(deployment),
                         dict(verified=self.source, previous=self.base, tablePaymentsOnly=True))
        deployment.verify_exact_archive.assert_called_once_with()
        deployment.source = '0' * 40
        with self.assertRaises(release.ReleaseError):
            release.Deployment.verify_table_payments(deployment)
        deployment.verify_exact_archive.assert_called_once_with()


class TablePaymentPreflightTests(existing.DeploymentFixture):
    def setUp(self):
        self.base = release.GUEST_LIST_VISUAL_SOURCE
        self.source = pins.SOURCE
        with patch.object(existing, 'OLD', self.base):
            super().setUp()
        self.audit_evidence_patch.stop()
        self.deployment.handoff.parent.chmod(0o700)
        self.audit = self.root / 'npm-audit.json'
        self.plan = release.migration_plan(SQL)
        self.inventory = [f":000000 100644 {'0' * 40} {step['blob']} A\t{step['path']}" for step in self.plan]
        inventory_pin = release.hashlib.sha256(('\n'.join(self.inventory) + '\n').encode()).hexdigest()
        pin = patch.object(release, 'TABLE_PAYMENT_DELTA', inventory_pin)
        pin.start()
        self.addCleanup(pin.stop)
        # Synthetic proof/host fixture, never used as evidence for the real runs.
        tree = pins.TREE
        run = str(pins.BROWSER_RUN)
        lane = proof_fixture()
        binding = dict(source_sha=self.source, source_tree=tree, workflow_sha=self.source,
                       audit_trusted_base=release.SEEV_RELEASE_LIVE)
        lane.update(binding, event='workflow_dispatch', head_branch=release.TABLE_PAYMENT_BRANCH,
                    workflow_blob=release.SEEV_RELEASE_BROWSER_WORKFLOW, run_id=pins.BROWSER_RUN, run_attempt=1)
        lane['artifact']['name'] = f'browser-build-{run}-1'
        for receipt in lane['receipts']:
            receipt.update(binding, run_id=run, run_attempt='1')
        self.proof.update(source=self.source, expectedActive=self.base, candidateTree=tree, sourceTree=tree,
                          candidateSha=self.source, repository='bechirobob/tickets', candidateRun=run, candidateAttempt=1,
                          runtimeRun=str(pins.LINUX_RUN), runtimeAttempt=1, candidateVerification=lane,
                          tablePaymentInventory=self.inventory, changedFiles=list(SQL), migrations=self.plan,
                          tablePaymentApproval=dict(pullRequest=504, reviewedHead='a' * 40,
                                                    reviewer='bechirobob', mergeCommit='b' * 40))

    def preflight_inputs(self, *, low=0, status='clean'):
        report = {'metadata': {'vulnerabilities': dict(info=0, low=low, moderate=0, high=0, critical=0, total=low)},
                  'vulnerabilities': {}}
        raw = json.dumps(report).encode()
        release.atomic_write(self.audit, raw)
        self.proof['dependencyAudit'] = dict(reportSha256=release.hashlib.sha256(raw).hexdigest(),
                                             size=len(raw), status=status, npmExitCode=int(status != 'clean'))
        release.write_json(self.provenance, self.proof)
        deployment = self.new_deployment(source=self.source, expected=self.base, audit_report=self.audit)
        deployment.run_id = str(pins.BROWSER_RUN)
        return deployment

    def test_preflight_honors_full_v2_proof_audit_and_no_writes(self):
        deployment = self.preflight_inputs()
        with deployment.deployment_lock():
            deployment.preflight()
        self.assertEqual(deployment.migrations, self.plan)
        self.assertEqual(self.system.restarts, 0)
        self.assertFalse(deployment.release.exists())
        self.assertFalse(deployment.snapshot.exists())
        self.assertEqual(deployment.journal.read_bytes(), self.journal_before)
        self.assertEqual(deployment.config.read_bytes(), self.config_before)
        for low, status, error in ((1, 'clean', 'clean raw audit'),
                                   (0, 'known-advisory-exception', 'without exception')):
            with self.subTest(low=low, status=status), self.assertRaisesRegex(release.ReleaseError, error):
                self.preflight_inputs(low=low, status=status).preflight()
        del self.proof['candidateVerification']
        with self.assertRaisesRegex(release.ReleaseError, 'exact manual browser'):
            self.preflight_inputs().preflight()

    def test_apply_rechecks_lane_inside_lock_before_unpacking(self):
        uid = release.os.geteuid()
        deployment = self.preflight_inputs()
        with deployment.deployment_lock():
            deployment.preflight()
        self.proof['runtimeRun'] = '123'
        deployment = self.preflight_inputs()
        file_check = deployment.file
        def verify_lock_for_proof(*args, **kwargs):
            if args[0] == deployment.provenance:
                self.assertIsNotNone(deployment._deployment_lock_fd)
            with patch.object(release.os, 'geteuid', return_value=uid):
                return file_check(*args, **kwargs)
        with patch.object(release.os, 'geteuid', return_value=0), \
             patch.object(deployment, 'file', side_effect=verify_lock_for_proof), \
             patch.object(deployment, 'unpack') as unpack, \
             self.assertRaisesRegex(release.ReleaseError, 'first-attempt Linux runtime evidence'):
            deployment.apply()
        unpack.assert_not_called()
        self.assertEqual(self.system.restarts, 0)
        self.assertFalse(deployment.release.exists())
        self.assertFalse(deployment.snapshot.exists())
