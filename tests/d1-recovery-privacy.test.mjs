import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { load } from 'js-yaml';

const root = fileURLToPath(new URL('../', import.meta.url));
const workflow = load(await readFile(new URL('../.github/workflows/d1-recovery-rehearsal.yml', import.meta.url), 'utf8'));
import { checkD1RecoveryRuntime } from '../scripts/check-d1-recovery-runtime.mjs';
const sentinels = [
  'https://export.invalid/fake.sql?signature=FAKE_SIGNED_URL_SENTINEL',
  "INSERT INTO customers VALUES ('FAKE_CUSTOMER_ROW_SENTINEL');",
];

async function fixture(t, command, body) {
  const directory = await mkdtemp(join(tmpdir(), 'tickets-recovery-privacy-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bin = join(directory, 'bin');
  const temporary = join(directory, 'temporary');
  await mkdir(bin);
  await mkdir(temporary);
  await writeFile(join(bin, command), `#!/usr/bin/env bash\nset -eu\n${body}\n`, { mode: 0o700 });
  const exportFile = join(directory, 'fake-export.sql');
  await writeFile(exportFile, '-- Fake offline export; no customer data.\n');
  return {
    directory,
    temporary,
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      TMPDIR: temporary,
      D1_EXPORT_FILE: exportFile,
      RECOVERY_REPORT_FILE: join(directory, 'report.json'),
      TEST_CAPTURE_MODE: join(directory, 'capture-mode.txt'),
      TEST_STDOUT: sentinels[0],
      TEST_STDERR: sentinels[1],
    },
  };
}

const privateOutput = `
stat -Lc '%a' "/proc/$$/fd/1" >"$TEST_CAPTURE_MODE"
printf '%s\\n' "$TEST_STDOUT"
printf '%s\\n' "$TEST_STDERR" >&2
exit "$TEST_EXIT_STATUS"
`;

async function assertPrivate(result, fixture, status) {
  assert.equal(result.error, undefined);
  assert.equal(result.status, status, 'Preserve the original command exit status');
  for (const sentinel of sentinels) {
    assert.ok(!`${result.stdout}${result.stderr}`.includes(sentinel), 'Private diagnostics must not reach either output stream');
  }
  assert.equal((await readFile(fixture.env.TEST_CAPTURE_MODE, 'utf8')).trim(), '600');
  assert.deepEqual(await readdir(fixture.temporary), [], 'Remove private diagnostics and restore files on every exit');
}

for (const status of [0, 7]) {
  test(`SQLite import with status ${status} keeps both output streams private and removes diagnostics`, async t => {
    const files = await fixture(t, 'sqlite3', `
if [[ "$2" == .read* ]]; then
  touch "$1"
  ${privateOutput}
fi
case "$2" in
  'PRAGMA quick_check;'|'PRAGMA integrity_check;') printf 'ok\\n' ;;
  'SELECT COUNT(*) FROM sqlite_master'*) printf '1\\n' ;;
  *) [[ "$1" == '-json' ]]; printf '[{"events":0,"orders":0,"tickets":0}]\\n' ;;
esac`);
    const result = spawnSync('bash', ['--noprofile', '--norc', '-x', 'scripts/rehearse-d1-recovery.sh'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...files.env, TEST_EXIT_STATUS: String(status) },
      timeout: 10_000,
    });
    await assertPrivate(result, files, status);
    assert.equal(result.stderr, `+ set +x\n${status ? 'The isolated SQLite restore failed; private diagnostics have been withheld.\n' : ''}`);
    if (status) {
      assert.equal(result.stdout, '');
      await assert.rejects(readFile(files.env.RECOVERY_REPORT_FILE), { code: 'ENOENT' });
    } else {
      const report = JSON.parse(await readFile(files.env.RECOVERY_REPORT_FILE, 'utf8'));
      assert.deepEqual(JSON.parse(result.stdout), report);
      assert.equal(report.result, 'passed');
      assert.equal(report.productionChanged, false);
      assert.equal(report.restore.quickCheck, 'ok');
      assert.equal(report.restore.integrityCheck, 'ok');
      assert.equal(report.restore.requiredTables, 'present');
      assert.deepEqual(report.restore.rowCounts, { events: 0, orders: 0, tickets: 0 });
    }
  });
}

