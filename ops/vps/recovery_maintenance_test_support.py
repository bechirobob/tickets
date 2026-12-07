"""Test-only reconstruction of maintenance controls; never release admission."""
import hashlib
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]
PATHS = ('.github/workflows/d1-recovery-rehearsal.yml', 'scripts/check-d1-recovery-runtime.mjs',
         'tests/d1-recovery-privacy.test.mjs', 'docs/runbooks/d1-recovery.md',
         '.github/workflows/deploy.yml', '.github/workflows/vps-runtime.yml',
         'ops/vps/recovery_maintenance.py', 'ops/vps/recovery_maintenance_test_support.py',
         'ops/vps/test_recovery_maintenance.py', 'ops/vps/test_code_release.py',
         'ops/vps/test_operator_evidence.py', 'ops/vps/test_runtime_workflow_contract.py',
         'ops/vps/test_yorkeway_release.py')
RECOVERY_ADDITIONS = {'ops/vps/recovery_maintenance.py', 'ops/vps/recovery_maintenance_test_support.py',
                      'ops/vps/test_recovery_maintenance.py'}
# Existing staged-archive fixture builders consume ADDITIONS for the current
# checked-out archive. Historical recovery overlay allowance stays separate.
ADDITIONS = RECOVERY_ADDITIONS | {
    'ops/vps/box_office_standby_boundary.py', 'ops/vps/test_box_office_standby_boundary.py',
    'ops/vps/test_shuko_release.py',
}

def digest(raw):
    return hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\0' + raw).hexdigest()

# Captured once from the executing reviewed suite, not the candidate fixture.
# The release classifier independently authenticates the immutable payload tree.
OVERLAY = {name: ('100644', digest((ROOT / name).read_bytes())) for name in PATHS if (ROOT / name).is_file()}
BASE_WORKFLOWS = {'.github/workflows/deploy.yml': '0bf4539141356389a96f768ac8305e1355d86834',
                  '.github/workflows/vps-runtime.yml': '06bdc48477eb0977ed471e549630bd6070758a95'}


BOX_OFFICE_DEPLOY_BLOB = 'ffc2efacd307da66d64e55d3af524011819da3f8'
PRE_BOX_OFFICE_DEPLOY_BLOB = '268260bd7642ee1430568aaeeff0a788389535e8'


def restore_box_office_deploy(raw):
    """Only the exact checked-in overlay may restore the earlier reviewed byte shape."""
    if digest(raw) == '4de9bb14777c0d418def63d9aafacda63fb987be':
        shuko_paths = b"      - 'tests/e2e/shuko-announcement.spec.ts'\n      - 'ops/vps/test_shuko_release.py'\n"
        assert raw.count(shuko_paths) == 1
        raw = raw.replace(shuko_paths, b'', 1)
        assert digest(raw) == 'a78748aeaa160c7bb3824b5b32ee828403dae287'
    if digest(raw) == 'a78748aeaa160c7bb3824b5b32ee828403dae287':
        focused_paths = b"      - 'ops/vps/parallel_candidate.py'\n      - 'ops/vps/test_parallel_candidate.py'\n"
        assert raw.count(focused_paths) == 1
        raw = raw.replace(focused_paths, b'', 1)
        assert digest(raw) == '0407663ab732b9f38cb9bf5bd4551459931f185e'
    if digest(raw) == '0407663ab732b9f38cb9bf5bd4551459931f185e':
        drop_pins = b'          BECORE_DROP_ART_BASE: d671a06454fd9e841455c04b12c19c40a4606ccf\n          BECORE_DROP_ART_BASE_TREE: c91de9deda42744ed3d199dd785428658d26aa92\n          BECORE_DROP_ART_SNAPSHOT: cc5328f3d7390ed860faf953cd0c9dab4f7848d0\n          BECORE_DROP_ART_SNAPSHOT_TREE: bd5297b46c16acec917d029ac215b5b94d54d145\n'
        assert raw.count(drop_pins) == 1
        raw = raw.replace(drop_pins, b'')
        assert digest(raw) == '1d2bd5b0e215a45c9d61be49aab996ac3f32f11e'
    if digest(raw) == '1d2bd5b0e215a45c9d61be49aab996ac3f32f11e':
        unified = b'          BECORE_UNIFIED_BASE: 46ef0197aa524459d26f3ff046c9da75b929881f\n          BECORE_UNIFIED_BASE_TREE: 32b464ae8d13393b41de13d089ec86e08f61629e\n          BECORE_UNIFIED_SNAPSHOT: bbfb1e3de3e344f7dbc0e8210e88725436e898eb\n          BECORE_UNIFIED_SNAPSHOT_TREE: ce5e9e1eac6d3f4cf9d547d11ba9f2fc92c615cc\n'
        if raw.count(unified) != 1:
            raise AssertionError('Unified standby overlay is ambiguous or incomplete')
        raw = raw.replace(unified, b'', 1)
        if digest(raw) != 'b7750995662249f55e2e28a6662f36927083a9e3':
            raise AssertionError('Unified standby altered the underlying reviewed workflow')
    if digest(raw) == 'b7750995662249f55e2e28a6662f36927083a9e3':
        overlay = b'          BECORE_CANVAS_BASE: 024eaef59cb08ef277ec6c1598406d6c4ba06862\n          BECORE_CANVAS_BASE_TREE: 5e4790e1c3cf3262fded40d8178e98dd46a4502e\n          BECORE_CANVAS_SNAPSHOT: afc1dd1b01eaa9841778f099b5f5573a5ac9007b\n          BECORE_CANVAS_SNAPSHOT_TREE: 01edccf5930337b3e885cf947d2af9091aa0a419\n'
        if raw.count(overlay) != 1:
            raise AssertionError('Mobile standby overlay is ambiguous or incomplete')
        raw = raw.replace(overlay, b'', 1)
        if digest(raw) != BOX_OFFICE_DEPLOY_BLOB:
            raise AssertionError('Mobile standby altered the underlying reviewed workflow')
    if digest(raw) != BOX_OFFICE_DEPLOY_BLOB:
        return raw
    paths = (
        b"      - 'ops/vps/box_office_standby_boundary.py'\n"
        b"      - 'ops/vps/test_box_office_standby_boundary.py'\n"
        b"      - 'ops/vps/recovery_maintenance_test_support.py'\n"
        b"      - 'ops/vps/test_audit_readiness.py'\n"
    )
    needs = (b"    needs: [box_office_standby_boundary]\n"
             b"    if: needs.box_office_standby_boundary.outputs.allow_cloudflare == 'true'\n")
    start = b'  box_office_standby_boundary:\n'
    end = b'  deploy:\n'
    if any(raw.count(block) != 1 for block in (paths, needs, start, end)):
        raise AssertionError('Box Office workflow overlay is ambiguous or incomplete')
    left, right = raw.index(start), raw.index(end)
    if left >= right:
        raise AssertionError('Box Office workflow overlay ordering differs')
    raw = (raw[:left] + raw[right:]).replace(paths, b'', 1).replace(needs, b'', 1)
    if digest(raw) != PRE_BOX_OFFICE_DEPLOY_BLOB:
        raise AssertionError('Box Office changed unrelated historical deployment controls')
    return raw



