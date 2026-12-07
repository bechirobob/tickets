import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { load } from 'js-yaml';
import { runInNewContext } from 'node:vm';
import { validateVersions } from '../scripts/verify-browser-environment.mjs';

const config = JSON.parse(readFileSync(new URL('../scripts/browser-environment.json', import.meta.url)));
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url)));
const os = 'ID=ubuntu\nVERSION_ID="24.04"\n';
const check = (changes = {}) => validateVersions(changes.config ?? config, changes.lock ?? lock,
  changes.installed ?? config.playwrightVersion, changes.node ?? config.nodeVersion, changes.os ?? os);

test('prepared image matches the root and mobile locked Playwright versions', () => {
  check();
  check({ lock: JSON.parse(readFileSync(new URL('../mobile/package-lock.json', import.meta.url))) });
});
for (const [name, changes] of Object.entries({
  'mutable image tag': { config: { ...config, image: config.image.split('@')[0] } },
  'wrong image version': { config: { ...config, image: config.image.replace(`v${config.playwrightVersion}`, 'v0.0.0') } },
  'installed package mismatch': { installed: '0.0.0' },
  'unreviewed Node runtime': { node: '0.0.0' },
  'wrong Linux distribution': { os: 'ID=debian\nVERSION_ID="24.04"\n' },
  'wrong Ubuntu release': { os: 'ID=ubuntu\nVERSION_ID="22.04"\n' },
  'changed dependency lock': { lock: { packages: { 'node_modules/@playwright/test': { version: '1.63.0' }, 'node_modules/playwright': { version: '1.63.0' } } } },
})) test(`readiness rejects ${name}`, () => assert.throws(() => check(changes)));

const jobs = {
  'candidate-checks.yml': ['verify'],
  'candidate-parallel-checks.yml': ['desktop_chromium', 'mobile_chromium', 'mobile_webkit'],
  'tickets-code-release.yml': ['retired_preview'],
  'booking-consent-previews.yml': ['preview', 'customer_compiled'],
  'customer-email-previews.yml': ['preview'],
  'yorkeway-previews.yml': ['preview'],
  'browser-followup.yml': ['verify'],
  'input-modality-checks.yml': ['browser'],
  'native-apps.yml': ['web-client'],

};
for (const [filename, names] of Object.entries(jobs)) {
  const workflow = readFileSync(new URL(`../.github/workflows/${filename}`, import.meta.url), 'utf8');
  for (const name of names) test(`${filename}/${name} uses prepared browsers without installation`, () => {
    const job = workflow.slice(workflow.indexOf(`\n  ${name}:\n`) + 1).split(/\n  [\w-]+:\n/)[0];
    assert.ok(job.startsWith(`  ${name}:\n`));
    assert.ok(job.includes(`      image: ${config.image}\n`));
    assert.match(job, /runs-on: ubuntu-24\.04/);
    assert.match(job, /shell: bash/);
    assert.match(job, /node-version: 22\.23\.4/);
    assert.match(job, /node (?:(?:\.\.|\.prepared-browser-tools)\/)?scripts\/verify-browser-environment\.mjs/);
    assert.doesNotMatch(job, /playwright install|apt-get|--privileged|SYS_ADMIN/);
  });
}


