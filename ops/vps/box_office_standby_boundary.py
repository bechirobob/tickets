"""Classify independently reviewed BeCore Tickets main pushes before Cloudflare writes."""

import os
import re
import subprocess
from pathlib import Path


REPOSITORY = 'bechirobob/tickets'
MAIN = 'refs/heads/main'
CONTROLS = frozenset({
    '.github/workflows/deploy.yml',
    'ops/vps/box_office_standby_boundary.py',
    'ops/vps/code-release.py',
    'ops/vps/test_box_office_standby_boundary.py',
    'ops/vps/recovery_maintenance_test_support.py',
    'ops/vps/test_audit_readiness.py',
    'ops/vps/test_code_release.py',
    'tests/browser-environment.test.mjs',
    'tests/d1-recovery-privacy.test.mjs',
})
# Separate from the original release pins. The follow-up is based on the
# activated Box Office merge, not on the older pre-redesign baseline.
CANVAS_CONTROLS = CONTROLS - {'ops/vps/test_audit_readiness.py'}
UNIFIED_CONTROLS = CANVAS_CONTROLS
DROP_ART_CONTROLS = UNIFIED_CONTROLS | {'.github/workflows/candidate-parallel-checks.yml', 'ops/vps/parallel_candidate.py', 'ops/vps/parallel_candidate_retry.py', 'ops/vps/test_parallel_candidate.py', 'tests/test_candidate_parallel_workflow.py'}
DROP_HOME_LIVE = '22aebe0b35d9cb8a7f9832c2248ed3ccd1e25f9c'
DROP_HOME_BASE_TREE = '41441a91b648728fd92ebb7ae8a9ff07c0201c02'
DROP_HOME_SNAPSHOT = 'dbf16b3844593239b32f018774f4f6c1a0d842c9'
DROP_HOME_SNAPSHOT_TREE = '18ab29f9756900f4c84eb7df36ab07ee5884e48c'
DROP_HOME_CONTROLS = frozenset({
    'ops/vps/code-release.py',
    'ops/vps/test_code_release.py',
    'ops/vps/box_office_standby_boundary.py',
    'ops/vps/test_box_office_standby_boundary.py',
})
SHUKO_LIVE = 'bbb8db82bd239f0000e8693499aa0f6cd2114247'
SHUKO_BASE_TREE = '2853eb39d97cbe7ae4fb80a2cd906b0adeadb104'
SHUKO_SNAPSHOT = 'a8fd5c9a0cef885edb53680fe332acf410cd45f3'
SHUKO_SNAPSHOT_TREE = 'b369580984c2227d2c08b90efc351b8dc5d4d337'
SHUKO_CONTROLS = frozenset({
    '.github/workflows/candidate-parallel-checks.yml',
    '.github/workflows/deploy.yml',
    'ops/vps/box_office_standby_boundary.py',
    'ops/vps/code-release.py',
    'ops/vps/parallel_candidate.py',
    'ops/vps/recovery_maintenance_test_support.py',
    'ops/vps/test_code_release.py',
    'ops/vps/test_operator_evidence.py',
    'ops/vps/test_parallel_candidate.py',
    'ops/vps/test_shuko_release.py',
    'tests/browser-environment.test.mjs',
    'tests/d1-recovery-privacy.test.mjs',
    'tests/e2e/shuko-announcement.spec.ts',
    'tests/test_candidate_parallel_workflow.py',
})
SHA = re.compile(r'[a-f0-9]{40}\Z')


class BoundaryError(Exception):
    pass


def require(condition, message):
    if not condition:
        raise BoundaryError(message)


def git(root, *args, statuses=(0,)):
    env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
    env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull,
               GIT_NO_REPLACE_OBJECTS='1', GIT_NO_LAZY_FETCH='1', GIT_TERMINAL_PROMPT='0')
    result = subprocess.run(['git', '--no-replace-objects', *args], cwd=root,
                            capture_output=True, env=env, timeout=60)
    require(result.returncode in statuses, 'Box Office standby Git verification failed.')
    return result


def ancestor(root, base, head):
    return git(root, 'merge-base', '--is-ancestor', base, head, statuses=(0, 1)).returncode == 0


def tree(root, revision):
    entries = {}
    for record in git(root, 'ls-tree', '-r', '-z', '--full-tree', revision).stdout.split(b'\0'):
        if record:
            meta, path = record.split(b'\t', 1)
            mode, kind, blob = meta.decode('ascii').split()
            entries[path.decode('utf-8')] = (mode, kind, blob)
    return entries


def changed_paths(before, after):
    return {path for path in before.keys() | after.keys() if before.get(path) != after.get(path)}


def allow_cloudflare(root, *, repository, ref, event, before, head, base, base_tree, snapshot, snapshot_tree,
                     controls=CONTROLS):
    """Only an exact first Box Office push defers standby. Intended drift fails closed."""
    require((repository, ref, event) == (REPOSITORY, MAIN, 'push'),
            'Box Office standby gate expects a canonical main push.')
    require(all(isinstance(x, str) and SHA.fullmatch(x) for x in (before, head, base, base_tree, snapshot, snapshot_tree)),
            'Box Office standby requires immutable revisions.')
    require(len({before, head, snapshot}) == 3 and before != '0' * 40,
            'Box Office standby requires distinct nonempty revisions.')
    require(git(root, 'rev-parse', 'HEAD').stdout.decode().strip() == head and
            not git(root, 'status', '--porcelain', '--untracked-files=all').stdout and ancestor(root, before, head),
            'Box Office standby checkout does not match an ordinary clean main push.')
    require(git(root, 'rev-parse', base + '^{tree}').stdout.decode().strip() == base_tree,
            'Box Office standby live baseline tree differs.')
    base_entries, before_entries = tree(root, base), tree(root, before)
    pending_release = (ancestor(root, base, before) and
                       changed_paths(base_entries, before_entries) == controls)
    available = git(root, 'cat-file', '-e', snapshot + '^{commit}', statuses=(0, 128)).returncode == 0
    first_snapshot_push = available and ancestor(root, snapshot, head) and not ancestor(root, snapshot, before)
    if not (pending_release or first_snapshot_push):
        return True

    require(pending_release and first_snapshot_push,
            'Expected independently reviewed Box Office merge is missing or drifted; standby untouched.')
    require(git(root, 'rev-parse', snapshot + '^{tree}').stdout.decode().strip() == snapshot_tree
            and ancestor(root, base, snapshot), 'Box Office standby reviewed snapshot differs.')
    snapshot_entries = tree(root, snapshot)
    require(controls.isdisjoint(changed_paths(base_entries, snapshot_entries)),
            'Box Office application snapshot is not separate from controls.')
    require(all(before_entries.get(path, (None, None))[0:2] == ('100644', 'blob') for path in controls),
            'Box Office standby control files must be reviewed regular blobs.')
    expected = {**snapshot_entries, **{path: before_entries[path] for path in controls}}
    require(tree(root, head) == expected, 'Box Office standby merge tree differs from exact review.')
    return False