# Test-only reversal for exact reviewed staging workflow inputs.
SEEV_STAGE_WORKFLOW_HISTORY = {'.github/workflows/deploy.yml': ('ed39d4f2b0819059ada8168bf8e817c8f46a76d3',
                                  '4e9ba87690864aa823e7ee31b5730db60943aad3',
                                  ((43, 57, b''),)),
 '.github/workflows/tickets-code-release.yml': ('ff615bf5a2740f3f7e0d830c0105b757638c0d3f',
                                                '2bd7a90faa0be58d3ee492c417beb7ba906d8287',
                                                ((24, 29, b''),
                                                 (86,
                                                  87,
                                                  b"    if: ${{ needs.release.result == 'success' && !inputs.verify_"
                                                  b'only && !inputs.inspect_failed_release }}\n'),
                                                 (110, 113, b''),
                                                 (126, 127, b''),
                                                 (139, 140, b''),
                                                 (151, 163, b''),
                                                 (275, 431, b''),
                                                 (461,
                                                  467,
                                                  b"        run: printf 'Verification only; no deployment, host conn"
                                                  b'ection or production browser checks were performed.\\n\' >> "$GITH'
                                                  b'UB_STEP_SUMMARY"\n'),
                                                 (478,
                                                  479,
                                                  b"    if: github.ref == 'refs/heads/main' && inputs.inspect_failed"
                                                  b'_release && !inputs.verify_only\n'),
                                                 (766, 767, b'    if: ${{ !inputs.verify_only }}\n')))}


def restore_seev_stage_workflow(name, raw):
    family = SEEV_STAGE_WORKFLOW_HISTORY.get(name)
    if family is None or digest(raw) != family[0]:
        return raw
    lines = raw.splitlines(keepends=True)
    for start, end, earlier in reversed(family[2]):
        lines[start:end] = [earlier]
    earlier = b''.join(lines)
    if digest(earlier) != family[1]:
        raise AssertionError('Seev staging workflow did not reconstruct its exact predecessor')
    return earlier