test('focused browser diagnostics retain first failures without uploading green-run traces', () => {
  const workflow = readFileSync(new URL('../.github/workflows/browser-followup.yml', import.meta.url), 'utf8');
  const commands = [...workflow.matchAll(/^        run: (npx playwright test .+)$/gm)].map(match => match[1]);
  assert.equal(commands.length, 3);
  for (const command of commands.slice(0, 2)) {
    assert.match(command, /--workers=1 --retries=0 --repeat-each=5 --trace=retain-on-failure/);
    assert.doesNotMatch(command, /--trace=(on|on-first-retry)(?: |$)/);
  }
  assert.match(commands[0], /navigation-audit\.spec\.ts member-navigation\.spec\.ts public-journey\.spec\.ts --project mobile-chromium/);
  assert.match(commands[1], /discovery-pass-access\.spec\.ts --project desktop-chromium/);
  assert.match(commands[1], /--output=test-results-pass-access$/);
  assert.match(commands[2], /room-identity\.spec\.ts --grep 'support email stays intact through hydration' --project desktop-chromium --project mobile-chromium --project mobile-webkit --workers=1 --retries=0 --output=test-results-privacy$/);
  const upload = workflow.split('      - uses: actions/upload-artifact@').at(-1);
  assert.ok(upload?.startsWith('ea165f8d65b6e75b540449e92b4886f43607fa02'));
  // failure() overrides the implicit success condition, including when the
  // first test step failed and the second was skipped. No live retry needed.
  assert.match(upload, /        if: failure\(\)\n/);
  assert.match(upload, /name: focused-production-browser-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/);
  assert.match(upload, /path: \|\n            playwright-report\n            test-results\n            test-results-pass-access\n          retention-days: 14/);
  assert.doesNotMatch(workflow, /continue-on-error|if: always\(\)|actions: write|contents: write/);
  const base = readFileSync(new URL('../playwright.config.ts', import.meta.url), 'utf8');
  assert.match(base, /screenshot: "only-on-failure"/);
});

test('privacy follow-up rejects a changed production identity and records both source revisions', async () => {
  const workflow = load(readFileSync(new URL('../.github/workflows/browser-followup.yml', import.meta.url), 'utf8'));
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  const steps = workflow.jobs.verify.steps;
  const before = steps.find(step => step.id === 'privacy_baseline');
  assert.equal(before.if, "env.PRIVACY_FOLLOWUP == 'true'");
  assert.match(before.run, /git diff --exit-code "\$expected" HEAD -- \. ':!tests\/e2e\/room-identity.spec.ts' ':!tests\/browser-environment.test.mjs' ':!\.github\/workflows\/browser-followup.yml' ':!ops\/vps\/test_code_release.py'\n/);
  assert.match(before.run, /git merge-base --is-ancestor "\$expected" refs\/remotes\/origin\/main/);
  const script = before.run.split("<<'JS'\n")[1].split('\nJS\n')[0].replace(/^import .*;\n/gm, '');
  const revision = '6e0e718d9d183072968433eef42cdad090545213';
  async function run(changes = {}, phase = 'before') {
    const saved = [];
    await runInNewContext(`(async () => {${script}})()`, {
      assert, AbortSignal, Date, console: { log() {} },
      process: { argv: ['', '', phase], env: { TEST_SOURCE: 'a'.repeat(40), RUNNER_TEMP: '/tmp' } },
      writeFile: async (path, value) => saved.push(JSON.parse(value)),
      fetch: async url => {
        assert.match(url, /^https:\/\/tickets\.becoreops\.com\/(healthz|api\/version)$/);
        return { status: changes.status ?? 200, json: async () => ({ service: 'becore-tickets', revision, runtime: 'vps', active: true, ...changes }) };
      },
    });
    return saved;
  }
  for (const phase of ['before', 'after']) {
    const [evidence] = await run({}, phase);
    assert.equal(evidence.productionRevision, revision);
    assert.equal(evidence.testRevision, 'a'.repeat(40));
    assert.equal(evidence.phase, phase);
  }
  for (const change of [{ status: 403 }, { service: 'other' }, { revision: 'b'.repeat(40) }, { runtime: 'worker' }, { active: false }]) await assert.rejects(run(change));
  await assert.rejects(run({}, 'invalid'));
  const after = steps.find(step => step.name === 'Confirm the application stayed on the activated revision');
  assert.equal(after.if, "${{ always() && steps.privacy_baseline.outcome == 'success' }}");
});