SHUKO_PAID_PARENT = '8b4d2e234e74e6a4fb1c0a3f1dd32c110e258d99'
SHUKO_PAID_PARENT_TREE = 'a47099289fd0175d3f93b890479ec26a2faad462'
SHUKO_PAID_SNAPSHOT = '1facf6dd405fc128b025be2059175e51f08a1cf5'
SHUKO_PAID_TREE = '46c7696d605431858abe518bfdd8e2cc21171048'
SHUKO_PAID_CONTROL_DELTA = frozenset({
    'ops/vps/code-release.py',
    'ops/vps/box_office_standby_boundary.py',
    'ops/vps/test_code_release.py',
    'ops/vps/test_shuko_release.py',
    'tests/e2e/shuko-announcement.spec.ts',
})


def allow_shuko_paid_cloudflare(root, *, before, head, **context):
    # The first push adding the paid selector must never take the normal standby path.
    selector = 'lib/shuko-launch.ts'
    if selector in tree(root, before) or selector not in tree(root, head):
        return True
    require(ancestor(root, SHUKO_PAID_PARENT, before) and ancestor(root, SHUKO_PAID_PARENT, SHUKO_PAID_SNAPSHOT),
            'Paid Shuko must follow the exact reviewed announcement parent; standby untouched.')
    return allow_cloudflare(root, before=before, head=head, base=SHUKO_PAID_PARENT,
                            base_tree=SHUKO_PAID_PARENT_TREE, snapshot=SHUKO_PAID_SNAPSHOT,
                            snapshot_tree=SHUKO_PAID_TREE, controls=SHUKO_PAID_CONTROL_DELTA, **context)


SHUKO_VISUAL_MAIN = '05362cabf69839f6d0f11fab96e5db2aa824c196'
SHUKO_VISUAL_MAIN_TREE = 'bbce29543fc9f5cd73383887fffb5325b620aa29'
SHUKO_VISUAL_APP_BASE = 'a8e8ddfa76cb5ba85c96012d047315d057465fae'
SHUKO_VISUAL_APP_BASE_TREE = '08b8192e8893cd807c030ca0c92ebeb233fadb86'
SHUKO_VISUAL_LIVE = 'a8e8ddfa76cb5ba85c96012d047315d057465fae'
SHUKO_VISUAL_LIVE_TREE = '08b8192e8893cd807c030ca0c92ebeb233fadb86'
SHUKO_VISUAL_SNAPSHOT = 'a1ea41fff2954a40cd41508ff35357b4fbe91a6c'
SHUKO_VISUAL_SNAPSHOT_TREE = '215608da54eb3b32781e7af841c67f6fa5f7b681'
SHUKO_VISUAL_SELECTOR = 'app/event/[slug]/shuko-listing.tsx'
SHUKO_VISUAL_APP = frozenset({
    'app/checkout/[slug]/checkout-form.tsx', 'app/checkout/[slug]/checkout-panels.css',
    'app/event/[slug]/event-screen.tsx', SHUKO_VISUAL_SELECTOR, 'app/event/[slug]/shuko-listing.css',
    'tests/e2e/public-runtime-evidence.spec.ts', 'tests/e2e/published-catalogue.spec.ts',
    'tests/e2e/room-identity.spec.ts', 'tests/e2e/seevplus-checkout.spec.ts',
    'tests/mobile-ui.test.mjs',
    'mobile/package-lock.json',
    'mobile/package.json',
    'package-lock.json',
    'package.json',
    'tests/tooling-glob.test.mjs',
    'vendor/minimatch-compat/package.json',
    'vendor/tooling-glob/package.json',
})
SHUKO_VISUAL_CONTROLS = frozenset({
    'ops/vps/code-release.py', 'ops/vps/test_code_release.py',
    'ops/vps/box_office_standby_boundary.py', 'ops/vps/test_box_office_standby_boundary.py',
    'tests/browser-environment.test.mjs', 'tests/d1-recovery-privacy.test.mjs',
})
SHUKO_VISUAL_RUNNING_OVERLAY = frozenset()