test('Legacy applicability workflow cannot export customer data or claim restore proof', () => {
  const steps = workflow.jobs.rehearse.steps;
  const uploads = steps.filter(step => step.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].with.path, 'd1-recovery-rehearsal-report.json');
  assert.equal(workflow.jobs.rehearse.env, undefined);
  assert.deepEqual(steps.filter(step => step.run).map(step => step.run), ['node scripts/check-d1-recovery-runtime.mjs']);
});

const revision = 'a'.repeat(40);
const health = { service: 'becore-tickets', runtime: 'vps', active: true, revision };
const version = { service: 'becore-tickets', revision };
function identityFetcher(h = health, v = version, status = 200) {
  return async (url, options) => {
    assert.equal(new URL(url).origin, 'https://tickets.becoreops.com');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['Cache-Control'], 'no-cache');
    return { status, json: async () => url.endsWith('/healthz') ? h : v };
  };
}

test('Verified active VPS classifies legacy D1 without claiming a restore', async () => {
  const report = await checkD1RecoveryRuntime(identityFetcher());
  assert.equal(report.result, 'not-applicable');
  assert.equal(report.restoreTested, false);
  assert.equal(report.legacyTarget, 'becore-tickets-db');
  assert.equal(report.activeRecoveryWorkflow, 'tickets-backup.yml');
  assert.equal(report.revision, revision);
});

for (const [name, h, v, status] of [
  ['inactive VPS', { ...health, active: false }, version, 200],
  ['unknown runtime', { ...health, runtime: 'unknown' }, version, 200],
  ['active D1 requires a new explicit target/schema contract', { ...health, runtime: 'cloudflare' }, version, 200],
  ['unexpected service', { ...health, service: 'other' }, version, 200],
  ['unexpected application', health, { ...version, service: 'other' }, 200],
  ['revision mismatch', health, { ...version, revision: 'b'.repeat(40) }, 200],
  ['missing identity', {}, {}, 200],
  ['invalid revision', { ...health, revision: 'main' }, { ...version, revision: 'main' }, 200],
  ['unavailable endpoint', health, version, 503],
  ['null identity', null, null, 200],
]) {
  test(`Runtime check fails closed: ${name}`, async () => {
    await assert.rejects(checkD1RecoveryRuntime(identityFetcher(h, v, status)));
  });
}

test('Network failures do not count as inactive D1', async () => {
  await assert.rejects(checkD1RecoveryRuntime(async () => { throw new Error('offline'); }));
});

// Exercise the shell against real SQLite via Python's standard-library engine;
// no provider access or sqlite3 CLI installation is needed for these fixtures.
const sqliteShim = `exec python3 - "$@" <<'PYSQL'
import json, sqlite3, sys
args = sys.argv[1:]
json_mode = args[0] == '-json'
if json_mode: args = args[1:]
connection = sqlite3.connect(args[0])
try:
    sql = args[1]
    if sql.startswith('.read '):
        with open(sql[6:]) as source: connection.executescript(source.read())
    else:
        cursor = connection.execute(sql)
        rows = cursor.fetchall()
        if json_mode:
            print(json.dumps([dict(zip([c[0] for c in cursor.description], row)) for row in rows]))
        else:
            for row in rows: print('|'.join(map(str, row)))
finally:
    connection.close()
PYSQL`;
const tables = ['curated_event_records', 'orders', 'tickets', 'staff_accounts', 'consent_records',
  'delivery_events', 'product_metrics_daily', 'platform_announcement_subscriptions',
  'platform_announcement_choices', 'platform_announcement_unsubscribe_tokens', 'platform_announcement_verifications'];