test('ordinary deployment excludes only the finite reviewed tooling paths without changing its guards', () => {
  let currentWorkflow = readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8');
  const gitBlob = bytes => createHash('sha1').update(`blob ${Buffer.byteLength(bytes)}\0`).update(bytes).digest('hex');
  if (gitBlob(currentWorkflow) === '7aa4edf6bfe69277b442413e9259d45ce9984d4f') {
    const vipPaths = [
      '.github/workflows/tickets-vip-presentation-linux.yml',
      'docs/runbooks/tickets-vip-presentation-host-admission.md',
      'ops/vps/test_vip_presentation_release.py',
      'ops/vps/vip_presentation_pins.py',
      'ops/vps/vip_presentation_release.py',
    ];
    const ignored = load(currentWorkflow).on.push['paths-ignore'];
    const matches = (path, rule) => rule.endsWith('/**') ? path.startsWith(rule.slice(0, -2)) : path === rule;
    const triggers = paths => paths.some(path => !ignored.some(rule => matches(path, rule)));
    const controls = [...vipPaths, '.github/workflows/deploy.yml', 'ops/vps/code-release.py',
      'ops/vps/recovery_maintenance_test_support.py', 'ops/vps/test_code_release.py',
      'ops/vps/test_tickets_table_payments_release.py', 'ops/vps/test_yorkeway_release.py',
      'tests/browser-environment.test.mjs', 'tests/d1-recovery-privacy.test.mjs'];
    assert.equal(triggers(controls), false);
    for (const path of ['app/page.tsx', 'drizzle/0075_installment_review_refunds.sql', ...vipPaths.map(path => `${path}.extra`)]) {
      assert.equal(triggers([...controls, path]), true, path);
    }
    const overlay = vipPaths.map(path => `      - '${path}'\n`).join('');
    assert.equal(currentWorkflow.split(overlay).length, 2);
    currentWorkflow = currentWorkflow.replace(overlay, '');
    assert.equal(gitBlob(currentWorkflow), '1bbc1396dc85ac3ead51c82049db84cd389c8488');
  }
  if (gitBlob(currentWorkflow) === '1bbc1396dc85ac3ead51c82049db84cd389c8488') {
    const tablePaymentsPaths = [
      '.github/workflows/tickets-table-payments-linux.yml',
      'docs/runbooks/tickets-table-payments-host-admission.md',
      'ops/vps/test_table_payment_admission.py',
      'ops/vps/test_table_payment_migrations.py',
      'ops/vps/test_tickets_table_payments_release.py',
      'ops/vps/tickets_table_payments_pins.py',
      'ops/vps/tickets_table_payments_release.py',
    ];
    const parsed = load(currentWorkflow);
    const ignored = parsed.on.push['paths-ignore'];
    const matches = (path, pattern) => pattern.endsWith('/**') ? path.startsWith(pattern.slice(0, -2)) : path === pattern;
    const triggers = paths => paths.some(path => !ignored.some(pattern => matches(path, pattern)));
    assert.equal(triggers(tablePaymentsPaths), false);
    for (const path of ['app/page.tsx', 'drizzle/0075_installment_review_refunds.sql', ...tablePaymentsPaths.map(path => `${path}.extra`)]) {
      assert.equal(triggers([...tablePaymentsPaths, path]), true, path);
    }
    const overlay = tablePaymentsPaths.map(path => `      - '${path}'\n`).join('');
    assert.equal(currentWorkflow.split(overlay).length, 2);
    currentWorkflow = currentWorkflow.replace(overlay, '');
    assert.equal(gitBlob(currentWorkflow), 'f5e05f00a9029693061a706bccb6d9080869ac99');
  }
  if (gitBlob(currentWorkflow) === 'f5e05f00a9029693061a706bccb6d9080869ac99') {
    const webhookOperatorPaths = [
      'ops/vps/seev_webhook_release.py',
      'ops/vps/test_seev_webhook_admission.py',
      'ops/vps/test_seev_webhook_release.py',
      'docs/runbooks/seevplus.md',
    ].map(path => `      - '${path}'\n`).join('');
    assert.equal(currentWorkflow.split(webhookOperatorPaths).length, 2);
    currentWorkflow = currentWorkflow.replace(webhookOperatorPaths, '');
    assert.equal(gitBlob(currentWorkflow), 'ed39d4f2b0819059ada8168bf8e817c8f46a76d3');
  }
  if (gitBlob(currentWorkflow) === 'ed39d4f2b0819059ada8168bf8e817c8f46a76d3') {
    const seevStagingOverlay = /^      # Exact Seev staging helper files are release tooling, not a standby deployment\.\n(?:      - '\.github\/seev-hermes\/[^'\n]+'\n)+/m;
    currentWorkflow = currentWorkflow.replace(seevStagingOverlay, '');
    assert.equal(gitBlob(currentWorkflow), '4e9ba87690864aa823e7ee31b5730db60943aad3',
      'Seev staging exclusions must leave the previous standby workflow byte-for-byte intact');
  }
  const releaseToolingOverlay = "      # Release planning and VPS-only browser tooling must not deploy standby.\n      - '.github/workflows/browser-audit.yml'\n      - '.github/workflows/tickets-release-impact.yml'\n      - 'AGENTS.md'\n      - 'docs/reliability/tickets-release-impact.md'\n      - 'scripts/release-impact/release_impact.py'\n      - 'scripts/release-impact/report_release_impact.py'\n      - 'scripts/release-impact/test_release_impact.py'\n      - 'tests/test_tickets_release_impact_routing.py'\n";
  if (currentWorkflow.includes(releaseToolingOverlay)) {
    assert.equal(currentWorkflow.split(releaseToolingOverlay).length, 2);
    currentWorkflow = currentWorkflow.replace(releaseToolingOverlay, '');
    assert.equal(gitBlob(currentWorkflow), 'cd4f7ecf5848b1da6991911b23faf5cc1e00d447');
  }
  const previousOverlay = '268260bd7642ee1430568aaeeff0a788389535e8';
  const standbyPaths = ['ops/vps/box_office_standby_boundary.py', 'ops/vps/test_box_office_standby_boundary.py', 'ops/vps/recovery_maintenance_test_support.py', 'ops/vps/test_audit_readiness.py'];
  const standby = gitBlob(currentWorkflow) !== previousOverlay;
  if (standby) {
    if (gitBlob(currentWorkflow) === 'cd4f7ecf5848b1da6991911b23faf5cc1e00d447') {
      const seevPolicyStart = '          # Begin the one-release Seev policy merge check.\n';
      const seevPolicyEnd = '          # End the one-release Seev policy merge check.\n';
      const parts = currentWorkflow.split(seevPolicyStart);
      assert.equal(parts.length, 2);
      const policyAndRest = parts[1].split(seevPolicyEnd);
      assert.equal(policyAndRest.length, 2);
      currentWorkflow = parts[0] + policyAndRest[1];
      assert.equal(gitBlob(currentWorkflow), '4de9bb14777c0d418def63d9aafacda63fb987be');
    }
    if (gitBlob(currentWorkflow) === '4de9bb14777c0d418def63d9aafacda63fb987be') {
      const shukoPaths = "      - 'tests/e2e/shuko-announcement.spec.ts'\n      - 'ops/vps/test_shuko_release.py'\n";
      assert.equal(currentWorkflow.split(shukoPaths).length, 2);
      currentWorkflow = currentWorkflow.replace(shukoPaths, '');
      assert.equal(gitBlob(currentWorkflow), 'a78748aeaa160c7bb3824b5b32ee828403dae287');
    }
    if (gitBlob(currentWorkflow) === 'a78748aeaa160c7bb3824b5b32ee828403dae287') {
      const focusedPaths = "      - 'ops/vps/parallel_candidate.py'\n      - 'ops/vps/test_parallel_candidate.py'\n";
      assert.equal(currentWorkflow.split(focusedPaths).length, 2);
      currentWorkflow = currentWorkflow.replace(focusedPaths, '');
      assert.equal(gitBlob(currentWorkflow), '0407663ab732b9f38cb9bf5bd4551459931f185e');
    }
    if (gitBlob(currentWorkflow) === '0407663ab732b9f38cb9bf5bd4551459931f185e') {
      const dropPins = "          BECORE_DROP_ART_BASE: d671a06454fd9e841455c04b12c19c40a4606ccf\n          BECORE_DROP_ART_BASE_TREE: c91de9deda42744ed3d199dd785428658d26aa92\n          BECORE_DROP_ART_SNAPSHOT: cc5328f3d7390ed860faf953cd0c9dab4f7848d0\n          BECORE_DROP_ART_SNAPSHOT_TREE: bd5297b46c16acec917d029ac215b5b94d54d145\n";
      assert.equal(currentWorkflow.split(dropPins).length, 2);
      currentWorkflow = currentWorkflow.replace(dropPins, '');
      assert.equal(gitBlob(currentWorkflow), '1d2bd5b0e215a45c9d61be49aab996ac3f32f11e');
    }
    if (gitBlob(currentWorkflow) === '1d2bd5b0e215a45c9d61be49aab996ac3f32f11e') {
      const unifiedPins = "          BECORE_UNIFIED_BASE: 46ef0197aa524459d26f3ff046c9da75b929881f\n          BECORE_UNIFIED_BASE_TREE: 32b464ae8d13393b41de13d089ec86e08f61629e\n          BECORE_UNIFIED_SNAPSHOT: bbfb1e3de3e344f7dbc0e8210e88725436e898eb\n          BECORE_UNIFIED_SNAPSHOT_TREE: ce5e9e1eac6d3f4cf9d547d11ba9f2fc92c615cc\n";
      assert.equal(currentWorkflow.split(unifiedPins).length, 2);
      currentWorkflow = currentWorkflow.replace(unifiedPins, '');
      assert.equal(gitBlob(currentWorkflow), 'b7750995662249f55e2e28a6662f36927083a9e3');
    }
    if (gitBlob(currentWorkflow) === 'b7750995662249f55e2e28a6662f36927083a9e3') {
      const pins = '          BECORE_CANVAS_BASE: 024eaef59cb08ef277ec6c1598406d6c4ba06862\n          BECORE_CANVAS_BASE_TREE: 5e4790e1c3cf3262fded40d8178e98dd46a4502e\n          BECORE_CANVAS_SNAPSHOT: afc1dd1b01eaa9841778f099b5f5573a5ac9007b\n          BECORE_CANVAS_SNAPSHOT_TREE: 01edccf5930337b3e885cf947d2af9091aa0a419\n';
      assert.equal(currentWorkflow.split(pins).length, 2);
      currentWorkflow = currentWorkflow.replace(pins, '');
    }
    assert.equal(gitBlob(currentWorkflow), 'ffc2efacd307da66d64e55d3af524011819da3f8');
    const parsed = load(currentWorkflow);
    assert.deepEqual(parsed.permissions, { contents: 'read' });
    const gate = parsed.jobs.box_office_standby_boundary;
    assert.deepEqual(parsed.jobs.deploy.needs, ['box_office_standby_boundary']);
    assert.equal(parsed.jobs.deploy.if, "needs.box_office_standby_boundary.outputs.allow_cloudflare == 'true'");
    assert.equal(gate.steps[0].with['persist-credentials'], false);
    assert.equal(gate.steps[0].with['fetch-depth'], 0);
    assert.equal(gate.steps[1].env.BECORE_BOX_SNAPSHOT, 'a4c03b44f876d895c78fdd213dffb396e442c527');
    assert.match(gate.steps[1].run, /git show "\$BECORE_PUSH_BEFORE:ops\/vps\/box_office_standby_boundary\.py"/);
    assert.doesNotMatch(JSON.stringify(gate), /secrets\.|CLOUDFLARE_API_TOKEN|wrangler/);
    assert.deepEqual(standbyPaths.filter(path => parsed.on.push['paths-ignore'].includes(path)), standbyPaths);
    const exactStandby = standbyPaths.map(path => `      - '${path}'\n`).join('');
    assert.equal(currentWorkflow.split(exactStandby).length, 2);
    currentWorkflow = currentWorkflow.replace(exactStandby, '')
      .replace(/  box_office_standby_boundary:\n[\s\S]*?(?=  deploy:\n)/, '')
      .replace("    needs: [box_office_standby_boundary]\n    if: needs.box_office_standby_boundary.outputs.allow_cloudflare == 'true'\n", '');
  }
  // Recover the exact historical maintenance overlay before the unchanged reconstruction below.
  assert.equal(gitBlob(currentWorkflow), previousOverlay);
  const maintenance = ['.github/workflows/d1-recovery-rehearsal.yml', 'scripts/check-d1-recovery-runtime.mjs', 'tests/d1-recovery-privacy.test.mjs', 'docs/runbooks/d1-recovery.md'];
  const maintenanceAddition = '      # Recovery maintenance is not an application release.\n' + maintenance.map(path => `      - '${path}'\n`).join('');
  const workflow = currentWorkflow.replace(maintenanceAddition, '').replace(/      - name: Classify exact recovery maintenance\n[\s\S]*?(?=      - name: Verify exact source ancestry)/, '').replaceAll("        if: steps.recovery_maintenance.outputs.matches != 'true'\n", '');
  const added = [
    '.github/workflows/tickets-release-operator-checks.yml',
    '.github/workflows/browser-followup.yml',
    'tests/browser-environment.test.mjs',
    'tests/test_operator_retry_workflow.py',
    'ops/vps/test_code_release.py',
    '.github/workflows/candidate-parallel-checks.yml',
    '.github/workflows/tickets-code-release.yml',
    'ops/vps/candidate_build.py',
    'ops/vps/code-release.py',
    'ops/vps/parallel_candidate_retry.py',
    'ops/vps/parallel_candidate_retry_control.py',
    'ops/vps/test_candidate_build.py',
    'ops/vps/test_parallel_candidate_retry.py',
    'ops/vps/test_parallel_candidate_retry_control.py',
    'ops/vps/test_parallel_retry_admission.py',
    'tests/test_candidate_parallel_workflow.py',
    'ops/vps/test_yorkeway_release.py',
  ];
  const addition = added.map(path => `      - '${path}'\n`).join('');
  assert.equal(workflow.split(addition).length, 2);
  assert.ok(workflow.includes(`${addition}  workflow_dispatch:\n`));
  const hygiene = ['.gitignore', 'tests/staff-app-launch.test.mjs'];
  const hygieneAddition = hygiene.map(path => `      - '${path}'\n`).join('');
  assert.equal(workflow.split(hygieneAddition).length, 2);
  assert.ok(workflow.includes(`    paths-ignore:\n${hygieneAddition}`));
  const evidence = ['ops/vps/operator_evidence.py', 'ops/vps/test_operator_evidence.py'];
  const evidenceAddition = evidence.map(path => `      - '${path}'\n`).join('');
  assert.equal(workflow.split(evidenceAddition).length, 2);
  // Exact reconstruction preserves every old ignore, manual input, permission,
  // concurrency setting and deployment/audit/source-verification command.
  const original = workflow.replace(addition, '').replace(hygieneAddition, '').replace(evidenceAddition, '');
  const digest = createHash('sha1').update(`blob ${Buffer.byteLength(original)}\0`).update(original).digest('hex');
  assert.equal(digest, 'b18eb81d65fd5a93fabebe7ae98c6cf99067076e');
  // These reviewed entries are literal files, not directories/globs. GitHub skips
  // paths-ignore only if every changed path matches; mixed changes still run.
  const passesNewFilter = paths => paths.some(path => ![...added, ...hygiene, ...evidence, ...maintenance, ...(standby ? standbyPaths : [])].includes(path));
  for (const path of [...maintenance, ...(standby ? standbyPaths : [])]) {
    assert.equal(passesNewFilter([path]), false);
    assert.equal(passesNewFilter([`${path}/extra`]), true);
    assert.equal(passesNewFilter([path, 'app/page.tsx']), true);
  }
  for (const path of evidence) assert.equal(passesNewFilter([path]), false);
  for (const path of hygiene) assert.equal(passesNewFilter([path]), false);
  for (const path of added) assert.equal(passesNewFilter([path]), false);
  assert.equal(passesNewFilter(added), false);
  for (const path of ['app/api/example/route.ts', 'package-lock.json', 'runtime/vps/server.mjs',
    'ops/vps/unreviewed-operator.py', 'scripts/build-vps.mjs', '.github/workflows/new-check.yml',
    'tests/new-runtime-fixture.mjs', 'ops/vps/test_code_release.py/extra']) {
    assert.equal(passesNewFilter([...added, path]), true);
    // Includes rename destinations and deletion paths outside the exact list.
    assert.equal(passesNewFilter([path]), true);
  }
  const runtime = readFileSync(new URL('../.github/workflows/vps-runtime.yml', import.meta.url), 'utf8');
  assert.match(runtime, /      - 'tests\/\*\*'/);
  assert.match(runtime, /      - 'ops\/vps\/\*\*'/);
});