def allow_shuko_visual_cloudflare(root, *, repository, ref, event, before, head):
    require((repository, ref, event) == (REPOSITORY, MAIN, 'push')
            and all(SHA.fullmatch(value) for value in (before, head)) and before != head,
            'Shuko visual standby gate expects a canonical main push.')
    before_entries, head_entries = tree(root, before), tree(root, head)
    if SHUKO_VISUAL_SELECTOR in before_entries or SHUKO_VISUAL_SELECTOR not in head_entries:
        return True
    require(git(root, 'rev-parse', 'HEAD').stdout.decode().strip() == head
            and not git(root, 'status', '--porcelain', '--untracked-files=all').stdout
            and ancestor(root, before, head),
            'Shuko visual standby checkout differs from the exact clean main push.')
    for revision, expected in ((SHUKO_VISUAL_MAIN, SHUKO_VISUAL_MAIN_TREE),
                               (SHUKO_VISUAL_APP_BASE, SHUKO_VISUAL_APP_BASE_TREE),
                               (SHUKO_VISUAL_LIVE, SHUKO_VISUAL_LIVE_TREE),
                               (SHUKO_VISUAL_SNAPSHOT, SHUKO_VISUAL_SNAPSHOT_TREE)):
        require(all(SHA.fullmatch(value) for value in (revision, expected))
                and git(root, 'rev-parse', revision + '^{tree}').stdout.decode().strip() == expected,
                'Shuko visual standby exact review pins differ.')
    require(ancestor(root, SHUKO_VISUAL_MAIN, before)
            and ancestor(root, SHUKO_VISUAL_APP_BASE, SHUKO_VISUAL_SNAPSHOT)
            and ancestor(root, SHUKO_VISUAL_SNAPSHOT, head)
            and ancestor(root, SHUKO_VISUAL_LIVE, head), 'Shuko visual standby release ancestry differs.')
    base, snapshot = (tree(root, revision) for revision in (SHUKO_VISUAL_APP_BASE, SHUKO_VISUAL_SNAPSHOT))
    live = tree(root, SHUKO_VISUAL_LIVE)
    require(changed_paths(tree(root, SHUKO_VISUAL_MAIN), before_entries) == SHUKO_VISUAL_CONTROLS
            and changed_paths(base, snapshot) == SHUKO_VISUAL_APP
            and all(before_entries.get(path, ())[:2] == ('100644', 'blob') for path in SHUKO_VISUAL_CONTROLS)
            and all(snapshot.get(path, ())[:2] == ('100644', 'blob') for path in SHUKO_VISUAL_APP),
            'Shuko visual standby inventory exceeds the independent review.')
    composed = {**before_entries, **{path: snapshot[path] for path in SHUKO_VISUAL_APP},
                **{path: live[path] for path in SHUKO_VISUAL_RUNNING_OVERLAY}}
    require(head_entries == composed, 'Shuko visual standby tree differs from the exact review.')
    return False


SHUKO_DISCOVERY_LIVE = '0123541cbed6a9192e8bee409364f5b290300bc3'
SHUKO_DISCOVERY_LIVE_TREE = '5eca8f0bf4dd03e63b4e8e63be5be4ce2f6538c7'
SHUKO_DISCOVERY_SNAPSHOT = '59501e45eee8baa86201b5f9e28b36b52894526d'
SHUKO_DISCOVERY_SNAPSHOT_TREE = '0479bf9cde8f4f46072251ab741f9601ea1cdb7c'
SHUKO_DISCOVERY_CONTROLS = frozenset({
    'ops/vps/code-release.py', 'ops/vps/test_code_release.py',
    'ops/vps/box_office_standby_boundary.py', 'ops/vps/test_box_office_standby_boundary.py',
})


def allow_shuko_discovery_cloudflare(root, **context):
    live = SHUKO_DISCOVERY_LIVE
    if (git(root, 'cat-file', '-e', live + '^{commit}', statuses=(0, 128)).returncode != 0
            or not ancestor(root, live, context['head'])):
        return True
    return allow_cloudflare(root, **context, base=live, base_tree=SHUKO_DISCOVERY_LIVE_TREE,
                            snapshot=SHUKO_DISCOVERY_SNAPSHOT, snapshot_tree=SHUKO_DISCOVERY_SNAPSHOT_TREE,
                            controls=SHUKO_DISCOVERY_CONTROLS)


SHUKO_FLYER_MAIN = '85e31bfa3a1fc80142fa0646c7f75182318b7811'
SHUKO_FLYER_PATH = 'app/checkout/[slug]/checkout-form.tsx'
SHUKO_FLYER_BLOB = '28602a5b894c79271577ab4647351f3a80b000e1'
SHUKO_FLYER_CONTROL_PATHS = frozenset({
    '.github/workflows/browser-audit.yml',
    '.github/workflows/candidate-parallel-checks.yml',
    '.github/workflows/tickets-code-release.yml',
    'ops/vps/box_office_standby_boundary.py',
    'ops/vps/code-release.py',
    'ops/vps/parallel_candidate.py',
    'ops/vps/test_operator_evidence.py',
    'ops/vps/test_parallel_candidate.py',
    'ops/vps/test_code_release.py',
    'ops/vps/test_shuko_flyer_scope.py',
    'ops/vps/test_yorkeway_release.py',
    'scripts/prepare-shuko-flyer-fixture.mjs',
    'tests/e2e/shuko-checkout-flyer.spec.ts',
    'tests/repository-boundaries.test.mjs',
    'tests/test_candidate_parallel_workflow.py',
})


def allow_shuko_flyer_cloudflare(root, *, repository, ref, event, before, head):
    if (git(root, 'cat-file', '-e', SHUKO_FLYER_MAIN + '^{commit}', statuses=(0, 128)).returncode != 0
            or not ancestor(root, SHUKO_FLYER_MAIN, before)):
        return True
    main, prior, current = map(lambda rev: tree(root, rev), (SHUKO_FLYER_MAIN, before, head))
    controls_pending = changed_paths(main, prior) == SHUKO_FLYER_CONTROL_PATHS
    changed = changed_paths(prior, current)
    controls_land = before == SHUKO_FLYER_MAIN and 'ops/vps/test_shuko_flyer_scope.py' in changed
    correction = before == '4a52f1fca1daa6ff5b1b544002f37e293cb7f695'
    url_correction = before == '62bfaaee34c0fc053d871157640ffb872bb61482'
    if not (controls_land or controls_pending or correction or url_correction):
        return True
    require((repository, ref, event) == (REPOSITORY, MAIN, 'push')
            and ancestor(root, before, head)
            and git(root, 'rev-parse', 'HEAD').stdout.decode().strip() == head
            and not git(root, 'status', '--porcelain', '--untracked-files=all').stdout,
            'Flyer-only standby boundary requires a clean canonical main push.')
    if url_correction:
        require(changed == {'tests/e2e/shuko-checkout-flyer.spec.ts', 'ops/vps/box_office_standby_boundary.py', 'ops/vps/test_code_release.py'}
                and all(current[p][:2] == ('100644', 'blob') for p in changed),
                'The flyer URL assertion correction must not affect application or standby.')
    elif correction:
        require(changed == {'tests/repository-boundaries.test.mjs', 'ops/vps/code-release.py', 'ops/vps/box_office_standby_boundary.py', 'ops/vps/test_code_release.py'}
                and all(current[p][:2] == ('100644', 'blob') for p in changed),
                'The flyer contract correction must not affect application or standby.')
    elif controls_land:
        require(changed == SHUKO_FLYER_CONTROL_PATHS
                and all(current[p][:2] == ('100644', 'blob') for p in changed),
                'Flyer controls changed outside their isolated source inventory.')
    else:
        require(changed == {SHUKO_FLYER_PATH}
                and current[SHUKO_FLYER_PATH] == ('100644', 'blob', SHUKO_FLYER_BLOB),
                'Flyer activation must not carry unrelated updates; standby untouched.')
    return False