for (const missing of [null, ...tables]) {
  test(`Real SQLite schema: ${missing ? `reject missing ${missing}` : 'complete required schema passes'}`, async t => {
    const files = await fixture(t, 'sqlite3', sqliteShim);
    await writeFile(files.env.D1_EXPORT_FILE, tables.filter(table => table !== missing)
      .map(table => `CREATE TABLE ${table} (id INTEGER);`).join('\n'));
    const result = spawnSync('bash', ['scripts/rehearse-d1-recovery.sh'], {
      cwd: root, encoding: 'utf8', env: files.env, timeout: 10_000,
    });
    assert.equal(result.status, missing ? 1 : 0, result.stderr);
    assert.deepEqual(await readdir(files.temporary), []);
    if (missing) {
      assert.match(result.stderr, new RegExp(`missing required table: ${missing}`));
      await assert.rejects(readFile(files.env.RECOVERY_REPORT_FILE), { code: 'ENOENT' });
    } else {
      const report = JSON.parse(await readFile(files.env.RECOVERY_REPORT_FILE, 'utf8'));
      assert.equal(report.restore.integrityCheck, 'ok');
      assert.equal(report.restore.requiredTables, 'present');
    }
  });
}

test('Integrity mismatch fails without proof and cleans temporary restore', async t => {
  const files = await fixture(t, 'sqlite3', `
case "$2" in
  .read*) touch "$1" ;;
  'PRAGMA quick_check;') printf 'ok\\n' ;;
  *) printf 'corrupt\\n' ;;
esac`);
  const result = spawnSync('bash', ['scripts/rehearse-d1-recovery.sh'], {
    cwd: root, encoding: 'utf8', env: files.env, timeout: 10_000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /did not pass SQLite integrity checks/);
  assert.deepEqual(await readdir(files.temporary), []);
  await assert.rejects(readFile(files.env.RECOVERY_REPORT_FILE), { code: 'ENOENT' });
});

for (const mode of ['success', 'network-error', 'invalid-json']) {
  test(`Runtime CLI ${mode}: private diagnostics and stale report handling`, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'tickets-runtime-check-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const preload = join(directory, 'fetch.mjs');
    await writeFile(preload, `globalThis.fetch = async url => {
      ${mode === 'network-error' ? `throw new Error(${JSON.stringify(sentinels[0])});` : `return {
        status: 200,
        json: async () => { ${mode === 'invalid-json' ? `throw new Error(${JSON.stringify(sentinels[1])});` : `return url.endsWith('/healthz') ? ${JSON.stringify(health)} : ${JSON.stringify(version)};`} }
      };`}
    };`);
    const reportPath = join(directory, 'd1-recovery-rehearsal-report.json');
    await writeFile(reportPath, '{"result":"stale"}');
    const result = spawnSync(process.execPath, ['--import', preload, join(root, 'scripts/check-d1-recovery-runtime.mjs')], {
      cwd: directory, encoding: 'utf8', env: { PATH: process.env.PATH }, timeout: 10_000,
    });
    assert.equal(result.status, mode === 'success' ? 0 : 1);
    for (const sentinel of sentinels) assert.ok(!`${result.stdout}${result.stderr}`.includes(sentinel));
    if (mode === 'success') {
      assert.equal(JSON.parse(await readFile(reportPath, 'utf8')).restoreTested, false);
      assert.match(result.stdout, /not recovery proof/);
    } else {
      await assert.rejects(readFile(reportPath), { code: 'ENOENT' });
    }
  });
}

const recoveryMaintenancePaths = [
  '.github/workflows/d1-recovery-rehearsal.yml',
  'scripts/check-d1-recovery-runtime.mjs',
  'tests/d1-recovery-privacy.test.mjs',
  'docs/runbooks/d1-recovery.md',
];
const reviewedStandbyBlob = 'ffc2efacd307da66d64e55d3af524011819da3f8';
const priorRecoveryBlob = '268260bd7642ee1430568aaeeff0a788389535e8';
const gitBlob = raw => createHash('sha1').update(`blob ${Buffer.byteLength(raw)}\0`).update(raw).digest('hex');

function restoreReviewedSeevPolicy(raw, reviewedBlob, priorBlob) {
  if (gitBlob(raw) !== reviewedBlob) return raw;
  const [before, ...policyAndRest] = raw.split('          # Begin the one-release Seev policy merge check.\n');
  assert.equal(policyAndRest.length, 1);
  const after = policyAndRest[0].split('          # End the one-release Seev policy merge check.\n');
  assert.equal(after.length, 2);
  const restored = before + after[1];
  assert.equal(gitBlob(restored), priorBlob, 'Earlier workflow must be recovered byte-for-byte');
  return restored;
}

