"""Local boundary tests. Synthetic transaction inputs use deliberately wrong pins."""

from copy import deepcopy
from itertools import chain, repeat
import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

import test_code_release as existing
from test_parallel_admission import proof_fixture
from test_tickets_table_payments_release import FakeGitHub, OWNER, OTHER, REPO, opinion
import vip_presentation_release as lane
from vip_presentation_release import collector, pins

release = existing.release
ROOT = Path(__file__).resolve().parents[2]


class SourceAndWorkflowTests(unittest.TestCase):
    def test_exact_git_inventory_and_dedicated_ref(self):
        if not (ROOT / '.git').exists():
            self.skipTest('Staged operator layout has no Git history.')
        raw, paths = lane.source_inventory()
        self.assertEqual(len(paths), 15)
        self.assertEqual(release.vip_presentation_inventory_paths(raw), paths)
        self.assertEqual(release.migration_plan(paths), [])
        for inventory in (raw[:-1], [*raw, raw[-1]], ['\n'.join(raw[:2]), *raw[2:]],
                          [raw[0].replace('100644', '100755', 1), *raw[1:]], raw[::-1]):
            with self.subTest(count=len(inventory)), self.assertRaises(release.ReleaseError):
                release.vip_presentation_inventory_paths(inventory)
        self.assertFalse(release.admitted_parallel_ref('workflow_dispatch', pins.CANDIDATE_BRANCH))
        with self.assertRaisesRegex(release.ReleaseError, 'dedicated manual host admission'):
            release.vetted_changes(pins.BASE, pins.SOURCE)

    def test_literal_cloudflare_exclusions_preserve_exact_previous_bytes(self):
        raw = (ROOT / pins.DEPLOY).read_bytes()
        prior = raw.replace(pins.DEPLOY_ADDITION, b'', 1)
        lane.verify_deploy_overlay(raw, prior)
        for corrupted in (raw.replace(b"'ops/vps/vip_presentation_release.py'", b"'ops/vps/**'"),
                          raw.replace(b'cancel-in-progress: false', b'cancel-in-progress: true')):
            with self.assertRaises(collector.CollectionError):
                lane.verify_deploy_overlay(corrupted, prior)

    def test_pins_are_consistent_with_standalone_host(self):
        for host, local in [('BASE', 'BASE'), ('SOURCE', 'SOURCE'), ('TREE', 'TREE'), ('BRANCH', 'CANDIDATE_BRANCH'),
                            ('DELTA', 'DELTA'), ('LINUX_ARTIFACT_ID', 'LINUX_ARTIFACT_ID'),
                            ('LINUX_ARTIFACT_DIGEST', 'LINUX_ARTIFACT_DIGEST'), ('ARCHIVE_DIGEST', 'ARCHIVE_DIGEST'),
                            ('MANIFEST_DIGEST', 'MANIFEST_DIGEST'), ('AUDIT_DIGEST', 'AUDIT_DIGEST')]:
            self.assertEqual(getattr(release, 'VIP_PRESENTATION_' + host), getattr(pins, local))
        self.assertEqual(release.VIP_PRESENTATION_BROWSER_RUN, str(pins.BROWSER_RUN))
        self.assertEqual(release.VIP_PRESENTATION_RUNTIME_RUN, str(pins.LINUX_RUN))

    def test_staged_cli_rejects_flags_and_wrong_source_without_accessing_host(self):
        operands = ['--source', pins.SOURCE, '--expected', pins.BASE, '--run-id', str(pins.BROWSER_RUN),
                    '--attempt', '1', '--archive', '/not/a/vip/archive', '--provenance', '/not/a/vip/proof',
                    '--audit-report', '/not/an/audit', '--archive-digest', '1' * 64, '--provenance-digest', '2' * 64]
        for command, args, expected in (
                ('apply-vip-presentation', [*operands, '--enable-crypto=false'], 'unrecognized arguments'),
                ('apply-vip-presentation', [*operands, '--recover-prepared=776-1'], 'unrecognized arguments'),
                ('verify-vip-presentation', [*operands, '--enable-first-host=false'], 'unrecognized arguments'),
                ('verify-vip-presentation', ['--source', 'd' * 40, *operands[2:]], 'exact source'),
                ('apply', operands, 'dedicated deployment command')):
            with self.subTest(command=command, args=args):
                result = subprocess.run([sys.executable, '-I', str(ROOT / pins.HOST), command, *args],
                                        capture_output=True, text=True, timeout=15)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(expected, result.stderr)
                self.assertEqual(result.stdout, '')