# One exact VPS-only SeevCash verifier release. Not a provider routing change.
SEEV_RELEASE_MAIN = 'd2178a7a06b38e249d25aaee2120ed9c24652064'
SEEV_RELEASE_MAIN_TREE = '01068b5b7e2254df27cb1b563856facced5c4397'
SEEV_RELEASE_SNAPSHOT = '5cc430ecca63617c20e41672cbe511586ebf9d73'
SEEV_RELEASE_TREE = 'a0ee4f5c58c1c98a8d9148ba8409c399e19a8eff'
SEEV_RELEASE_CONTROLS = frozenset({
    'tests/d1-recovery-privacy.test.mjs',
    'ops/vps/box_office_standby_boundary.py',
    'ops/vps/code-release.py',
    'ops/vps/test_box_office_standby_boundary.py',
    'ops/vps/test_code_release.py',
    'ops/vps/test_yorkeway_release.py',
})
SEEV_RELEASE_APP = frozenset({
    'docs/runbooks/seevplus.md',
    'lib/seevplus.ts',
    'package-lock.json',
    'package.json',
    'runtime/vps/package.json',
    'tests/e2e/my-nights-studio.spec.ts',
    'tests/e2e/shuko-announcement.spec.ts',
    'tests/e2e/shuko-catalogue-lock.ts',
    'tests/e2e/shuko-checkout-flyer.spec.ts',
    'tests/repository-boundaries.test.mjs',
    'tests/seevplus.test.ts',
    'tests/tooling-glob.test.mjs',
    'vendor/minimatch-compat/package.json',
})


def allow_seev_verifier_cloudflare(root, *, repository, ref, event, before, head):
    old, current = tree(root, before), tree(root, head)
    changed = changed_paths(old, current)
    # Watch the exact control-to-application transition only. Unrelated normal
    # changes retain the existing rules; a partial/mixed verifier push fails closed.
    if (not (changed & SEEV_RELEASE_APP)
            or git(root, 'cat-file', '-e', SEEV_RELEASE_MAIN + '^{commit}', statuses=(0, 128)).returncode != 0
            or not ancestor(root, SEEV_RELEASE_MAIN, before)):
        return True
    base = tree(root, SEEV_RELEASE_MAIN)
    if changed_paths(base, old) != SEEV_RELEASE_CONTROLS:
        # A first push carrying the reviewed verifier may not omit trusted controls.
        available = git(root, 'cat-file', '-e', SEEV_RELEASE_SNAPSHOT + '^{commit}',
                        statuses=(0, 128)).returncode == 0
        require(not (available and ancestor(root, SEEV_RELEASE_SNAPSHOT, head)
                     and not ancestor(root, SEEV_RELEASE_SNAPSHOT, before)),
                'Seev verifier requires its separately merged VPS controls; standby untouched.')
        return True
    require((repository, ref, event) == (REPOSITORY, MAIN, 'push')
            and ancestor(root, before, head)
            and git(root, 'rev-parse', 'HEAD').stdout.decode().strip() == head
            and not git(root, 'status', '--porcelain', '--untracked-files=all').stdout,
            'Seev verifier requires a clean canonical push; standby untouched.')
    require(git(root, 'rev-parse', SEEV_RELEASE_MAIN + '^{tree}').stdout.decode().strip() == SEEV_RELEASE_MAIN_TREE
            and git(root, 'rev-parse', SEEV_RELEASE_SNAPSHOT + '^{tree}').stdout.decode().strip() == SEEV_RELEASE_TREE
            and ancestor(root, SEEV_RELEASE_SNAPSHOT, head)
            and changed == SEEV_RELEASE_APP
            and all(old[p][:2] == ('100644', 'blob') for p in SEEV_RELEASE_CONTROLS),
            'Seev verifier scope or ancestry changed; standby untouched.')
    reviewed = tree(root, SEEV_RELEASE_SNAPSHOT)
    require(current == {**reviewed, **{p: old[p] for p in SEEV_RELEASE_CONTROLS}},
            'Seev verifier tree differs from independent review; standby untouched.')
    return False


GUEST_LIST_MAIN = 'e9a0a48c85d3de5814a75d087caece96ddf9f5a4'
GUEST_LIST_MAIN_TREE = '20cb95748731f7be417102463b3f3e8f936dcd8b'
GUEST_LIST_SNAPSHOT = 'cd9203b1510faff5b950447ff39d65e553c3c362'
GUEST_LIST_SNAPSHOT_TREE = '7fcc31e0a8ca2ffcead609f602e55b2fa5439ca8'
GUEST_LIST_CONTROLS = frozenset({
    'ops/vps/box_office_standby_boundary.py',
    'ops/vps/code-release.py',
    'ops/vps/test_code_release.py',
    'ops/vps/test_yorkeway_release.py',
})


DECEMBER_MAIN = '77dd635f1496da403ebda00619d865eeca37125e'
DECEMBER_MAIN_TREE = '7c448cdee69dfd6af0ec5a5eac2bc57acd524a54'
DECEMBER_SNAPSHOT = '9ca54ca013289f7e1e49bac241a655e96f5bd766'
DECEMBER_TREE = '4e809598c2d34b9be3f2b66e2f8a4df1746f08c3'
DECEMBER_CONTROLS = frozenset({
    'ops/vps/test_yorkeway_release.py',
    'ops/vps/code-release.py', 'ops/vps/test_code_release.py',
    'ops/vps/box_office_standby_boundary.py', 'ops/vps/test_box_office_standby_boundary.py',
})


