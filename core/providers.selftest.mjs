import assert from 'node:assert/strict';
import { route } from './route.mjs';
import { DEFAULTS } from './config.mjs';

const now = Date.parse('2026-01-01T12:00:00Z'), H = 3600000;
const reading = (week, fiveHour = .1, fiveResets = now + H, weekResets = now + 24 * H) => ({ week, fiveHour, fiveResets, weekResets });
const config = { ...DEFAULTS, providers: [
  { id: 'main', label: 'Claude primary', kind: 'claude', models: [{ id: 'opus', tier: 4 }, { id: 'sonnet', tier: 3 }, { id: 'haiku', tier: 1 }], tools: ['pen', 'browser'], meter: 'claude' },
  { id: 'codex', label: 'Codex', kind: 'cli', models: [{ id: 'gpt-6.1-sol', tier: 4 }, { id: 'gpt-6-sol', tier: 3 }], tools: ['browser'], meter: 'unknown', command: ['codex', 'exec', '-m', '{model}', '-'] },
  { id: 'router', label: 'Cheap CLI', kind: 'cli', models: [{ id: 'flash', tier: 1 }, { id: 'qwen-max', tier: 2 }], tools: [], meter: 'unknown', command: ['example-llm', '--model', '{model}'] },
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
const cheap = { ...config.providers[2], id: 'legwork', legworkOnly: true };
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


// Managed Auto discovers only CLI-reported choices and never needs a real account in CI.
{
  const { loadRouteConfig } = await import('./config.mjs');
  const { refreshAuto, observeClaude, providerReset, codexInfo } = await import('./auto.mjs');
  const { guidance } = await import('./guidance.mjs');
  const { providerInvocation } = await import('./providers.mjs');
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'auto-'));
  const savedData = process.env.PITWALL_DATA;
  process.env.PITWALL_DATA = dir;
  try {
    const file = join(dir, 'setup-providers.json'), script = join(dir, 'codex.js');
    writeFileSync(script, 'process.stdin.resume(); process.stdin.on("end",()=>console.log("Check the boundary case"))');
    const providers = [
      {id:'codex',kind:'cli',meter:'unknown',models:[{id:'default',tier:4}],
       command:[process.execPath,script,'exec','--sandbox','workspace-write','--add-dir','{runDir}','-']},
      {id:'claude',kind:'claude',meter:'unknown',models:[{id:'sonnet',tier:3},{id:'opus',tier:4}]}
    ];
    writeFileSync(file, JSON.stringify({providers}));
    const cfg = loadRouteConfig(file), usage = {providers:{}}, time = Date.now();
    const choose = (kind, size = 'light', c = cfg) => route({kind,size}, {config:c,usage,history:[]});
    assert.equal(choose('review').model, 'opus');
    assert.equal(choose('review').advisor, undefined);
    observeClaude(cfg,'claude',JSON.stringify({type:'rate_limit_event',rate_limit_info:{unifiedWindows:{
      five_hour:{utilization:.2,resetsAt:(time+H)/1000},seven_day:{utilization:.2,resetsAt:(time+24*H)/1000}}}}));
    await refreshAuto(cfg,usage,async p => p.id === 'claude' ? {models:['fable','opus','sonnet']} :
      codexInfo({data:[{model:'recommended',isDefault:true}]},{rateLimits:{primary:{usedPercent:5,windowDurationMins:300,resetsAt:(time+H)/1000}}}));
    const review = choose('review');
    assert.equal(review.model,'fable');
    assert.deepEqual(review.advisor,{provider:'codex',model:'recommended'});
    const advice = await guidance(loadRouteConfig(file),review.provider,review.advisor,'example diff',dir);
    assert.match(advice,/boundary case/);
    assert.equal(JSON.parse(readFileSync(join(dir,'guidance.json'))).state,'received');
    const codex = choose('build');
    assert.equal(codex.model,'recommended');
    assert.ok(providerInvocation(loadRouteConfig(file),codex,{runDir:dir}).args.includes('recommended'));
    usage.providers.codex.fiveHour = .87;
    assert.equal(choose('build').provider,'claude');
    assert.equal(choose('build').advisor,undefined);
    usage.providerPauses = {claude:new Date(time+H).toISOString()};
    assert.equal(choose('build').provider,'codex');
    usage.providers.codex.fiveHour = .99;
    assert.equal(choose('build').hold,true);
    usage.providerPauses.claude = new Date(time-1000).toISOString();
    assert.equal(choose('build').model,'fable');
    assert.equal(choose('build','screens').hold,true);
    assert.equal(providerReset('a PR says usage_limit_reached'),null);
    assert.equal(providerReset('{"error":{"code":"usage_limit_reached"}}',time),time+300000);
    assert.equal(providerReset(JSON.stringify({error:'usage_limit_reached',resetsAt:(time+H)/1000}),time),time+H+60000);
    const custom = { ...cfg, roles:{builder:{provider:'claude',model:'sonnet'}} };
    assert.equal(choose('build','light',custom).model,'sonnet');
    assert.equal(choose('build','light',custom).advisor,undefined);
    writeFileSync(script, 'process.exit(1)');
    assert.equal(await guidance(cfg,review.provider,review.advisor,'diff',dir),'');
    assert.equal(JSON.parse(readFileSync(join(dir,'guidance.json'))).state,'failed');
  } finally { if (savedData === undefined) delete process.env.PITWALL_DATA; else process.env.PITWALL_DATA = savedData; rmSync(dir,{recursive:true,force:true}); }
}

console.log('all provider routing scenarios passed');