function restoreReviewedStandbyOverlay(raw) {
  if (gitBlob(raw) === priorRecoveryBlob) return raw;
  if (gitBlob(raw) === '7aa4edf6bfe69277b442413e9259d45ce9984d4f') {
    const vipPaths = [
      '.github/workflows/tickets-vip-presentation-linux.yml',
      'docs/runbooks/tickets-vip-presentation-host-admission.md',
      'ops/vps/test_vip_presentation_release.py',
      'ops/vps/vip_presentation_pins.py',
      'ops/vps/vip_presentation_release.py',
    ];
    const overlay = vipPaths.map(path => `      - '${path}'\n`).join('');
    assert.equal(raw.split(overlay).length, 2);
    raw = raw.replace(overlay, '');
    assert.equal(gitBlob(raw), '1bbc1396dc85ac3ead51c82049db84cd389c8488');
  }
  if (gitBlob(raw) === '1bbc1396dc85ac3ead51c82049db84cd389c8488') {
    const tablePaymentsPaths = [
      '.github/workflows/tickets-table-payments-linux.yml',
      'docs/runbooks/tickets-table-payments-host-admission.md',
      'ops/vps/test_table_payment_admission.py',
      'ops/vps/test_table_payment_migrations.py',
      'ops/vps/test_tickets_table_payments_release.py',
      'ops/vps/tickets_table_payments_pins.py',
      'ops/vps/tickets_table_payments_release.py',
    ].map(path => `      - '${path}'\n`).join('');
    assert.equal(raw.split(tablePaymentsPaths).length, 2);
    raw = raw.replace(tablePaymentsPaths, '');
    assert.equal(gitBlob(raw), 'f5e05f00a9029693061a706bccb6d9080869ac99');
  }
  if (gitBlob(raw) === 'f5e05f00a9029693061a706bccb6d9080869ac99') {
    const webhookPaths = [
      'ops/vps/seev_webhook_release.py',
      'ops/vps/test_seev_webhook_admission.py',
      'ops/vps/test_seev_webhook_release.py',
      'docs/runbooks/seevplus.md',
    ].map(path => `      - '${path}'\n`).join('');
    assert.equal(raw.split(webhookPaths).length, 2);
    raw = raw.replace(webhookPaths, '');
    assert.equal(gitBlob(raw), 'ed39d4f2b0819059ada8168bf8e817c8f46a76d3');
  }
  if (gitBlob(raw) === 'ed39d4f2b0819059ada8168bf8e817c8f46a76d3') {
    const seevStagingOverlay = /^      # Exact Seev staging helper files are release tooling, not a standby deployment\.\n(?:      - '\.github\/seev-hermes\/[^'\n]+'\n)+/m;
    raw = raw.replace(seevStagingOverlay, '');
    assert.equal(gitBlob(raw), '4e9ba87690864aa823e7ee31b5730db60943aad3',
      'Seev staging exclusions must leave the previous standby workflow byte-for-byte intact');
  }
  if (gitBlob(raw) === '4e9ba87690864aa823e7ee31b5730db60943aad3') {
    const releaseToolingOverlay = "      # Release planning and VPS-only browser tooling must not deploy standby.\n      - '.github/workflows/browser-audit.yml'\n      - '.github/workflows/tickets-release-impact.yml'\n      - 'AGENTS.md'\n      - 'docs/reliability/tickets-release-impact.md'\n      - 'scripts/release-impact/release_impact.py'\n      - 'scripts/release-impact/report_release_impact.py'\n      - 'scripts/release-impact/test_release_impact.py'\n      - 'tests/test_tickets_release_impact_routing.py'\n";
    assert.equal(raw.split(releaseToolingOverlay).length, 2);
    raw = raw.replace(releaseToolingOverlay, '');
    assert.equal(gitBlob(raw), 'cd4f7ecf5848b1da6991911b23faf5cc1e00d447',
      'Release planning exclusions must leave the previous standby controls byte-for-byte intact');
  }
  raw = restoreReviewedSeevPolicy(raw, 'cd4f7ecf5848b1da6991911b23faf5cc1e00d447', '4de9bb14777c0d418def63d9aafacda63fb987be');
  if (gitBlob(raw) === '4de9bb14777c0d418def63d9aafacda63fb987be') {
    const shukoPaths = "      - 'tests/e2e/shuko-announcement.spec.ts'\n      - 'ops/vps/test_shuko_release.py'\n";
    assert.equal(raw.split(shukoPaths).length, 2);
    raw = raw.replace(shukoPaths, '');
    assert.equal(gitBlob(raw), 'a78748aeaa160c7bb3824b5b32ee828403dae287');
  }
  if (gitBlob(raw) === 'a78748aeaa160c7bb3824b5b32ee828403dae287') {
      const focusedPaths = "      - 'ops/vps/parallel_candidate.py'\n      - 'ops/vps/test_parallel_candidate.py'\n";
      assert.equal(raw.split(focusedPaths).length, 2);
      raw = raw.replace(focusedPaths, '');
      assert.equal(gitBlob(raw), '0407663ab732b9f38cb9bf5bd4551459931f185e');
    }
    if (gitBlob(raw) === '0407663ab732b9f38cb9bf5bd4551459931f185e') {
    const dropPins = "          BECORE_DROP_ART_BASE: d671a06454fd9e841455c04b12c19c40a4606ccf\n          BECORE_DROP_ART_BASE_TREE: c91de9deda42744ed3d199dd785428658d26aa92\n          BECORE_DROP_ART_SNAPSHOT: cc5328f3d7390ed860faf953cd0c9dab4f7848d0\n          BECORE_DROP_ART_SNAPSHOT_TREE: bd5297b46c16acec917d029ac215b5b94d54d145\n";
    assert.equal(raw.split(dropPins).length, 2);
    raw = raw.replace(dropPins, '');
    assert.equal(gitBlob(raw), '1d2bd5b0e215a45c9d61be49aab996ac3f32f11e');
  }
  if (gitBlob(raw) === '1d2bd5b0e215a45c9d61be49aab996ac3f32f11e') {
    const unifiedPins = "          BECORE_UNIFIED_BASE: 46ef0197aa524459d26f3ff046c9da75b929881f\n          BECORE_UNIFIED_BASE_TREE: 32b464ae8d13393b41de13d089ec86e08f61629e\n          BECORE_UNIFIED_SNAPSHOT: bbfb1e3de3e344f7dbc0e8210e88725436e898eb\n          BECORE_UNIFIED_SNAPSHOT_TREE: ce5e9e1eac6d3f4cf9d547d11ba9f2fc92c615cc\n";
    assert.equal(raw.split(unifiedPins).length, 2);
    raw = raw.replace(unifiedPins, '');
    assert.equal(gitBlob(raw), 'b7750995662249f55e2e28a6662f36927083a9e3');
  }
  if (gitBlob(raw) === 'b7750995662249f55e2e28a6662f36927083a9e3') {
    const pins = '          BECORE_CANVAS_BASE: 024eaef59cb08ef277ec6c1598406d6c4ba06862\n          BECORE_CANVAS_BASE_TREE: 5e4790e1c3cf3262fded40d8178e98dd46a4502e\n          BECORE_CANVAS_SNAPSHOT: afc1dd1b01eaa9841778f099b5f5573a5ac9007b\n          BECORE_CANVAS_SNAPSHOT_TREE: 01edccf5930337b3e885cf947d2af9091aa0a419\n';
    assert.equal(raw.split(pins).length, 2);
    raw = raw.replace(pins, '');
  }
  assert.equal(gitBlob(raw), reviewedStandbyBlob, 'Cloudflare standby overlay must match its entire reviewed blob');
  const paths = [
    'ops/vps/box_office_standby_boundary.py',
    'ops/vps/test_box_office_standby_boundary.py',
    'ops/vps/recovery_maintenance_test_support.py',
    'ops/vps/test_audit_readiness.py',
  ].map(path => `      - '${path}'\n`).join('');
  const gate = raw.match(/^  box_office_standby_boundary:\n[\s\S]*?(?=^  deploy:\n)/m)?.[0];
  const condition = "    needs: [box_office_standby_boundary]\n"
    + "    if: needs.box_office_standby_boundary.outputs.allow_cloudflare == 'true'\n";
  for (const block of [paths, gate, condition]) {
    assert.ok(block);
    assert.equal(raw.split(block).length, 2, 'Only the exact one-release overlay may be removed');
  }
  const recovered = raw.replace(paths, '').replace(gate, '').replace(condition, '');
  assert.equal(gitBlob(recovered), priorRecoveryBlob, 'Earlier recovery workflow must be recovered byte-for-byte');
  return recovered;
}