CALENDAR_BASE = 'cab81baa799ae75034d701f330d6c77678075cd7'
CALENDAR_BASE_TREE = '578747932730f64a97d25a5de0791a194cfd25a6'
CALENDAR_SNAPSHOT = 'dbf39b5b97e9b1eb0365f78da9ee67f4546f7973'
CALENDAR_TREE = '08c5ae40bc582ab7650fb0d574ab3708f73815a6'
CALENDAR_CONTROLS = DECEMBER_CONTROLS

ROOM_DROP_BASE = 'd1c2c04d0bcba5b28c74d350208b7caf82312c3a'
ROOM_DROP_BASE_TREE = 'a912b5e91cc3697185cd66bce0b1e0f18c7db4ea'
ROOM_DROP_SNAPSHOT = 'c465c1a25fd08eda1731e801492a60799d44a322'
ROOM_DROP_TREE = '13b645b17cf141c3ee77d9b05d871119168b479c'
ROOM_DROP_CONTROLS = DECEMBER_CONTROLS

ROOM_VITE_BASE = 'f2428637cc77464a229d08a73c1b38a603dbd682'
ROOM_VITE_BASE_TREE = '2ca50063f97d78b2017a240b9d3fc1706edf2684'
ROOM_VITE_SNAPSHOT = '5a5a014a805a966956fe6959179f89c52ed9ae4f'
ROOM_VITE_TREE = '2f96c1fc4bcabbc5b9cbbf7e68f73d211a67a6e3'
ROOM_VITE_CONTROLS = frozenset({
    'ops/vps/code-release.py', 'ops/vps/test_code_release.py',
    'ops/vps/box_office_standby_boundary.py', 'ops/vps/test_box_office_standby_boundary.py',
})


ROOM_RETURN_BASE = 'd96cf53da4b9c9a2a1ca715a24c73d524a3d97f3'
ROOM_RETURN_BASE_TREE = 'd61f05b7f59c4bedbdb4185a8d37a409d3b69ac7'
ROOM_RETURN_SNAPSHOT = '20049031807ecd551bc0aff1cb210ab19cbcfbfa'
ROOM_RETURN_TREE = '1424fc7f84cdd6ea52839f24d45e3824edf3bed8'
ROOM_RETURN_CONTROLS = ROOM_VITE_CONTROLS

SHUKO_EMAIL_BASE = '2c64dc4ce67037c32b28cff9ea65539116bd2114'
SHUKO_EMAIL_BASE_TREE = '4248a13ed63596ee489738d1511bc1b0d17cc75c'
SHUKO_EMAIL_SNAPSHOT = '049b3a94c28b8e87616f1d6a8743e82c582ef3df'
SHUKO_EMAIL_TREE = 'ceb907aa3d58732321a191aab07182ae33cbfcc5'
SHUKO_EMAIL_CONTROLS = ROOM_RETURN_CONTROLS

HOME_PREVIEW_BASE = '56435b4eb5bc50568ffab2f4bd628560f09b8ac5'
HOME_PREVIEW_BASE_TREE = 'a021d7ee4cd4dab4e72d57bbfb0521fa996247f8'
HOME_PREVIEW_SNAPSHOT = 'e29de6909e56f4d1c18eef8dd24b891221ac40d1'
HOME_PREVIEW_TREE = 'd9ab528775386b700edcfed2ba7d2a2cd42001fe'
HOME_PREVIEW_CONTROLS = ROOM_RETURN_CONTROLS

STAFF_HOST_BASE = '4c33a1366c889a1fa624309c08d8b0e4ad166425'
STAFF_HOST_BASE_TREE = 'ceb20554c3c2683c6479ef68efce73a22994b263'
STAFF_HOST_SNAPSHOT = '382c631fb1c1c6ffbb9400fc9452904331d515e5'
STAFF_HOST_TREE = '3bb9daf4eafdcdb71170668a63feed7cb86622ac'
STAFF_HOST_CONTROLS = ROOM_RETURN_CONTROLS

HOST_SUITE_BASE = '0a64c336164ffdd84bcfe724b932177486d2d5fa'
HOST_SUITE_BASE_TREE = 'aa6b839e7ee14ecf09e968b5e3ac60e1780a1e42'
HOST_SUITE_SNAPSHOT = '034329d7e31b53e9b6eeba117c1654f0e97b1abb'
HOST_SUITE_TREE = 'fcdac0f17844c041d90b6dff6a2ace6501ae55a6'
HOST_SUITE_CONTROLS = ROOM_RETURN_CONTROLS
OPENING_RSVP_BASE = 'fc239906d779163c629729d68b49c4146bbc7463'
OPENING_RSVP_BASE_TREE = '9fa4239669793cb11018bd4a49fc5d86ee3c7d3c'
OPENING_RSVP_SNAPSHOT = 'e8375b4e8fc92c2d4f10b21be2c58d2c579a44bf'
OPENING_RSVP_TREE = '315cd3e9c51e42be068bffefea369f2de93fc8be'
OPENING_RSVP_CONTROLS = ROOM_RETURN_CONTROLS

RSVP_ROSTER_BASE = 'd139c43ada0c18672fae71c0a4d21dbc90172a85'
RSVP_ROSTER_BASE_TREE = 'd6aec047f06805a1cad6d5e9c926b038ba2f46ec'
RSVP_ROSTER_SNAPSHOT = 'd6b5585e13b57fada891ed9e046187aac97ea1d3'
RSVP_ROSTER_TREE = 'b56b207a46197ce9d8cc68dbd65ce1322f2a597c'
RSVP_ROSTER_CONTROLS = ROOM_RETURN_CONTROLS | frozenset({'ops/vps/test_yorkeway_release.py'})

PROVIDER_DASHBOARD_BASE = 'd2fb9afad07b796a62673262915a224c5aa654e3'
PROVIDER_DASHBOARD_BASE_TREE = '376f0029a29c8b74306702fb68ded8a39e5d7e5f'
PROVIDER_DASHBOARD_SNAPSHOT = '8fd00a633f69e014925942373a9369815a207456'
PROVIDER_DASHBOARD_TREE = '4c35a4fd5e325232a23c7d912b565f8c521b104f'
PROVIDER_DASHBOARD_CONTROLS = RSVP_ROSTER_CONTROLS