class IndependentEvidenceTests(unittest.TestCase):
    def test_wrong_approval_and_wrong_or_retried_producer_stop(self):
        api = FakeGitHub()
        pr, head = 831, 'c' * 40
        api.add_ref(pins.REVIEW_BRANCH, head)
        api.add_ref('main', pins.MAIN_BASE)
        document = dict(number=pr, state='open', draft=False, merged=False, user=OTHER,
                        created_at='2026-10-14T00:00:00Z', head=dict(ref=pins.REVIEW_BRANCH, sha=head, repo=REPO),
                        base=dict(ref='main', sha=pins.MAIN_BASE, repo=REPO))
        reviews = [opinion(commit=head)]
        for change, decisions in ((dict(user=OWNER), reviews), (dict(draft=True), reviews),
                                  ({}, [opinion()]), ({}, [opinion(state='DISMISSED', commit=head)]),
                                  ({}, [opinion(user=OTHER, commit=head)]), ({}, []),
                                  (dict(head=dict(document['head'], repo=dict(REPO, id=1))), reviews)):
            api.meta[f'pulls/{pr}'] = dict(document, **change)
            api.meta[f'pulls/{pr}/reviews?per_page=100&page=1'] = decisions
            with self.subTest(change=change, decisions=decisions), self.assertRaises(collector.CollectionError):
                lane.verify_approval(api, pr)
        endpoint = f'actions/runs/{pins.LINUX_RUN}'
        identity = dict(id=pins.LINUX_RUN, run_attempt=1, workflow_id=pins.LINUX_WORKFLOW_ID,
                        path=pins.LINUX_WORKFLOW, head_sha=pins.LINUX_SHA, head_branch=pins.LINUX_BRANCH,
                        event='push', status='completed', conclusion='success', repository=REPO, head_repository=REPO)
        api.meta[f'actions/workflows/{Path(pins.LINUX_WORKFLOW).name}'] = dict(id=pins.LINUX_WORKFLOW_ID,
                                                                             path=pins.LINUX_WORKFLOW)
        for changed in (dict(id=47737172785), dict(run_attempt=2), dict(head_sha=pins.SOURCE),
                        dict(head_branch='main'), dict(conclusion='failure'), dict(event='workflow_dispatch')):
            api.meta.update({endpoint: dict(identity, **changed), endpoint + '/attempts/1': identity})
            with self.subTest(changed=changed), self.assertRaises(collector.CollectionError):
                lane.linux_artifact(api)
        self.assertEqual(api.downloaded, [])