const releaseWorkflows = await Promise.all(['deploy', 'vps-runtime'].map(async name => {
  const raw = await readFile(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8');
  const restored = name === 'deploy' ? restoreReviewedStandbyOverlay(raw)
    : restoreReviewedSeevPolicy(raw, '5451d4327770551a8c02d71dd4ecd4fcef5c7da0', '1828a8f0a00aa407a3f5bd9fa1f8c650e70b3a08');
  return [name, load(raw), load(restored), raw];
}));

test('recovery history will not normalize a changed standby workflow', () => {
  const raw = releaseWorkflows.find(([name]) => name === 'deploy')[3];
  for (const changed of [raw + '\n# unreviewed', raw.replace('contents: read', 'contents: write')]) {
    assert.notEqual(changed, raw);
    assert.throws(() => restoreReviewedStandbyOverlay(changed));
  }
});

// These existing filters use only literals, * and **; fail rather than silently
// approximating any future unsupported pattern syntax.
function matchesPath(path, pattern) {
  assert.ok(!/[?\[\]{}+]/.test(pattern), 'Extend the test matcher for new pattern syntax');
  const regex = pattern.split('**').map(part => part.split('*')
    .map(literal => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*');
  return new RegExp(`^${regex}$`).test(path);
}
function triggersPush(workflow, paths) {
  const push = workflow.on.push;
  if (push['paths-ignore']) return paths.some(path => !push['paths-ignore'].some(pattern => matchesPath(path, pattern)));
  return paths.some(path => {
    let selected = false;
    for (const pattern of push.paths) {
      const excluded = pattern.startsWith('!');
      if (matchesPath(path, excluded ? pattern.slice(1) : pattern)) selected = !excluded;
    }
    return selected;
  });
}

for (const [name, current, history] of releaseWorkflows) {
  test(`${name}: only the four recovery paths are excluded; safety checks stay byte-equivalent`, () => {
    const previous = spawnSync('git', ['show', `63f2ead2fb3eaae03696f408b12e9e18cfcee265:.github/workflows/${name}.yml`], {
      cwd: root, encoding: 'utf8',
    });
    assert.equal(previous.status, 0);
    const expected = load(previous.stdout);
    if (name === 'deploy') expected.on.push['paths-ignore'].unshift(...recoveryMaintenancePaths);
    else expected.on.push.paths.push(...recoveryMaintenancePaths.map(path => `!${path}`));
    const reconstructed = structuredClone(history);
    for (const job of Object.values(reconstructed.jobs)) {
      if (job.steps?.some(step => step.id === 'recovery_maintenance')) {
        job.steps = job.steps.filter(step => step.id !== 'recovery_maintenance');
        for (const step of job.steps) {
          if (step.if === "steps.recovery_maintenance.outputs.matches != 'true'") delete step.if;
        }
        delete job.outputs;
      }
    }
    if (name === 'vps-runtime') delete reconstructed.jobs.handoff.if;
    assert.deepEqual(reconstructed, expected, 'No manual dispatch, jobs, permissions, admission or other trigger changes');
  });
  test(`${name}: recovery-only pushes do not release; mixed application and control changes still run`, () => {
    for (const path of recoveryMaintenancePaths) assert.equal(triggersPush(current, [path]), false, path);
    assert.equal(triggersPush(current, recoveryMaintenancePaths), false);
    for (const path of ['app/page.tsx', 'worker/index.ts', 'lib/new.ts', 'drizzle/9999_new.sql',
      'package.json', 'scripts/other.mjs', 'tests/other.test.mjs', '.github/workflows/vps-runtime.yml']) {
      assert.equal(triggersPush(current, [...recoveryMaintenancePaths, path]), true, path);
    }
    assert.equal(triggersPush(current, ['scripts/check-d1-recovery-runtime.mjs.extra']), true);
  });
}