SHUKO_CHAT_BASE = 'c168f141b5d025eb6aa2160309953484095da91e'
SHUKO_CHAT_BASE_TREE = '302fc9a1f04c913623b17aa23951035e8e17945a'
SHUKO_CHAT_SNAPSHOT = '717a85b3dac94510c8f6eeb28e3cdf30af328c85'
SHUKO_CHAT_TREE = 'd51c16c8bbc572fee40c075bf717ac0abcc4dc64'
SHUKO_CHAT_CONTROLS = RSVP_ROSTER_CONTROLS

ROOM_OPTIN_BASE = '833b43e712ce31eef49d9abcad7e4160a978dbba'
ROOM_OPTIN_BASE_TREE = '7c6e3cc052adb37dd8d9ba95653a6d3f030ee74e'
ROOM_OPTIN_SNAPSHOT = '9012fe4bfdc4eb215ceb35890a84930fac41ca9e'
ROOM_OPTIN_TREE = '1d3c44cdc50bbf6fdb6c2933a42a708cb71b2e50'
ROOM_OPTIN_CONTROLS = RSVP_ROSTER_CONTROLS

REGISTRATION_REPEAT_BASE = '5e54e1dbb5911d16b9170de0d7c0a0326faaf41f'
REGISTRATION_REPEAT_BASE_TREE = '34d1cf20cb1f9e44dcc09cbb8840e85918a227c2'
REGISTRATION_REPEAT_SNAPSHOT = 'd601fb19299ee605fd2298ecb4c62e0165f19fa7'
REGISTRATION_REPEAT_TREE = 'db3d04fd61fd93d79ffe2ceb913a5aff5510a479'
REGISTRATION_REPEAT_CONTROLS = RSVP_ROSTER_CONTROLS

ROOM_GESTURES_BASE = 'e68b64a0669c80e53bf9270e815fba0ca97c2c9e'
ROOM_GESTURES_BASE_TREE = 'fdf3f8839e1ce89a2d49ca0216994820676d8526'
ROOM_GESTURES_SNAPSHOT = 'fc08c34ef0c8f151a5cde505e9b7f9c74163787a'
ROOM_GESTURES_TREE = 'dec1a6df03d839bda097a65b8819b26717bf5338'
ROOM_GESTURES_CONTROLS = RSVP_ROSTER_CONTROLS

VERIFIED_ROOM_HOST_BASE = 'b8b0e403241f623eb6e917835fc559df31babe68'
VERIFIED_ROOM_HOST_BASE_TREE = '97bc2acf40afa862a4d4905debfa69754993bab4'
VERIFIED_ROOM_HOST_SNAPSHOT = '2840a9bc15a8955b7c10e3024ae713ccbe15c370'
VERIFIED_ROOM_HOST_TREE = 'b835b38656795e22b02eb7b192df503d45cc0f5e'
VERIFIED_ROOM_HOST_CONTROLS = RSVP_ROSTER_CONTROLS

MOMO_FALLBACK_BASE = 'b9d1bec34189e00e0eee4b1c15c4a91a8cafddd4'
MOMO_FALLBACK_BASE_TREE = '0e06228ca012063bcf77468ff16b316577eef890'
MOMO_FALLBACK_SNAPSHOT = 'dc211683278b31e4bbcbae4a4e65fdf7c7af4dce'
MOMO_FALLBACK_TREE = 'e77ea150401ba9893c17a45a0cb87d77f22f2108'
MOMO_FALLBACK_CONTROLS = RSVP_ROSTER_CONTROLS

OYARA_MAIN = '98def08cd3db3dafc96a22cc4d6ecb92bd6a5eab'
OYARA_MAIN_TREE = 'bec5c81b320885644a0ad79c832038276aa94bfc'
OYARA_SNAPSHOT = 'bb05efd4f11f751aa93fc0a1befcb801333e2410'
OYARA_TREE = '61b0a6f98b82d605c977c4b136836c95cb37feb0'
OYARA_CONTROLS = RSVP_ROSTER_CONTROLS

ROOM_READ_BASE = 'df200c618826eba89cd4d380af48f37e01efae60'
ROOM_READ_BASE_TREE = '40e1734c8834a9454ea9dbbe20c0e634726bb2ee'
ROOM_READ_SNAPSHOT = '8b17de2f63093e710121b700354b08363c582843'
ROOM_READ_TREE = '114cd9b532950845c5ea89e828f9abe867c45dec'
ROOM_READ_CONTROLS = RSVP_ROSTER_CONTROLS

ROOM_MENTIONS_BASE = 'd7e9364d7fb43237d7f17101e5f0404ac10d808a'
ROOM_MENTIONS_BASE_TREE = 'b47f895cb9facb792261ff2ca6cf52ca6ecac609'
ROOM_MENTIONS_SNAPSHOT = 'b53f211e01a0f52db6bec65ed903fecd8e7c7079'
ROOM_MENTIONS_TREE = '3455c54ca6f31168b1eeb1cac74446360ddd388f'
ROOM_MENTIONS_CONTROLS = RSVP_ROSTER_CONTROLS

ROOM_KEYBOARD_BASE = 'a45da5422168c7cdd6fb4022539729303d12a05b'
ROOM_KEYBOARD_BASE_TREE = 'a180d5a76de411bc02936b60321ee63c8df4e795'
ROOM_KEYBOARD_SNAPSHOT = '14fe2ae4262936864d90ba71ab2a75d109809905'
ROOM_KEYBOARD_TREE = '31982ff38e1db0470d00ae3a9bf0e6e0387cf0d5'
ROOM_KEYBOARD_CONTROLS = RSVP_ROSTER_CONTROLS

OWNER_HOST_LINK_BASE = '7228f93402a661db464d8670fda7889381243c4b'
OWNER_HOST_LINK_BASE_TREE = '8cbe17d4a1f03726e94acc4fe589d48c6c8a1fcd'
OWNER_HOST_LINK_SNAPSHOT = '16ad7cdf9937f4b20a3ce894919923141adf072e'
OWNER_HOST_LINK_TREE = '9b9c995eb169389fd84e416128aedab21dc5db50'
OWNER_HOST_LINK_CONTROLS = RSVP_ROSTER_CONTROLS


