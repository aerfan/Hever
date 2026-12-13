import assert from 'node:assert/strict';
import { route } from './route.mjs';
import { DEFAULTS } from './config.mjs';

const now = Date.parse('2026-01-01T12:00:00Z'), H = 3600000;
const reading = (week, fiveHour = .1, fiveResets = now + H, weekResets = now + 24 * H) => ({ week, fiveHour, fiveResets, weekResets });
const config = { ...DEFAULTS, providers: [
  { id: 'main', label: 'Claude primary', kind: 'claude', models: [{ id: 'opus', tier: 4 }, { id: 'sonnet', tier: 3 }, { id: 'haiku', tier: 1 }], tools: ['pen', 'browser'], meter: 'claude' },
  { id: 'codex', label: 'Codex', kind: 'cli', models: [{ id: 'gpt-6.1-sol', tier: 4 }, { id: 'gpt-6-sol', tier: 3 }], tools: ['browser'], meter: 'unknown', command: ['codex', 'exec', '-m', '{model}', '-'] },
  { id: 'router', label: 'OpenRouter', kind: 'cli', models: [{ id: 'flash', tier: 1 }, { id: 'qwen-max', tier: 2 }], tools: [], meter: 'unknown', command: ['opencode', 'run', '-m', '{model}'] },
] };
const run = (job, readings, extra = {}, history = []) => route(job, { config: { ...config, ...extra }, usage: { at: new Date(now).toISOString(), providers: readings }, now, history });
const critical = { kind: 'build', size: 'critical' };
let r = run(critical, { main: reading(.99), codex: reading(.18) });
assert.equal(r.provider, 'codex'); assert.equal(r.model, 'gpt-6.1-sol'); assert.equal(r.builder, 'cli'); assert.equal(r.hold, false);
assert.match(r.why, /tier 4/); assert.match(r.why, /18%/);
r = run(critical, { main: reading(.2), codex: reading(.99) }); assert.equal(r.provider, 'main');
r = run(critical, { main: reading(.99), codex: reading(.99), router: reading(.1) }); assert.equal(r.hold, true); assert.notEqual(r.model, 'flash'); assert.equal(r.waitUntil, new Date(now + 24 * H).toISOString());
const req = { build: { critical: { tier: 4, floor: 2 } } };
r = run(critical, { main: reading(.99), codex: reading(.99), router: reading(.1) }, { requirements: req }); assert.equal(r.model, 'qwen-max'); assert.equal(r.rung, 3);
r = run(critical, { main: reading(.99), codex: reading(.99), router: reading(.1) }, { requirements: { build: { critical: { tier: 4, floor: 3 } } } }); assert.equal(r.hold, true);
r = run({ kind: 'review', size: 'screens' }, { main: reading(.99), codex: reading(.1) }); assert.equal(r.hold, true);
r = run({ kind: 'build', size: 'light', needs: ['pen'] }, { main: reading(.4), codex: reading(.1) }); assert.equal(r.provider, 'main');
const fixed = { builder: { provider: 'codex', model: 'gpt-6.1-sol' } };
r = run(critical, { main: reading(.1), codex: reading(.4) }, { roles: fixed }); assert.equal(r.provider, 'codex');
r = run(critical, { main: reading(.1), codex: reading(.99) }, { roles: fixed }); assert.equal(r.hold, true); assert.equal(r.provider, 'codex'); assert.match(r.why, /fixed/i);
r = run(critical, { main: reading(.1), codex: reading(.99) }, { roles: { builder: { ...fixed.builder, fallbackToAuto: true } } }); assert.equal(r.provider, 'main'); assert.equal(r.hold, false);
r = run({ kind: 'review', size: 'screens' }, { main: reading(.1), codex: reading(.1) }, { roles: { reviewer: fixed.builder } }); assert.equal(r.hold, true); assert.match(r.why, /pen/);
// Merge readiness is determined locally, never offered to the Quick model.
for (const kind of ['merge', 'fold', 'approved', 'can-merge']) {
  r = run({ kind }, { main: reading(.4), codex: reading(.1), router: reading(.1) });
  assert.ok(r.hold && !r.provider && /local/i.test(r.why), kind);
}
r = run({ kind: 'held' }, { main: reading(.4), codex: reading(.1), router: reading(.1) });
assert.equal(r.role, 'builder'); assert.notEqual(r.model, 'flash');
const { quickPrompt, providerInvocation } = await import('./providers.mjs');
const cheap = { ...config.providers[2], id: 'openrouter' };
const chores = { providers: [cheap] };
const task = { kind: 'quick', task: 'summarize-counts', source: 'public', counts: { passed: 4, failed: 2, pending: 1 } };
for (const source of ['synthetic', 'public']) {
  const job = { ...task, source };
  r = run(job, {}, chores); assert.equal(r.provider, cheap.id); assert.equal(r.hold, false);
  assert.match(quickPrompt(job), /4 passed, 2 failed, 1 pending/);
  assert.throws(() => providerInvocation(chores, r, { promptFile: 'private.md' }), /legwork/i);
}
for (const job of [critical, { kind: 'review', size: 'words' }, { kind: 'quick' }, { ...task, source: 'private' },
  { ...task, prompt: 'extra text' }, { ...task, counts: { ...task.counts, failed: -1 } },
  { ...task, counts: { ...task.counts, passed: 1e9 } }, { ...task, counts: { ...task.counts, title: 'private' } }]) {
  assert.equal(quickPrompt(job), null);
  const fixed = { provider: cheap.id, model: 'flash' };
  assert.ok(run(job, {}, { ...chores, roles: { builder: fixed, quick: fixed, reviewer: fixed } }).hold);
}
assert.ok(run(task, {}, { providers: [{ ...cheap, tools: ['shell'] }] }).hold);
assert.ok(run({ kind: 'review', size: 'words' }, {}, { providers: [{ ...cheap, id: 'other', legworkOnly: true }], roles: { reviewer: { provider: 'other', model: 'flash' } } }).hold);
r = run({ kind: 'live' }, { main: reading(.99), codex: reading(.1) }); assert.equal(r.provider, 'codex'); assert.equal(r.role, 'live');
r = run(critical, { main: reading(.4) }); assert.equal(r.provider, 'main');
r = run(critical, { main: reading(.99) }); assert.equal(r.provider, 'codex'); assert.match(r.why, /unknown/i);
r = run(critical, { main: reading(.99), codex: { ...reading(.1), at: new Date(now - 3 * H).toISOString() } }); assert.equal(r.hold, true);
r = run(critical, { main: reading(.4), codex: reading(.4) }); assert.equal(r.provider, 'main');
r = run({ kind: 'build', size: 'light' }, { main: reading(.4), codex: reading(.1) }, {}, [{ at: new Date(now - 20 * H).toISOString(), a: { codex: { w: .09 }, main: { w: .39 } } }]); assert.equal(r.model, 'gpt-6-sol'); assert.equal(r.pace, 'behind');
r = run(critical, { main: reading(.99, .99, now + 2 * H, now + 3 * H), codex: reading(.99, .99, now + H, now + 4 * H) }); assert.equal(r.waitUntil, new Date(now + 3 * H).toISOString());
r = run(critical, { main: reading(.99, .99, now - 1, now - 1), codex: reading(.99) }); assert.equal(r.provider, 'main'); assert.equal(r.hold, false);
r = run(critical, { main: reading(.1), codex: reading(.1) }, { providers: [{ ...config.providers[0], models: [{ id: 'bad', tier: 0 }] }] }); assert.equal(r.hold, true); assert.match(r.why, /config/i);
r = run(critical, { main: reading(.55, .55), codex: reading(.7, .7) }, { reserve: { account: 'main', fiveHour: 60, week: 60 }, pace: { enabled: false } }); assert.equal(r.provider, 'codex', 'rank remaining capacity against actual caps');
r = run({ kind: 'review', size: 'screens' }, { main: reading(.1), codex: reading(.1) }); assert.equal(r.hold, true, 'Claude MCP capability needs local reviewer tool binding');
r = run({ kind: 'review', size: 'screens' }, { main: reading(.1) }, { providers: [{ ...config.providers[0], reviewAllowedTools: ['mcp__pencil__get_screenshot'] }] }); assert.equal(r.provider, 'main'); assert.equal(r.hold, false);
console.log('all provider routing scenarios passed');