class LockedVipTransactionTests(existing.DeploymentFixture):
    def setUp(self):
        super().setUp()
        self.audit_evidence_patch.stop()
        self.base, self.source = existing.OLD, '3' * 40
        self.run_id = '831'
        self.inventory = [f":000000 100644 {'0' * 40} {'4' * 40} A\tapp/synthetic-{index}.tsx" for index in range(15)]
        self.changed = [item.split('\t', 1)[1] for item in self.inventory]
        manifest = dict(revision=self.source, dirty=False, node='v24.22.1')
        self.make_archive(manifest)
        self.archive.chmod(0o600)
        self.audit = self.root / 'npm-audit.json'
        self.audit_raw = json.dumps(dict(auditReportVersion=2, vulnerabilities={}, metadata={'vulnerabilities':
            dict.fromkeys(('info', 'low', 'moderate', 'high', 'critical', 'total'), 0)})).encode()
        release.atomic_write(self.audit, self.audit_raw)
        runtime = dict(artifactId=831, artifactDigest='sha256:' + '7' * 64,
                       manifestSha256=collector.digest(json.dumps(manifest).encode()))
        browser = proof_fixture()
        binding = dict(source_sha=self.source, source_tree=pins.TREE, workflow_sha=self.source,
                       audit_trusted_base=pins.BROWSER_BASE)
        browser.update(binding, event='workflow_dispatch', head_branch=pins.CANDIDATE_BRANCH,
                       workflow_blob=pins.BROWSER_BLOB, run_id=int(self.run_id), run_attempt=1)
        browser['artifact']['name'] = f'browser-build-{self.run_id}-1'
        for receipt in browser['receipts']:
            receipt.update(binding, run_id=self.run_id, run_attempt='1')
        self.proof.update(source=self.source, expectedActive=self.base, candidateTree=pins.TREE, sourceTree=pins.TREE,
                          candidateSha=self.source, repository=pins.REPOSITORY, candidateRun=self.run_id,
                          candidateAttempt=1, runtimeRun='832', runtimeAttempt=1, candidateVerification=browser,
                          vipPresentationInventory=self.inventory, changedFiles=self.changed, migrations=[],
                          vipPresentationApproval=dict(pullRequest=831, reviewedHead='a' * 40, reviewer=pins.OWNER,
                                                       mergeCommit='b' * 40), vipPresentationRuntime=runtime)
        self.proof['archiveSha256'] = release.digest_file(self.archive)
        pins_patch = patch.multiple(release, VIP_PRESENTATION_SOURCE=self.source, VIP_PRESENTATION_BASE=self.base,
            VIP_PRESENTATION_BROWSER_RUN=self.run_id, VIP_PRESENTATION_RUNTIME_RUN='832',
            VIP_PRESENTATION_DELTA=collector.digest(('\n'.join(self.inventory) + '\n').encode()),
            VIP_PRESENTATION_LINUX_ARTIFACT_ID=runtime['artifactId'], VIP_PRESENTATION_LINUX_ARTIFACT_DIGEST=runtime['artifactDigest'],
            VIP_PRESENTATION_ARCHIVE_DIGEST=self.proof['archiveSha256'], VIP_PRESENTATION_MANIFEST_DIGEST=runtime['manifestSha256'],
            VIP_PRESENTATION_AUDIT_DIGEST=collector.digest(self.audit_raw))
        pins_patch.start()
        self.addCleanup(pins_patch.stop)

    def inputs(self, proof=None, audit=None):
        proof = deepcopy(self.proof if proof is None else proof)
        audit = self.audit_raw if audit is None else audit
        release.atomic_write(self.audit, audit)
        proof['dependencyAudit'] = dict(reportSha256=collector.digest(audit), size=len(audit), status='clean', npmExitCode=0)
        release.write_json(self.provenance, proof)
        self.deployment = self.new_deployment(source=self.source, expected=self.base, run_id=self.run_id,
                                              audit_report=self.audit, vip_presentation=True)
        return self.deployment

    def root_entry_only(self):
        # Bypass only the single root-entry check; ownership still uses the real UID.
        return patch.object(release.os, 'geteuid', side_effect=chain((0,), repeat(release.os.geteuid())))

    def assert_no_change(self, d):
        self.assertFalse(d.release.exists())
        self.assertFalse(d.snapshot.exists())
        self.assertEqual(self.system.restarts, 0)
        self.assert_restored()

    def test_preflight_executes_read_only_archive_verification_and_uses_lock(self):
        d = self.inputs()
        with self.root_entry_only():
            self.assertEqual(d.verify_vip_presentation(), dict(verified=self.source, previous=self.base, vipPresentationOnly=True))
        self.assertEqual(d.migrations, [])
        self.assert_no_change(d)
        with d.deployment_lock(), self.root_entry_only(), self.assertRaisesRegex(release.ReleaseError, 'holds the lock'):
            d.verify_vip_presentation()

    def test_apply_rechecks_private_exact_inputs_under_lock_and_rejects_drift(self):
        for changes in (dict(runtimeRun='47737172785'), dict(runtimeAttempt=2), dict(archiveSha256='0' * 64),
                        dict(changedFiles=[*self.changed, 'lib/payment-provider.ts']),
                        dict(changedFiles=[*self.changed, 'runtime/vps/package.json']),
                        dict(migrations=[dict(path='drizzle/0075_installment_review_refunds.sql')]),
                        dict(vipPresentationApproval=None)):
            d = self.inputs(dict(self.proof, **changes))
            with self.subTest(changes=list(changes)), self.root_entry_only(), \
                    patch.object(d, 'unpack') as unpack, self.assertRaises(release.ReleaseError):
                d.apply()
            unpack.assert_not_called()
            self.assert_no_change(d)
        d = self.inputs(audit=self.audit_raw + b'\n')  # semantically clean but a different raw input
        with self.root_entry_only(), self.assertRaisesRegex(release.ReleaseError, 'pinned clean raw audit'):
            d.apply()
        self.assert_no_change(d)
        d = self.inputs()
        self.provenance.chmod(0o644)
        with self.root_entry_only(), self.assertRaisesRegex(release.ReleaseError, 'regular 0600 files'):
            d.apply()
        self.assert_no_change(d)

    def test_reuses_current_transaction_and_verified_rollback_without_sql_or_config_change(self):
        d = self.inputs()
        self.system.fail = 'restart'
        with self.root_entry_only(), patch.object(self.system, 'verify_database_binding') as db, \
                self.assertRaisesRegex(release.ReleaseError, 'previous release restored and verified'):
            d.apply()
        db.assert_not_called()
        self.assertEqual(self.system.restarts, 2)
        self.assertEqual(d.migrations, [])
        self.assert_restored()
        self.assertIsNone(d._deployment_lock_fd)