def main():
    try:
        context = dict(repository=os.environ['GITHUB_REPOSITORY'],
            ref=os.environ['GITHUB_REF'], event=os.environ['GITHUB_EVENT_NAME'],
            before=os.environ['BECORE_PUSH_BEFORE'], head=os.environ['GITHUB_SHA'])
        allowed = allow_cloudflare(Path.cwd(), **context,
            base=os.environ['BECORE_BOX_BASE'], base_tree=os.environ['BECORE_BOX_BASE_TREE'],
            snapshot=os.environ['BECORE_BOX_SNAPSHOT'], snapshot_tree=os.environ['BECORE_BOX_SNAPSHOT_TREE'])
        if allowed:
            allowed = allow_cloudflare(Path.cwd(), **context, controls=CANVAS_CONTROLS,
                base=os.environ['BECORE_CANVAS_BASE'], base_tree=os.environ['BECORE_CANVAS_BASE_TREE'],
                snapshot=os.environ['BECORE_CANVAS_SNAPSHOT'], snapshot_tree=os.environ['BECORE_CANVAS_SNAPSHOT_TREE'])
        if allowed:
            allowed = allow_cloudflare(Path.cwd(), **context, controls=UNIFIED_CONTROLS,
                base=os.environ['BECORE_UNIFIED_BASE'], base_tree=os.environ['BECORE_UNIFIED_BASE_TREE'],
                snapshot=os.environ['BECORE_UNIFIED_SNAPSHOT'], snapshot_tree=os.environ['BECORE_UNIFIED_SNAPSHOT_TREE'])
        if allowed:
            allowed = allow_cloudflare(Path.cwd(), **context, controls=DROP_ART_CONTROLS,
                base=os.environ['BECORE_DROP_ART_BASE'], base_tree=os.environ['BECORE_DROP_ART_BASE_TREE'],
                snapshot=os.environ['BECORE_DROP_ART_SNAPSHOT'], snapshot_tree=os.environ['BECORE_DROP_ART_SNAPSHOT_TREE'])
        if (allowed and git(Path.cwd(), 'cat-file', '-e', DROP_HOME_LIVE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), DROP_HOME_LIVE, context['head'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=DROP_HOME_CONTROLS,
                base=DROP_HOME_LIVE, base_tree=DROP_HOME_BASE_TREE,
                snapshot=DROP_HOME_SNAPSHOT, snapshot_tree=DROP_HOME_SNAPSHOT_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', SHUKO_LIVE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), SHUKO_LIVE, context['head'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=SHUKO_CONTROLS,
                base=SHUKO_LIVE, base_tree=SHUKO_BASE_TREE,
                snapshot=SHUKO_SNAPSHOT, snapshot_tree=SHUKO_SNAPSHOT_TREE)
        if allowed:
            allowed = allow_shuko_paid_cloudflare(Path.cwd(), **context)
        if allowed:
            allowed = allow_shuko_visual_cloudflare(Path.cwd(), **context)
        if allowed:
            allowed = allow_shuko_discovery_cloudflare(Path.cwd(), **context)
        if allowed:
            allowed = allow_shuko_flyer_cloudflare(Path.cwd(), **context)
        if allowed:
            allowed = allow_seev_verifier_cloudflare(Path.cwd(), **context)
        # Guest List controls follow the merged app, not historical standby families.
        if allowed and 'styles/guest-list-experience.css' in tree(Path.cwd(), context['before']):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=GUEST_LIST_CONTROLS,
                base=GUEST_LIST_MAIN, base_tree=GUEST_LIST_MAIN_TREE,
                snapshot=GUEST_LIST_SNAPSHOT, snapshot_tree=GUEST_LIST_SNAPSHOT_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', DECEMBER_MAIN + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), DECEMBER_MAIN, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=DECEMBER_CONTROLS,
                base=DECEMBER_MAIN, base_tree=DECEMBER_MAIN_TREE,
                snapshot=DECEMBER_SNAPSHOT, snapshot_tree=DECEMBER_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', CALENDAR_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), CALENDAR_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=CALENDAR_CONTROLS,
                base=CALENDAR_BASE, base_tree=CALENDAR_BASE_TREE,
                snapshot=CALENDAR_SNAPSHOT, snapshot_tree=CALENDAR_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', ROOM_DROP_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), ROOM_DROP_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=ROOM_DROP_CONTROLS,
                base=ROOM_DROP_BASE, base_tree=ROOM_DROP_BASE_TREE,
                snapshot=ROOM_DROP_SNAPSHOT, snapshot_tree=ROOM_DROP_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', ROOM_VITE_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), ROOM_VITE_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=ROOM_VITE_CONTROLS,
                base=ROOM_VITE_BASE, base_tree=ROOM_VITE_BASE_TREE,
                snapshot=ROOM_VITE_SNAPSHOT, snapshot_tree=ROOM_VITE_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', ROOM_RETURN_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), ROOM_RETURN_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=ROOM_RETURN_CONTROLS,
                base=ROOM_RETURN_BASE, base_tree=ROOM_RETURN_BASE_TREE,
                snapshot=ROOM_RETURN_SNAPSHOT, snapshot_tree=ROOM_RETURN_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', SHUKO_EMAIL_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), SHUKO_EMAIL_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=SHUKO_EMAIL_CONTROLS,
                base=SHUKO_EMAIL_BASE, base_tree=SHUKO_EMAIL_BASE_TREE,
                snapshot=SHUKO_EMAIL_SNAPSHOT, snapshot_tree=SHUKO_EMAIL_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', HOME_PREVIEW_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), HOME_PREVIEW_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=HOME_PREVIEW_CONTROLS,
                base=HOME_PREVIEW_BASE, base_tree=HOME_PREVIEW_BASE_TREE,
                snapshot=HOME_PREVIEW_SNAPSHOT, snapshot_tree=HOME_PREVIEW_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', STAFF_HOST_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), STAFF_HOST_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=STAFF_HOST_CONTROLS,
                base=STAFF_HOST_BASE, base_tree=STAFF_HOST_BASE_TREE,
                snapshot=STAFF_HOST_SNAPSHOT, snapshot_tree=STAFF_HOST_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', HOST_SUITE_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), HOST_SUITE_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=HOST_SUITE_CONTROLS,
                base=HOST_SUITE_BASE, base_tree=HOST_SUITE_BASE_TREE,
                snapshot=HOST_SUITE_SNAPSHOT, snapshot_tree=HOST_SUITE_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', OPENING_RSVP_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), OPENING_RSVP_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=OPENING_RSVP_CONTROLS,
                base=OPENING_RSVP_BASE, base_tree=OPENING_RSVP_BASE_TREE,
                snapshot=OPENING_RSVP_SNAPSHOT, snapshot_tree=OPENING_RSVP_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', RSVP_ROSTER_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), RSVP_ROSTER_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=RSVP_ROSTER_CONTROLS,
                base=RSVP_ROSTER_BASE, base_tree=RSVP_ROSTER_BASE_TREE,
                snapshot=RSVP_ROSTER_SNAPSHOT, snapshot_tree=RSVP_ROSTER_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', PROVIDER_DASHBOARD_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), PROVIDER_DASHBOARD_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=PROVIDER_DASHBOARD_CONTROLS,
                base=PROVIDER_DASHBOARD_BASE, base_tree=PROVIDER_DASHBOARD_BASE_TREE,
                snapshot=PROVIDER_DASHBOARD_SNAPSHOT, snapshot_tree=PROVIDER_DASHBOARD_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', SHUKO_CHAT_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), SHUKO_CHAT_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=SHUKO_CHAT_CONTROLS,
                base=SHUKO_CHAT_BASE, base_tree=SHUKO_CHAT_BASE_TREE,
                snapshot=SHUKO_CHAT_SNAPSHOT, snapshot_tree=SHUKO_CHAT_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', ROOM_OPTIN_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), ROOM_OPTIN_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=ROOM_OPTIN_CONTROLS,
                base=ROOM_OPTIN_BASE, base_tree=ROOM_OPTIN_BASE_TREE,
                snapshot=ROOM_OPTIN_SNAPSHOT, snapshot_tree=ROOM_OPTIN_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', REGISTRATION_REPEAT_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), REGISTRATION_REPEAT_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=REGISTRATION_REPEAT_CONTROLS,
                base=REGISTRATION_REPEAT_BASE, base_tree=REGISTRATION_REPEAT_BASE_TREE,
                snapshot=REGISTRATION_REPEAT_SNAPSHOT, snapshot_tree=REGISTRATION_REPEAT_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', ROOM_GESTURES_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), ROOM_GESTURES_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=ROOM_GESTURES_CONTROLS,
                base=ROOM_GESTURES_BASE, base_tree=ROOM_GESTURES_BASE_TREE,
                snapshot=ROOM_GESTURES_SNAPSHOT, snapshot_tree=ROOM_GESTURES_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', VERIFIED_ROOM_HOST_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), VERIFIED_ROOM_HOST_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=VERIFIED_ROOM_HOST_CONTROLS,
                base=VERIFIED_ROOM_HOST_BASE, base_tree=VERIFIED_ROOM_HOST_BASE_TREE,
                snapshot=VERIFIED_ROOM_HOST_SNAPSHOT, snapshot_tree=VERIFIED_ROOM_HOST_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', OYARA_MAIN + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), OYARA_MAIN, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=OYARA_CONTROLS,
                base=OYARA_MAIN, base_tree=OYARA_MAIN_TREE,
                snapshot=OYARA_SNAPSHOT, snapshot_tree=OYARA_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', MOMO_FALLBACK_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), MOMO_FALLBACK_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=MOMO_FALLBACK_CONTROLS,
                base=MOMO_FALLBACK_BASE, base_tree=MOMO_FALLBACK_BASE_TREE,
                snapshot=MOMO_FALLBACK_SNAPSHOT, snapshot_tree=MOMO_FALLBACK_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', ROOM_READ_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), ROOM_READ_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=ROOM_READ_CONTROLS,
                base=ROOM_READ_BASE, base_tree=ROOM_READ_BASE_TREE,
                snapshot=ROOM_READ_SNAPSHOT, snapshot_tree=ROOM_READ_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', ROOM_MENTIONS_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), ROOM_MENTIONS_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=ROOM_MENTIONS_CONTROLS,
                base=ROOM_MENTIONS_BASE, base_tree=ROOM_MENTIONS_BASE_TREE,
                snapshot=ROOM_MENTIONS_SNAPSHOT, snapshot_tree=ROOM_MENTIONS_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', ROOM_KEYBOARD_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), ROOM_KEYBOARD_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=ROOM_KEYBOARD_CONTROLS,
                base=ROOM_KEYBOARD_BASE, base_tree=ROOM_KEYBOARD_BASE_TREE,
                snapshot=ROOM_KEYBOARD_SNAPSHOT, snapshot_tree=ROOM_KEYBOARD_TREE)
        if (allowed and git(Path.cwd(), 'cat-file', '-e', OWNER_HOST_LINK_BASE + '^{commit}',
                            statuses=(0, 128)).returncode == 0
                and ancestor(Path.cwd(), OWNER_HOST_LINK_BASE, context['before'])):
            allowed = allow_cloudflare(Path.cwd(), **context, controls=OWNER_HOST_LINK_CONTROLS,
                base=OWNER_HOST_LINK_BASE, base_tree=OWNER_HOST_LINK_BASE_TREE,
                snapshot=OWNER_HOST_LINK_SNAPSHOT, snapshot_tree=OWNER_HOST_LINK_TREE)
        with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as output:
            output.write(f'allow_cloudflare={str(allowed).lower()}\n')
        print('Existing Cloudflare path.' if allowed else 'Exact VPS-only release; Cloudflare untouched.')
    except (BoundaryError, KeyError, OSError, subprocess.TimeoutExpired, ValueError) as exc:
        print(str(exc) if isinstance(exc, BoundaryError) else 'Box Office standby verification failed; Cloudflare untouched.')
        raise SystemExit(1) from None


if __name__ == '__main__':
    main()
