import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DEFAULTS, loadRouteConfig } from './config.mjs';
import { validateRoleSetting, setRoleSetting, roleSettingsFile, resetRoleSettings } from './provider-settings.mjs';
import { providersFor, providerInvocation, missingToolsPrompt } from './providers.mjs';
import { route, routingState } from './route.mjs';
import { readProviderUsage } from './provider-meter.mjs';
import { readUsage } from './meter.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'pitwall-provider-settings-'));
const previous = process.env.PITWALL_DATA; process.env.PITWALL_DATA = tmp;
const raw = { providers: [{ id: 'cli', label: 'CLI', kind: 'cli', tools: [], models: [{ id: 'vendor/model:free', tier: 4 }], command: ['node', 'cli.mjs', '-m', '{model}', '{cwd}', '{promptFile}'], timeoutSeconds: 12 }], roles: { reviewer: 'auto' } };
const file = join(tmp, 'route.json'); writeFileSync(file, JSON.stringify(raw));
try {
  let cfg = loadRouteConfig(file);
  const legacyAlias = { ...DEFAULTS, first: { review: { '*': 'custom-model' } } };
  assert.equal(providersFor(legacyAlias)[0].models.some((m) => m.id === 'custom-model'), true, 'legacy explicit first model aliases remain executable');
  setRoleSetting(cfg, 'route.roles.reviewer.pick', 'cli/vendor/model:free');
  cfg = loadRouteConfig(file); assert.deepEqual(cfg.roles.reviewer, { provider: 'cli', model: 'vendor/model:free', fallbackToAuto: false });
  setRoleSetting(cfg, 'route.roles.reviewer.fallbackToAuto', 'on');
  assert.equal(loadRouteConfig(file).roles.reviewer.fallbackToAuto, true);
  for (const [key, value] of [['route.roles.reviewer.command', 'node'], ['route.providers.cli.command', 'node'], ['route.roles.reviewer.path', '/tmp'], ['route.roles.reviewer.pick', 'missing/model'], ['route.roles.reviewer.pick', 'cli/unconfigured'], ['route.roles.reviewer.pick', '{"command":"node"}'], ['route.roles.__proto__.pick', 'auto'], ['route.roles.reviewer.fallbackToAuto', 'yes']]) assert.throws(() => validateRoleSetting(cfg, key, value));
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), raw);
  const r = route({ kind: 'review', size: 'critical' }, { config: cfg, history: [] });
  assert.equal(r.provider, 'cli'); assert.equal(r.hold, false);
  assert.deepEqual(providerInvocation(cfg, r, { promptFile: '/tmp/a b.md', runDir: '/tmp/run', cwd: '/work/a & b' }), { file: 'node', args: ['cli.mjs', '-m', 'vendor/model:free', '/work/a & b', '/tmp/a b.md'], stdin: true, timeoutMs: 12000 });
  assert.throws(() => providerInvocation(cfg, { ...r, provider: 'bad' }, {}));
  assert.throws(() => providerInvocation(cfg, { ...r, model: 'bad' }, {}));
  const info = routingState({ config: cfg, history: [] });
  assert.equal(info.roles.reviewer.pick, 'cli/vendor/model:free');
  assert.equal(JSON.stringify(info).includes('cli.mjs'), false);
  assert.equal(JSON.stringify(info).includes('timeoutSeconds'), false);
  assert.match(missingToolsPrompt(cfg, r, 'Use Pencil pen, browser and Bash to check.'), /pen, browser/);
  assert.equal(missingToolsPrompt(cfg, r, 'Write a review.'), '');
  writeFileSync(roleSettingsFile(), JSON.stringify({ reviewer: { pick: 'cli/vendor/model:free', command: ['evil'], meter: { path: '/private' }, fallbackToAuto: false }, providers: [{ command: ['evil'] }] }));
  assert.deepEqual(loadRouteConfig(file).providers[0].command, raw.providers[0].command);
  writeFileSync(file, JSON.stringify({ ...raw, providers: [{ ...raw.providers[0], models: [{ id: 'replacement', tier: 4 }] }] }));
  assert.equal(route({ kind: 'review' }, { config: loadRouteConfig(file), history: [] }).hold, true);
  resetRoleSettings(); assert.equal(loadRouteConfig(file).roles.reviewer, 'auto');

  // Local file meters keep their own age and never become fresh on another provider's refresh.
  const meterFile = join(tmp, 'meter.json');
  writeFileSync(meterFile, JSON.stringify({ at: '2020-01-01T00:00:00Z', week: .1 }));
  const measured = { ...raw, providers: [{ ...raw.providers[0], meter: { kind: 'file', path: meterFile } }] };
  const usage = readProviderUsage(measured, { at: new Date().toISOString() });
  assert.equal(usage.providers.cli.at, '2020-01-01T00:00:00Z');
  assert.equal(route({ kind: 'review' }, { config: measured, usage, history: [] }).hold, true);
  assert.throws(() => providersFor({ ...raw, providers: [{ ...raw.providers[0], command: ['tool.cmd'] }] }));
  const meterAt = new Date(Date.now() - 1000).toISOString();
  writeFileSync(join(tmp, 'usage.json'), JSON.stringify({ at: meterAt, accounts: {}, providers: { cli: { at: meterAt, week: .2 } } }));
  const refreshed = await readUsage({ config: cfg, force: true });
  assert.equal(refreshed.providers.cli?.week, .2, 'refresh must preserve externally supplied CLI usage');
  assert.equal(refreshed.providers.cli?.at, meterAt, 'refresh must not make external readings younger');

  // All starter entry points enforce the same allowlist and expose a single shared catalog.
  writeFileSync(file, JSON.stringify(raw));
  const reviewerFile = join(tmp, 'reviewer.json');
  writeFileSync(reviewerFile, JSON.stringify({ repos: ['example/project'], router: true, dataDir: join(tmp, 'reviewer') }));
  const env = { ...process.env, PITWALL_ROUTE_CONFIG: file, REVIEWER_CONFIG: reviewerFile };
  for (const brain of ['reviewer/brain.mjs', 'brains/both.mjs']) {
    const run = (...args) => spawnSync(process.execPath, [brain, ...args], { env, encoding: 'utf8', windowsHide: true, timeout: 20000 });
    const valid = run('set', 'route.roles.live.pick', 'cli/vendor/model:free'); assert.equal(valid.status, 0, valid.stdout + valid.stderr);
    for (const args of [['route.roles.reviewer.command', 'node'], ['route.roles.reviewer.pick', 'cli/missing'], ['route.providers.path', '/tmp'], ['route.engine.minCapability', '0'], ['route.providers.cli.checkedBy', 'main'], ['route.jobCost', '0']]) assert.notEqual(run('set', ...args).status, 0);
    const state = run('--json'); assert.equal(state.status, 0, state.stdout + state.stderr);
    const json = JSON.parse(state.stdout); assert.equal(json.providerRouting.providers.length, 1); assert.equal(json.providerRouting.roles.live.pick, 'cli/vendor/model:free');
  }
  console.log('all provider settings, meter and brain refusals passed');
} finally { if (previous === undefined) delete process.env.PITWALL_DATA; else process.env.PITWALL_DATA = previous; rmSync(tmp, { recursive: true, force: true }); }