test('existing maintenance covers both npm locks and pinned actions without automatic adoption', () => {
  const updates = readFileSync(new URL('../.github/dependabot.yml', import.meta.url), 'utf8');
  const entries = updates.split('  - package-ecosystem: ').slice(1);
  assert.equal(entries.length, 2);
  const [npm, actions] = entries;
  assert.ok(npm.startsWith('npm\n    directories: [/, /mobile]\n'));
  assert.ok(actions.startsWith('github-actions\n    directory: /\n'));
  for (const entry of entries) {
    assert.match(entry, /schedule:\n      interval: weekly\n      day: monday\n      time: "05:00"\n      timezone: Africa\/Accra\n/);
  }
  assert.match(npm, /open-pull-requests-limit: 5\n/);
  assert.match(actions, /open-pull-requests-limit: 2\n/);
  for (const type of ['production', 'development']) {
    assert.ok(npm.includes(`      ${type}-minor-and-patch:\n        dependency-type: ${type}\n        update-types: [minor, patch]\n`));
  }
  assert.doesNotMatch(updates, /registries:|token:|password:|ignore:|auto-merge|insecure-external-code-execution/);
  // Version proposals do not update image pins. Existing readiness checks must
  // still reject a lock/image mismatch until the matching image is reviewed.
  const mismatch = structuredClone(lock);
  mismatch.packages['node_modules/@playwright/test'].version = '99.0.0';
  assert.throws(() => check({ lock: mismatch }));
  assert.match(config.image, /@sha256:[a-f0-9]{64}$/);
});