def restore_workflow(name, raw):
    if name == '.github/workflows/deploy.yml' and digest(raw) == '7aa4edf6bfe69277b442413e9259d45ce9984d4f':
        from vip_presentation_pins import DEPLOY_ADDITION, DEPLOY_BASE_BLOB
        assert raw.count(DEPLOY_ADDITION) == 1
        raw = raw.replace(DEPLOY_ADDITION, b'', 1)
        assert digest(raw) == DEPLOY_BASE_BLOB
    if name == '.github/workflows/deploy.yml' and digest(raw) == '1bbc1396dc85ac3ead51c82049db84cd389c8488':
        from tickets_table_payments_pins import DEPLOY_ADDITION, DEPLOY_BASE_BLOB
        assert raw.count(DEPLOY_ADDITION) == 1
        raw = raw.replace(DEPLOY_ADDITION, b'', 1)
        assert digest(raw) == DEPLOY_BASE_BLOB
    if name == '.github/workflows/deploy.yml' and digest(raw) == 'f5e05f00a9029693061a706bccb6d9080869ac99':
        webhook_paths = (
            b"      - 'ops/vps/seev_webhook_release.py'\n"
            b"      - 'ops/vps/test_seev_webhook_admission.py'\n"
            b"      - 'ops/vps/test_seev_webhook_release.py'\n"
            b"      - 'docs/runbooks/seevplus.md'\n"
        )
        assert raw.count(webhook_paths) == 1
        raw = raw.replace(webhook_paths, b'', 1)
        assert digest(raw) == 'ed39d4f2b0819059ada8168bf8e817c8f46a76d3'
    if name not in BASE_WORKFLOWS or b'Classify exact recovery maintenance' not in raw:
        return raw
    raw = restore_seev_stage_workflow(name, raw)
    # Accept only the executing suite's exact new workflow bytes. All historical
    # pin tests still check the reconstructed original bytes below.
    if digest(raw) != OVERLAY[name][1] and digest(raw) != SEEV_STAGE_WORKFLOW_HISTORY.get(name, (None, None))[1]:
        return raw
    if name == '.github/workflows/deploy.yml' and digest(raw) == '4e9ba87690864aa823e7ee31b5730db60943aad3':
        additions = b"      # Release planning and VPS-only browser tooling must not deploy standby.\n      - '.github/workflows/browser-audit.yml'\n      - '.github/workflows/tickets-release-impact.yml'\n      - 'AGENTS.md'\n      - 'docs/reliability/tickets-release-impact.md'\n      - 'scripts/release-impact/release_impact.py'\n      - 'scripts/release-impact/report_release_impact.py'\n      - 'scripts/release-impact/test_release_impact.py'\n      - 'tests/test_tickets_release_impact_routing.py'\n"
        if raw.count(additions) != 1:
            raise AssertionError('Exact release tooling filter must occur once')
        raw = raw.replace(additions, b'', 1)
        if digest(raw) != 'cd4f7ecf5848b1da6991911b23faf5cc1e00d447':
            raise AssertionError('Release tooling altered the previous standby controls')
    # Recognize only the complete reviewed workflow and reconstruct its exact parent.
    policy_workflows = {'.github/workflows/deploy.yml': ('cd4f7ecf5848b1da6991911b23faf5cc1e00d447', '4de9bb14777c0d418def63d9aafacda63fb987be'), '.github/workflows/vps-runtime.yml': ('5451d4327770551a8c02d71dd4ecd4fcef5c7da0', '1828a8f0a00aa407a3f5bd9fa1f8c650e70b3a08')}
    if name in policy_workflows and digest(raw) == policy_workflows[name][0]:
        begin = raw.index(b'          # Begin the one-release Seev policy merge check.\n')
        end_marker = b'          # End the one-release Seev policy merge check.\n'
        end = raw.index(end_marker, begin) + len(end_marker)
        raw = raw[:begin] + raw[end:]
        if digest(raw) != policy_workflows[name][1]:
            raise AssertionError('Seev policy merge changed historical workflow bytes')
    if name == '.github/workflows/deploy.yml':
        raw = restore_box_office_deploy(raw)
    start = raw.index(b'      - name: Classify exact recovery maintenance\n')
    end = raw.index(b'      - name: Verify exact source ancestry', start)
    raw = raw[:start] + raw[end:]
    raw = raw.replace(b"        if: steps.recovery_maintenance.outputs.matches != 'true'\n", b'')
    raw = raw.replace(b'    outputs:\n      recovery_maintenance: ${{ steps.recovery_maintenance.outputs.matches }}\n', b'')
    raw = raw.replace(b"    if: needs.verify.outputs.recovery_maintenance != 'true'\n", b'')
    paths = PATHS[:4]
    if name.endswith('/deploy.yml'):
        block = b'      # Recovery maintenance is not an application release.\n' + b''.join(("      - '"+p+"'\n").encode() for p in paths)
    else:
        block = b'      # Keep exclusions after positive patterns; mixed app changes still run.\n' + b''.join(("      - '!"+p+"'\n").encode() for p in paths)
    if raw.count(block) != 1:
        raise AssertionError('Missing exact recovery exclusions')
    raw = raw.replace(block, b'', 1)
    if digest(raw) != BASE_WORKFLOWS[name]:
        raise AssertionError('Recovery change altered existing release controls')
    return raw


def overlay_manifest(root, manifest, *, staged):
    if not (Path(root) / 'ops/vps/recovery_maintenance.py').exists():
        return
    for name in BASE_WORKFLOWS:
        restore_workflow(name, (Path(root) / name).read_bytes())
    manifest.update({name: value for name, value in OVERLAY.items()
                     if not staged or name in manifest or name in RECOVERY_ADDITIONS})
