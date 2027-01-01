"""Real Git fixtures; no Cloudflare, network, secrets, or work outside temporary trees."""
import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

spec = importlib.util.spec_from_file_location('standby_boundary', Path(__file__).with_name('box_office_standby_boundary.py'))
boundary = importlib.util.module_from_spec(spec)
spec.loader.exec_module(boundary)


class SeevBrowserAdmissionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        spec = importlib.util.spec_from_file_location('seev_release', Path(__file__).with_name('code-release.py'))
        cls.release = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.release)

    def test_manual_ref_is_exclusive_to_the_reviewed_release(self):
        release = self.release
        lane = {'head_branch': release.SEEV_RELEASE_BRANCH, 'event': 'workflow_dispatch'}
        self.assertTrue(release.admitted_parallel_ref('workflow_dispatch', release.SEEV_RELEASE_BRANCH))
        release.verify_seev_browser_scope(release.SEEV_RELEASE_LIVE, lane, parallel_v1=True)
        for expected, overrides, parallel in (
                (release.SEEV_RELEASE_LIVE, {}, False),
                (release.SEEV_RELEASE_LIVE, {'event': 'push'}, True),
                (release.SEEV_RELEASE_LIVE, {'head_branch': release.SHUKO_FLYER_BRANCH}, True),
                ('a' * 40, {}, True)):
            with self.subTest(expected=expected, overrides=overrides, parallel=parallel):
                with self.assertRaises(release.ReleaseError):
                    release.verify_seev_browser_scope(expected, lane | overrides, parallel_v1=parallel)
        for event in ('push', 'pull_request'):
            self.assertFalse(release.admitted_parallel_ref(event, release.SEEV_RELEASE_BRANCH))
        release.verify_seev_browser_scope('a' * 40, {}, parallel_v1=False)

    def test_host_requires_exact_v2_receipt_and_reviewed_workflow(self):
        release = self.release
        lane = {'head_branch': release.SEEV_RELEASE_BRANCH, 'event': 'workflow_dispatch',
                'schema': 'tickets-parallel-candidate/v2', 'workflow_blob': release.SEEV_RELEASE_BROWSER_WORKFLOW}
        proof = {'candidateVerification': lane}
        release.verify_seev_host_browser_scope(release.SEEV_RELEASE_LIVE, proof)
        for overrides in ({'event': 'push'}, {'head_branch': release.SHUKO_FLYER_BRANCH},
                          {'workflow_blob': 'a' * 40}, {'schema': 'tickets-parallel-candidate-retry/v3'}):
            with self.subTest(overrides=overrides), self.assertRaises(release.ReleaseError):
                release.verify_seev_host_browser_scope(release.SEEV_RELEASE_LIVE,
                                                      {'candidateVerification': lane | overrides})
        with self.assertRaises(release.ReleaseError):
            release.verify_seev_host_browser_scope(release.SEEV_RELEASE_LIVE, {})
        with self.assertRaises(release.ReleaseError):
            release.verify_seev_host_browser_scope('a' * 40, proof)
        release.verify_seev_host_browser_scope('a' * 40, {})


class StandbyBoundaryTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.git('init', '-q')
        self.git('config', 'user.name', 'Release fixture')
        self.git('config', 'user.email', 'release@example.invalid')
        self.put('app/page.tsx', 'baseline app')
        self.put('package.json', '{"dependencies":{"next":"16.4.1"}}')
        self.put('.github/workflows/deploy.yml', 'old workflow')
        self.base = self.commit('baseline')
        self.put('app/page.tsx', 'reviewed visual')
        self.put('package.json', '{"dependencies":{"next":"16.4.6"}}')
        self.snapshot = self.commit('snapshot')
        self.git('checkout', '-q', '--detach', self.base)
        for path in boundary.CONTROLS:
            self.put(path, 'approved independent controls')
        self.trusted = self.commit('controls only')
        self.git('merge', '--no-ff', '-m', 'exact app + independent controls', self.snapshot)
        self.head = self.git('rev-parse', 'HEAD')
        self.context = dict(repository=boundary.REPOSITORY, ref=boundary.MAIN, event='push',
            before=self.trusted, head=self.head, base=self.base, base_tree=self.rev_tree(self.base),
            snapshot=self.snapshot, snapshot_tree=self.rev_tree(self.snapshot))

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.root, text=True, stderr=subprocess.PIPE).strip()

    def put(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def commit(self, label):
        self.git('add', '-A')
        self.git('commit', '-qm', label)
        return self.git('rev-parse', 'HEAD')

    def rev_tree(self, revision):
        return self.git('rev-parse', revision + '^{tree}')

    def outcome(self, **overrides):
        return boundary.allow_cloudflare(self.root, **(self.context | overrides))

    def canvas_fixture(self, controls=boundary.CANVAS_CONTROLS):
        self.put('app/page.tsx', 'reviewed follow-up visual')
        snapshot = self.commit('follow-up app only')
        self.git('checkout', '-q', '--detach', self.head)
        for path in controls:
            self.put(path, 'reviewed independent follow-up controls')
        trusted = self.commit('follow-up controls only')
        self.git('merge', '--no-ff', '-m', 'exact follow-up and independent controls', snapshot)
        return trusted, snapshot, self.git('rev-parse', 'HEAD')

    def classify_canvas(self, trusted, snapshot, head, missing=None):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / 'step-output'
            env = dict(os.environ, GITHUB_REPOSITORY=boundary.REPOSITORY,
                GITHUB_REF=boundary.MAIN, GITHUB_EVENT_NAME='push', GITHUB_SHA=head, GITHUB_OUTPUT=str(output),
                BECORE_PUSH_BEFORE=trusted,
                BECORE_BOX_BASE=self.base, BECORE_BOX_BASE_TREE=self.rev_tree(self.base),
                BECORE_BOX_SNAPSHOT=self.snapshot, BECORE_BOX_SNAPSHOT_TREE=self.rev_tree(self.snapshot),
                BECORE_CANVAS_BASE=self.head, BECORE_CANVAS_BASE_TREE=self.rev_tree(self.head),
                BECORE_CANVAS_SNAPSHOT=snapshot, BECORE_CANVAS_SNAPSHOT_TREE=self.rev_tree(snapshot),
                BECORE_UNIFIED_BASE=self.head, BECORE_UNIFIED_BASE_TREE=self.rev_tree(self.head),
                BECORE_UNIFIED_SNAPSHOT='f' * 40, BECORE_UNIFIED_SNAPSHOT_TREE='f' * 40,
                BECORE_DROP_ART_BASE=self.head, BECORE_DROP_ART_BASE_TREE=self.rev_tree(self.head),
                BECORE_DROP_ART_SNAPSHOT='f' * 40, BECORE_DROP_ART_SNAPSHOT_TREE='f' * 40)
            if missing:
                del env[missing]
            result = subprocess.run([sys.executable, '-I', boundary.__file__], cwd=self.root, env=env,
                                    text=True, capture_output=True, timeout=15)
            return result.returncode, output.read_text() if output.exists() else ''

    def test_seev_verifier_defers_only_exact_reviewed_app_and_controls(self):
        self.git('checkout', '-q', '--detach', self.base)
        for path in boundary.SEEV_RELEASE_CONTROLS:
            self.put(path, 'reviewed VPS-only control')
        control = self.commit('independent control changes')
        self.git('merge', '--no-ff', '-m', 'reviewed app and trusted controls', self.snapshot)
        exact_head = self.git('rev-parse', 'HEAD')
        ctx = dict(repository=boundary.REPOSITORY, ref=boundary.MAIN, event='push',
                   before=control, head=exact_head)
        with patch.multiple(boundary, SEEV_RELEASE_MAIN=self.base, SEEV_RELEASE_MAIN_TREE=self.rev_tree(self.base),
                            SEEV_RELEASE_SNAPSHOT=self.snapshot, SEEV_RELEASE_TREE=self.rev_tree(self.snapshot),
                            SEEV_RELEASE_APP=frozenset({'app/page.tsx', 'package.json'})):
            self.assertFalse(boundary.allow_seev_verifier_cloudflare(self.root, **ctx))
            for file, content in (('app/page.tsx', 'wrong application bytes'),
                                  ('app/unrelated.tsx', 'out of scope'),
                                  ('ops/vps/code-release.py', 'wrong control bytes')):
                self.git('reset', '--hard', exact_head)
                self.put(file, content)
                with self.assertRaises(boundary.BoundaryError):
                    boundary.allow_seev_verifier_cloudflare(self.root, **(ctx | {'head': self.commit('drift')}))
            self.git('reset', '--hard', exact_head)
            (self.root / 'app/page.tsx').chmod(0o755)
            with self.assertRaises(boundary.BoundaryError):
                boundary.allow_seev_verifier_cloudflare(self.root, **(ctx | {'head': self.commit('mode drift')}))
            self.git('checkout', '-q', '--detach', self.snapshot)
            with self.assertRaises(boundary.BoundaryError):
                boundary.allow_seev_verifier_cloudflare(self.root, **(ctx | {'before': self.base, 'head': self.snapshot}))
            self.git('checkout', '-q', '--detach', control)
            self.put('app/ordinary.tsx', 'ordinary unrelated change')
            self.assertTrue(boundary.allow_seev_verifier_cloudflare(
                self.root, **(ctx | {'head': self.commit('unrelated change')})))

    def test_exact_box_office_only_defers_cloudflare(self):
        self.assertFalse(self.outcome())

    def test_later_unrelated_main_push_still_allows(self):
        self.put('app/later.tsx', 'ordinary future app work')
        self.assertTrue(self.outcome(before=self.head, head=self.commit('ordinary later push')))

    def test_december_standby_requires_exact_app_plus_separate_controls(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.DECEMBER_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.DECEMBER_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(snapshot_tree='0' * 40)))
        self.put('app/page.tsx', 'changed after review')
        drift = self.commit('unreviewed edit')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=drift)))
        self.assertTrue(self.outcome(**(options | dict(before=head, head=drift))))


    def test_host_calendar_defers_only_the_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.CALENDAR_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.CALENDAR_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('lib/site-host.ts', 'unreviewed host override')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra host changes'))))

    def test_room_drop_defers_only_the_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.ROOM_DROP_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.ROOM_DROP_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('lib/shuko-launch.ts', 'unreviewed switch')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra price changes'))))

    def test_room_vite_defers_only_the_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.ROOM_VITE_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.ROOM_VITE_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('package-lock.json', 'unreviewed dependency')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra package changes'))))

    def test_room_return_defers_only_the_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.ROOM_RETURN_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.ROOM_RETURN_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('app/box-office-footer.tsx', 'unreviewed link')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra footer changes'))))

    def test_shuko_email_defers_only_the_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.SHUKO_EMAIL_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.SHUKO_EMAIL_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('lib/registrations.ts', 'unreviewed recipient')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra email changes'))))

    def test_home_preview_defers_only_the_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.HOME_PREVIEW_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.HOME_PREVIEW_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('app/page.tsx', 'unreviewed artwork')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra homepage changes'))))

    def test_staff_host_defers_only_the_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.STAFF_HOST_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.STAFF_HOST_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('drizzle/0077_host_directory.sql', 'unreviewed DDL')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra migration changes'))))

    def test_host_suite_defers_only_the_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.HOST_SUITE_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.HOST_SUITE_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('app/organizer/workspace/page.tsx', 'unreviewed code')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra Host workspace changes'))))

    def test_opening_rsvp_defers_only_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.OPENING_RSVP_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.OPENING_RSVP_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('drizzle/0078_free_then_paid_registrations.sql', 'unreviewed code')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra opening RSVP changes'))))

    def test_rsvp_roster_defers_only_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.RSVP_ROSTER_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.RSVP_ROSTER_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('lib/organizer-records.ts', 'unreviewed code')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra RSVP roster changes'))))

    def test_owner_host_link_defers_only_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.OWNER_HOST_LINK_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.OWNER_HOST_LINK_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('lib/room-host-links.ts', 'unreviewed code')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra Owner host link changes'))))

    def test_momo_fallback_defers_only_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.MOMO_FALLBACK_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.MOMO_FALLBACK_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('tests/room-lifecycle.test.mjs', 'unreviewed code')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra MoMo fallback changes'))))

    def test_oyara_defers_only_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.OYARA_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.OYARA_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('tests/room-lifecycle.test.mjs', 'unreviewed code')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra Oyara changes'))))

    def test_room_read_defers_only_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.ROOM_READ_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.ROOM_READ_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('tests/room-lifecycle.test.mjs', 'unreviewed code')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra Room read changes'))))

    def test_room_mentions_defers_only_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.ROOM_MENTIONS_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.ROOM_MENTIONS_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('lib/room-mentions.ts', 'unreviewed code')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra Room mentions changes'))))

    def test_room_keyboard_defers_only_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.ROOM_KEYBOARD_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.ROOM_KEYBOARD_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('lib/room-viewport.ts', 'unreviewed code')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra Room keyboard changes'))))

    def test_verified_room_host_defers_only_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.VERIFIED_ROOM_HOST_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.VERIFIED_ROOM_HOST_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('worker/the-room.ts', 'unreviewed code')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra Verified Room Host changes'))))

    def test_room_gestures_defers_only_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.ROOM_GESTURES_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.ROOM_GESTURES_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('app/room/[slug]/message-tools.tsx', 'unreviewed code')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra Room gestures changes'))))

    def test_registration_repeat_defers_only_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.REGISTRATION_REPEAT_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.REGISTRATION_REPEAT_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('app/registration-form.tsx', 'unreviewed code')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra Registration repeat changes'))))

    def test_room_optin_defers_only_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.ROOM_OPTIN_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.ROOM_OPTIN_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('app/my-nights/room-notification-opt-in.tsx', 'unreviewed code')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra Room opt-in changes'))))

    def test_shuko_chat_defers_only_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.SHUKO_CHAT_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.SHUKO_CHAT_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('worker/the-room.ts', 'unreviewed code')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra Shuko chat changes'))))

    def test_provider_dashboard_defers_only_exact_snapshot(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.PROVIDER_DASHBOARD_CONTROLS)
        options = dict(before=trusted, head=head, controls=boundary.PROVIDER_DASHBOARD_CONTROLS,
                       base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot))
        self.assertFalse(self.outcome(**options))
        self.put('app/admin/orders/order-operations.tsx', 'unreviewed code')
        with self.assertRaises(boundary.BoundaryError):
            self.outcome(**(options | dict(head=self.commit('extra Provider dashboard changes'))))

    def test_exact_canvas_push_defers_then_later_unrelated_main_allows(self):
        trusted, snapshot, head = self.canvas_fixture()
        self.assertEqual(self.classify_canvas(trusted, snapshot, head), (0, 'allow_cloudflare=false\n'))
        self.put('app/later.tsx', 'ordinary future app work')
        future = self.commit('ordinary later push')
        self.assertEqual(self.classify_canvas(head, snapshot, future), (0, 'allow_cloudflare=true\n'))

    def test_canvas_snapshot_missing_ancestry_or_pin_fails_closed(self):
        trusted, snapshot, head = self.canvas_fixture()
        for pin in ('BECORE_CANVAS_BASE', 'BECORE_CANVAS_BASE_TREE', 'BECORE_CANVAS_SNAPSHOT', 'BECORE_CANVAS_SNAPSHOT_TREE'):
            with self.subTest(pin=pin):
                self.assertEqual(self.classify_canvas(trusted, snapshot, head, missing=pin), (1, ''))
        self.git('checkout', '-q', '--detach', trusted)
        self.put('app/page.tsx', 'unreviewed app')
        self.assertEqual(self.classify_canvas(trusted, snapshot, self.commit('wrong app')), (1, ''))

    def test_canvas_rejects_changed_app_control_or_mode(self):
        trusted, snapshot, head = self.canvas_fixture()
        for mutation in (
            lambda: self.put('app/extra.tsx', 'unreviewed app'),
            lambda: self.put('.github/workflows/deploy.yml', 'unreviewed controls'),
            lambda: (self.root / 'app/page.tsx').chmod(0o755),
        ):
            self.git('reset', '--hard', head)
            mutation()
            self.assertEqual(self.classify_canvas(trusted, snapshot, self.commit('unreviewed merge bytes')), (1, ''))

    def test_canvas_first_appearance_without_controls_fails_closed(self):
        _trusted, snapshot, _head = self.canvas_fixture()
        self.git('checkout', '-q', '--detach', self.head)
        self.put('README.md', 'ordinary unrelated work')
        before = self.commit('unexpected prior main')
        self.git('merge', '--no-ff', '-m', 'app without independently staged controls', snapshot)
        self.assertEqual(self.classify_canvas(before, snapshot, self.git('rev-parse', 'HEAD')), (1, ''))

    def test_unified_after_consumed_canvas_admits_only_exact_vps_tree(self):
        canvas_controls, canvas_snapshot, active = self.canvas_fixture()
        self.put('app/page.tsx', 'reviewed unified public surface')
        snapshot = self.commit('unified app only')
        self.git('checkout', '-q', '--detach', active)
        for path in boundary.UNIFIED_CONTROLS:
            self.put(path, 'third independently reviewed controls')
        trusted = self.commit('unified controls only')
        self.git('merge', '--no-ff', '-m', 'compose exact unified app and controls', snapshot)
        deployed = self.git('rev-parse', 'HEAD')
        def classify(before, head, **overrides):
            with tempfile.TemporaryDirectory() as temp:
                output = Path(temp) / 'step-output'
                env = dict(os.environ, GITHUB_REPOSITORY=boundary.REPOSITORY,
                    GITHUB_REF=boundary.MAIN, GITHUB_EVENT_NAME='push', GITHUB_SHA=head,
                    GITHUB_OUTPUT=str(output), BECORE_PUSH_BEFORE=before,
                    BECORE_BOX_BASE=self.base, BECORE_BOX_BASE_TREE=self.rev_tree(self.base),
                    BECORE_BOX_SNAPSHOT=self.snapshot, BECORE_BOX_SNAPSHOT_TREE=self.rev_tree(self.snapshot),
                    BECORE_CANVAS_BASE=self.head, BECORE_CANVAS_BASE_TREE=self.rev_tree(self.head),
                    BECORE_CANVAS_SNAPSHOT=canvas_snapshot, BECORE_CANVAS_SNAPSHOT_TREE=self.rev_tree(canvas_snapshot),
                    BECORE_UNIFIED_BASE=active, BECORE_UNIFIED_BASE_TREE=self.rev_tree(active),
                    BECORE_UNIFIED_SNAPSHOT=snapshot, BECORE_UNIFIED_SNAPSHOT_TREE=self.rev_tree(snapshot),
                    BECORE_DROP_ART_BASE=deployed, BECORE_DROP_ART_BASE_TREE=self.rev_tree(deployed),
                    BECORE_DROP_ART_SNAPSHOT='f' * 40, BECORE_DROP_ART_SNAPSHOT_TREE='f' * 40)
                result = subprocess.run([sys.executable, '-I', boundary.__file__], cwd=self.root,
                                        env=env | overrides, capture_output=True, timeout=15)
                return result.returncode, output.read_text() if output.exists() else ''
        # The controls-only push itself is ignored by deploy.yml (checked below).
        self.assertEqual(self.git('diff', '--name-only', active, trusted).splitlines(),
                         sorted(boundary.UNIFIED_CONTROLS))
        self.assertEqual(classify(trusted, deployed), (0, 'allow_cloudflare=false\n'))
        self.assertEqual(classify(trusted, deployed, BECORE_UNIFIED_SNAPSHOT='f' * 40), (1, ''))
        self.assertEqual(classify(trusted, deployed, BECORE_UNIFIED_SNAPSHOT_TREE='f' * 40), (1, ''))
        self.git('checkout', '-q', '--detach', snapshot)
        self.assertEqual(classify(active, snapshot), (1, ''))
        for name in ('app/unreviewed.tsx', 'drizzle/9999_unreviewed.sql'):
            self.git('reset', '--hard', deployed)
            self.put(name, 'unreviewed')
            self.assertEqual(classify(trusted, self.commit('unreviewed merge')), (1, ''))
        self.git('reset', '--hard', deployed)
        self.put('app/ordinary.tsx', 'unrelated future change')
        self.assertEqual(classify(deployed, self.commit('later ordinary push')), (0, 'allow_cloudflare=true\n'))

    def test_drop_artwork_exact_release_skips_standby_and_drift_fails_closed(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.DROP_ART_CONTROLS)
        context = dict(before=trusted, head=head, base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot), controls=boundary.DROP_ART_CONTROLS)
        self.assertFalse(self.outcome(**context))
        self.put('public/unreviewed.webp', 'unreviewed bytes')
        with self.assertRaisesRegex(boundary.BoundaryError, 'merge tree differs'):
            self.outcome(**(context | {'head': self.commit('unexpected file')}))

    def test_drop_home_exact_release_skips_cloudflare(self):
        trusted, snapshot, head = self.canvas_fixture(boundary.DROP_HOME_CONTROLS)
        context = dict(before=trusted, head=head, base=self.head, base_tree=self.rev_tree(self.head),
                       snapshot=snapshot, snapshot_tree=self.rev_tree(snapshot), controls=boundary.DROP_HOME_CONTROLS)
        self.assertFalse(self.outcome(**context))
        self.put('app/checkout/page.tsx', 'unrelated checkout edit')
        with self.assertRaisesRegex(boundary.BoundaryError, 'merge tree differs'):
            self.outcome(**(context | {'head': self.commit('unexpected checkout change')}))

    def test_exact_shuko_listing_and_checkout_merge_skips_standby_but_drift_fails(self):
        app_base = self.head
        for path in boundary.SHUKO_VISUAL_APP:
            self.put(path, 'reviewed route-specific presentation or check')
        snapshot = self.commit('exact Shuko listing and checkout source')
        self.git('checkout', '-q', '--detach', app_base)
        for path in boundary.SHUKO_VISUAL_CONTROLS:
            self.put(path, 'independently reviewed visual release control')
        trusted = self.commit('visual controls only')
        self.git('merge', '--no-ff', '-m', 'exact Shuko source and independent controls', snapshot)
        head = self.git('rev-parse', 'HEAD')
        context = dict(repository=boundary.REPOSITORY, ref=boundary.MAIN, event='push', before=trusted)
        with patch.multiple(boundary, SHUKO_VISUAL_MAIN=app_base, SHUKO_VISUAL_MAIN_TREE=self.rev_tree(app_base),
                            SHUKO_VISUAL_APP_BASE=app_base, SHUKO_VISUAL_APP_BASE_TREE=self.rev_tree(app_base),
                            SHUKO_VISUAL_LIVE=app_base, SHUKO_VISUAL_LIVE_TREE=self.rev_tree(app_base),
                            SHUKO_VISUAL_SNAPSHOT=snapshot, SHUKO_VISUAL_SNAPSHOT_TREE=self.rev_tree(snapshot)):
            self.assertFalse(boundary.allow_shuko_visual_cloudflare(self.root, head=head, **context))
            for path in ('app/checkout/[slug]/checkout-form.tsx', 'app/checkout/page.tsx',
                         'app/api/payments/initialize/route.ts'):
                with self.subTest(path=path), self.assertRaisesRegex(boundary.BoundaryError, 'tree differs'):
                    self.git('checkout', '-q', '--detach', head)
                    self.put(path, 'unreviewed checkout change')
                    boundary.allow_shuko_visual_cloudflare(self.root, head=self.commit('drift'), **context)

    def test_exact_discovery_repair_skips_standby_and_rejects_drift(self):
        live = self.head
        for path in ('app/event-explorer.tsx', 'tests/e2e/published-catalogue.spec.ts'):
            self.put(path, 'reviewed discovery source')
        snapshot = self.commit('two-file discovery repair')
        self.git('checkout', '-q', '--detach', live)
        for path in boundary.SHUKO_DISCOVERY_CONTROLS:
            self.put(path, 'independently reviewed discovery controls')
        trusted = self.commit('discovery controls only')
        self.git('merge', '--no-ff', '-m', 'exact discovery repair with scoped controls', snapshot)
        head = self.git('rev-parse', 'HEAD')
        context = dict(repository=boundary.REPOSITORY, ref=boundary.MAIN, event='push', before=trusted)
        with patch.multiple(boundary, SHUKO_DISCOVERY_LIVE=live, SHUKO_DISCOVERY_LIVE_TREE=self.rev_tree(live),
                            SHUKO_DISCOVERY_SNAPSHOT=snapshot, SHUKO_DISCOVERY_SNAPSHOT_TREE=self.rev_tree(snapshot)):
            self.assertFalse(boundary.allow_shuko_discovery_cloudflare(self.root, head=head, **context))
            self.put('app/checkout/[slug]/checkout-form.tsx', 'unreviewed checkout change')
            drift = self.commit('repair containing an unreviewed change')
            with self.assertRaisesRegex(boundary.BoundaryError, 'merge tree differs'):
                boundary.allow_shuko_discovery_cloudflare(self.root, head=drift, **context)
            self.git('checkout', '-q', '--detach', head)
            self.put('app/other.tsx', 'normal subsequent release')
            later = self.commit('ordinary subsequent push')
            self.assertTrue(boundary.allow_shuko_discovery_cloudflare(
                self.root, **(context | {'before': head, 'head': later})))

    def test_unrelated_push_without_pending_controls_still_allows(self):
        self.git('checkout', '-q', '--detach', self.base)
        self.put('app/earlier.tsx', 'ordinary unrelated app work')
        self.assertTrue(self.outcome(before=self.base, head=self.commit('ordinary earlier push')))

    def test_exact_intended_slot_without_snapshot_ancestry_fails_closed(self):
        self.git('checkout', '-q', '--detach', self.trusted)
        self.put('app/page.tsx', 'edited, not the reviewed snapshot')
        with self.assertRaisesRegex(boundary.BoundaryError, 'missing or drifted'):
            self.outcome(head=self.commit('wrong release'))

    def test_unexpected_ancestor_for_first_snapshot_appearance_fails_closed(self):
        self.git('checkout', '-q', '--detach', self.base)
        self.put('README.md', 'an unrelated earlier change')
        wrong_before = self.commit('unexpected prior main')
        self.git('merge', '--no-ff', '-m', 'snapshot without exact controls', self.snapshot)
        with self.assertRaisesRegex(boundary.BoundaryError, 'missing or drifted'):
            self.outcome(before=wrong_before, head=self.git('rev-parse', 'HEAD'))

    def test_after_exact_merge_any_added_app_control_or_mode_drift_fails(self):
        mutations = (
            lambda: self.put('app/extra.tsx', 'not reviewed'),
            lambda: self.put('.github/workflows/deploy.yml', 'not prior reviewed bytes'),
            lambda: (self.root / 'app/page.tsx').chmod(0o755),
        )
        for mutation in mutations:
            self.git('reset', '--hard', self.head)
            mutation()
            with self.assertRaisesRegex(boundary.BoundaryError, 'merge tree differs'):
                self.outcome(head=self.commit('head differs'))

    def test_identity_and_pin_mismatch_fail_before_allowing(self):
        cases = (
            {'snapshot_tree': 'f' * 40}, {'base_tree': 'f' * 40}, {'head': self.trusted},
            {'ref': 'refs/heads/other'}, {'repository': 'somewhere/else'}, {'event': 'workflow_dispatch'},
        )
        for override in cases:
            with self.subTest(override=override), self.assertRaises(boundary.BoundaryError):
                self.outcome(**override)

    def test_dirty_checkout_is_never_approved(self):
        self.put('README.md', 'untracked fixture')
        with self.assertRaisesRegex(boundary.BoundaryError, 'clean main push'):
            self.outcome()

    def test_workflow_keeps_manual_path_and_credentials_outside_boundary(self):
        source = (Path(__file__).resolve().parents[2] / '.github/workflows/deploy.yml').read_text()
        gate, existing = source.split('  deploy:\n', 1)
        self.assertNotIn('CLOUDFLARE_API_TOKEN', gate)
        self.assertIn('persist-credentials: false', gate)
        self.assertIn('git show "$BECORE_PUSH_BEFORE:ops/vps/box_office_standby_boundary.py"', gate)
        ignored = gate.split('  workflow_dispatch:', 1)[0]
        for path in boundary.CANVAS_CONTROLS | boundary.UNIFIED_CONTROLS:
            self.assertIn(f"      - '{path}'\n", ignored)
        self.assertIn('if [ "$GITHUB_EVENT_NAME" = workflow_dispatch ]; then', gate)
        self.assertIn("echo 'allow_cloudflare=true'", gate)
        self.assertIn("if: needs.box_office_standby_boundary.outputs.allow_cloudflare == 'true'", existing)
        self.assertIn('CLOUDFLARE_API_TOKEN', existing)


if __name__ == '__main__':
    unittest.main()