test('customer compiled preview is exact-source diagnostic only with prepared browsers', () => {
  const workflow = load(readFileSync(new URL('../.github/workflows/booking-consent-previews.yml', import.meta.url), 'utf8'));
  const job = workflow.jobs.customer_compiled;
  assert.equal(workflow.permissions.contents, 'read');
  assert.equal(job.if, "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/feat/customer-experience-20261102'");
  assert.match(job.strategy.matrix.engine, /fromJSON\(inputs\.customer_empty_capture_only/);
  assert.match(job.strategy.matrix.engine, /\["webkit"\]/);
  assert.match(job.strategy.matrix.engine, /\["chromium","webkit"\]/);
  assert.equal(workflow.on.workflow_dispatch.inputs.customer_empty_capture_only.default, false);
  assert.match(workflow.jobs.preview.if, /inputs\.customer_empty_capture_only/);
  const gate = job.steps.find(step => step.name?.startsWith('Bind diagnostic'));
  assert.match(gate.run, /test "\$EXPECTED_CUSTOMER_SOURCE" = "\$GITHUB_SHA"/);
  assert.match(gate.run, /test -z "\$\{E2E_BASE_URL:-\}"/);
  assert.ok(job.steps.indexOf(gate) < job.steps.findIndex(step => step.run === 'npm ci --no-audit'));
  assert.equal(job.steps.find(step => step.id === 'customer_ui').run, 'node scripts/customer-experience/compiled-check.mjs');
  assert.doesNotMatch(JSON.stringify(job), /secrets\.|deploy:|wrangler deploy|continue-on-error/);
  const upload = job.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  assert.match(upload.with.path, /\/\*\.png/);
  assert.match(upload.with.path, /\/\*\.json/);
  assert.doesNotMatch(upload.with.path, /dist|state|trace|log/);
});
