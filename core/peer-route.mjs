// Provider-neutral routing. Tier is a property of a model; capacity is a property of a provider.
import { preferPeer } from "./build-work-selection.mjs";
import { providersFor, roleFor, rolePick, ROLES, quickPrompt } from './providers.mjs';
import { pacePlan, SLOWNESS } from './pace.mjs';

const build = { words: { tier: 3, floor: 3 }, light: { tier: 3, floor: 3 }, screens: { tier: 4, floor: 3, needs: ['pen'] }, critical: { tier: 4, floor: 4 }, '*': { tier: 4, floor: 4 } };
export const REQUIREMENTS = { build, fix: build, finish: build, check: build, held: build, review: { ...build, screens: { tier: 4, floor: 4, needs: ['pen'] } }, live: { '*': { tier: 4, floor: 4 } }, quick: { '*': { tier: 1, floor: 1 } } };
const pc = (n) => `${Math.round(n * 100)}%`;
const iso = (n) => new Date(n).toISOString();

export function requirementFor(job, config) {
  const role = roleFor(job), size = job.size ?? job.lane ?? '*';
  const table = config.requirements?.[job.kind] ?? config.requirements?.[role] ?? config.requirements?.['*'];
  const defaults = REQUIREMENTS[job.kind] ?? REQUIREMENTS[role] ?? REQUIREMENTS.quick;
  const rule = table?.[size] ?? table?.['*'] ?? defaults[size] ?? defaults['*'];
  const { tier, floor = tier, needs = [] } = rule;
  if (!Number.isInteger(tier) || tier < 1 || tier > 4 || !Number.isInteger(floor) || floor < 1 || floor > tier || !Array.isArray(needs) || !needs.every((x) => typeof x === 'string') || (job.needs !== undefined && !Array.isArray(job.needs))) throw new Error('invalid tier, floor or tools in route requirements');
  return { tier, floor, needs: [...new Set([...needs, ...(job.needs ?? [])])] };
}

export function providerRooms(config, usage, now, history = []) {
  const providers = providersFor(config), readings = {};
  for (const p of providers) {
    const a = usage?.providers?.[p.id] ?? usage?.accounts?.[p.id] ?? usage?.tools?.[p.id];
    if (a) readings[p.id] = a;
  }
  const plan = pacePlan({ at: usage?.at, accounts: readings }, { history, now, pace: config.pace,
    caps: Object.fromEntries(providers.map((p) => [p.id, config.reserve?.account === p.id ? config.reserve.week / 100 : (p.caps?.week ?? 100) / 100])) });
  return providers.map((p) => {
    const a = readings[p.id];
    const paused = Date.parse(usage?.providerPauses?.[p.id]);
    if (paused > now) return { p, paused, summary: `usage limit until ${iso(paused)}` };
    const unknown = !a && p.meter === 'unknown';
    const at = Date.parse(a?.at ?? a?.readAt ?? usage?.at);
    const valid = a && !a.error && Number.isFinite(at) && at <= now + 60000 && now - at <= (config.staleMinutes ?? 70) * 60000
      && [a.fiveHour, a.week].some((v) => Number.isFinite(v)) && [a.fiveHour, a.week].every((v) => v == null || (Number.isFinite(v) && v >= 0 && v <= 1));
    const five = valid && a.fiveHour != null ? a.fiveResets > 0 && a.fiveResets <= now ? 0 : a.fiveHour : null;
    const week = valid && a.week != null ? a.weekResets > 0 && a.weekResets <= now ? 0 : a.week : null;
    const pace = valid ? plan?.[p.id] : null;
    const summary = unknown ? 'room unknown (no meter)' : !valid ? 'meter unavailable or stale' : [five != null ? `${pc(five)} of 5 h used` : '', week != null ? `${pc(week)} of week used` : '', pace ? pace.state === 'out' ? 'at its goal' : `${pace.state} pace` : ''].filter(Boolean).join(', ');
    return { p, a, unknown, valid, five, week, pace, summary };
  });
}

function availability(row, model, config, now) {
  if (row.paused) return { fits: false, until: row.paused, room: 0 };
  if (row.unknown) return { fits: true, until: null, room: 0 };
  if (!row.valid) return { fits: false, until: null, room: 0 };
  const caps = { fiveHour: 90, week: 95, ...config.caps, ...row.p.caps, ...config.caps?.byModel?.[model.id], ...row.p.caps?.byModel?.[model.id] };
  const reserve = config.reserve?.account === row.p.id ? config.reserve : null;
  const fiveCap = (reserve?.fiveHour ?? caps.fiveHour) / 100;
  const weekCap = reserve ? reserve.week / 100 : row.pace ? row.pace.goal ?? caps.week / 100 : caps.week / 100;
  if (![fiveCap, weekCap].every((v) => Number.isFinite(v) && v > 0 && v <= 1)) throw new Error('invalid provider caps');
  const blocked = [];
  if (row.five != null && row.five >= fiveCap) blocked.push(row.a.fiveResets);
  if (row.week != null && row.week >= weekCap) blocked.push(row.a.weekResets);
  const until = blocked.length && blocked.every((v) => Number.isFinite(v) && v > now) ? Math.max(...blocked) : null;
  return { fits: !blocked.length, until, room: Math.min(row.five == null ? 1 : fiveCap - row.five, row.week == null ? 1 : weekCap - row.week) };
}

// ---- Optional provider engine (config.engine). Absent: routing is exactly as before. -----------------------------------
// With it, each model may carry `capability` (0-10 per work category). Models below `minCapability` for the job's
// category are skipped, heavy work takes each provider's top model, a job needs room for its size (`jobCost` x `sizeRoom`),
// and providers are ranked by capability x pace weight instead of the lowest suitable tier.
export const ENGINE_DEFAULTS = {
  qualityFirst: false, guidance: false, minCapability: 0, defaultCategory: 'light', heavyTakesTop: true,
  paceWeight: { behind: 1.25, on: 1, fast: 0.6, out: 0 },
  sizeRoom: { small: 1, medium: 2, large: 4 },
  jobScale: { build: 'large', fix: 'medium', finish: 'medium', check: 'medium', review: 'medium', '*': 'small' },
};
const SCALES = ['small', 'medium', 'large'];
export function engineFor(config) {
  const e = config.engine;
  if (e === undefined || e === null || e === false) return null;
  if (typeof e !== 'object' || Array.isArray(e)) throw new Error('invalid engine config');
  const out = { ...ENGINE_DEFAULTS, ...e, paceWeight: { ...ENGINE_DEFAULTS.paceWeight, ...e.paceWeight }, sizeRoom: { ...ENGINE_DEFAULTS.sizeRoom, ...e.sizeRoom }, jobScale: { ...ENGINE_DEFAULTS.jobScale, ...e.jobScale } };
  const num = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
  if (typeof out.qualityFirst !== 'boolean' || typeof out.guidance !== 'boolean' || !num(out.minCapability, 0, 10) || typeof out.heavyTakesTop !== 'boolean' || typeof out.defaultCategory !== 'string' || !out.defaultCategory
    || !Object.values(out.paceWeight).every((v) => num(v, 0, 10)) || !SCALES.every((s) => num(out.sizeRoom[s], 0, 100))
    || !Object.values(out.jobScale).every((s) => SCALES.includes(s))) throw new Error('invalid engine config');
  return out;
}
// A job's work category (its lane), scale (small, medium, large) and whether it is heavy. A job may set any of them.
export function classifyJob(job, engine = ENGINE_DEFAULTS) {
  const lane = job.size && job.size !== '*' ? job.size : job.lane;
  const category = typeof job.category === 'string' && job.category ? job.category : lane || engine.defaultCategory;
  const scale = SCALES.includes(job.scale) ? job.scale : category === 'words' ? 'small' : engine.jobScale[job.kind] ?? engine.jobScale['*'] ?? 'medium';
  return { category, scale, heavy: typeof job.heavy === 'boolean' ? job.heavy : category === 'critical' || scale === 'large' };
}

export function peerRoute(job, { config, usage, now, history = [], running = 0 }) {
  const role = roleFor(job), needed = requirementFor(job, config), rows = providerRooms(config, usage, now, history);
  const pick = rolePick(config, role);
  if (pick !== 'auto' && (!pick || typeof pick !== 'object' || typeof pick.provider !== 'string' || typeof pick.model !== 'string' || (pick.fallbackToAuto !== undefined && typeof pick.fallbackToAuto !== 'boolean') || Object.keys(pick).some((k) => !['provider', 'model', 'fallbackToAuto'].includes(k)))) throw new Error('invalid fixed role config');
  const eng = engineFor(config), cls = eng ? classifyJob(job, eng) : null;
  const capOf = (m) => !eng ? null : m.capability ? m.capability[cls.category] ?? 0 : eng.qualityFirst ? m.tier * 2 : Math.max(eng.minCapability, 1); // no map: neutral
  const topOf = (p) => [...p.models].sort((a, b) => b.tier - a.tier || (capOf(b) ?? 0) - (capOf(a) ?? 0))[0];
  const base = { kind: job.kind, size: job.size ?? job.lane ?? null, role, model: null, provider: null, account: null, builder: 'claude', rung: 5, hold: true, waitUntil: null, ...(cls ?? {}) };
  const pairs = rows.flatMap((row) => row.p.models.map((m) => {
    const x = { row, m, ...availability(row, m, config, now) };
    // Room for the job's size: jobCost (per kind) x sizeRoom (per scale). No jobCost: no extra room needed.
    const need = eng && !row.unknown ? (row.p.jobCost?.[job.kind] ?? 0) * eng.sizeRoom[cls.scale] : 0;
    if (x.fits && need > 0 && x.room < need) {
      const resets = [row.a?.fiveResets, row.a?.weekResets].filter((v) => Number.isFinite(v) && v > now);
      Object.assign(x, { fits: false, small: `too little room for a ${cls.scale} job`, until: resets.length ? Math.min(...resets) : null });
    }
    return x;
  }));
  const incompatible = ({ row, m }) => {
    if (row.p.legworkOnly && !quickPrompt(job)) return 'only public or synthetic check counts are allowed';
    const missing = needed.needs.filter((t) => !row.p.tools.includes(t));
    if (missing.length) return `missing required tools: ${missing.join(', ')}`;
    if (role === 'reviewer' && config.providers && row.p.kind === 'claude' && needed.needs.some((t) => !['read', 'edit', 'shell'].includes(t)) && !row.p.reviewAllowedTools?.length) return 'required reviewer tools need local reviewAllowedTools';
    if (m.kinds && !m.kinds.includes(job.kind)) return `model is not configured for ${job.kind}`;
    if (m.sizes && !m.sizes.includes(job.size)) return 'model is not configured for this size';
    return '';
  };
  // Engine filters apply to Auto only: a fixed role pick keeps the model you chose.
  const skipped = ({ row, m }) => !eng ? '' : capOf(m) < eng.minCapability ? `not strong enough for ${cls.category} work` : !eng.qualityFirst && cls.heavy && eng.heavyTakesTop && topOf(row.p) !== m ? 'heavy work takes its top model' : '';
  const unfit = (x) => incompatible(x) || skipped(x);
  // checkedBy: another provider checks this provider's work before it is pushed. It must have room now, at the floor tier
  // or above; its strongest fitting model does the check. Providers without checkedBy need no checker.
  const checkerFor = (row) => {
    if (!row.p.checkedBy) return null;
    return pairs.filter((y) => row.p.checkedBy.includes(y.row.p.id) && !y.row.p.legworkOnly && !incompatible(y) && y.fits && y.m.tier >= needed.floor)
      .sort((a, b) => Number(a.row.unknown) - Number(b.row.unknown) || b.m.tier - a.m.tier || (capOf(b.m) ?? 0) - (capOf(a.m) ?? 0) || b.room - a.room)[0] ?? null;
  };
  const unchecked = (x) => x.row.p.checkedBy && !checkerFor(x.row);
  const fields = ({ row, m }) => ({ model: m.id, provider: row.p.id, account: row.p.id, accountLabel: row.p.label, builder: row.p.kind, configDir: row.p.configDir, tokenEnv: row.p.tokenEnv,
    ...(row.p.kind === 'cli' ? { tool: row.p.id } : {}), ...(row.pace ? { pace: row.pace.state } : {}) });
  const quality = (a, b) => capOf(b.m) - capOf(a.m) || b.m.tier - a.m.tier;
  const go = (x, why, rung = 1, extra = {}) => {
    const ck = checkerFor(x.row);
    // Advice never replaces a mandatory check or spends a second call on unknown capacity.
    const peer = config.autoDir && eng?.guidance && pick === 'auto' && !ck && ['build','fix','finish','review'].includes(job.kind)
      ? pairs.filter(y => y.row !== x.row && y.row.p.adapter !== x.row.p.adapter && !unfit(y) &&
          y.fits && y.row.valid && y.room >= .10 && y.m.tier >= needed.floor && !y.row.p.checkedBy &&
          (eng.paceWeight[y.row.pace?.state ?? 'on'] ?? 1) > 0)
        .sort((a,b) => quality(a,b) || b.room - a.room)[0] : null;
    if (peer) why += ', requested guidance from ' + peer.row.p.label + ' ' + peer.m.id;
    return { ...base, ...fields(x), ...(peer ? { advisor: { provider: peer.row.p.id, model: peer.m.id } } : {}), hold: false, rung: x.row.unknown && rung !== 3 ? 0 : rung, waitUntil: null,
      why: `${x.m.id} on ${x.row.p.label}: ${why}; ${x.row.p.label} ${x.row.summary}${ck ? `; ${ck.row.p.label} ${ck.m.id} checks it before it is pushed` : ''}`,
      ...(ck ? { checkBy: { provider: ck.row.p.id, model: ck.m.id, builder: ck.row.p.kind, account: ck.row.p.id, accountLabel: ck.row.p.label, configDir: ck.row.p.configDir, tokenEnv: ck.row.p.tokenEnv } } : {}),
      ...(running > 0 && Math.max(x.row.five ?? 0, x.row.week ?? 0) > .8 ? { advice: 'Close to its limits; run fewer jobs at once.' } : {}), ...extra };
  };
  const hold = (list, why, x, extra = {}) => {
    const times = list.filter((x) => !incompatible(x)).map((x) => x.until).filter((v) => Number.isFinite(v) && v > now);
    const until = times.length ? Math.min(...times) : null;
    return { ...base, ...(x ? fields(x) : {}), why: `${why}${until ? `; waits for the limit to reset at ${iso(until)}` : '; waits for a compatible provider or a fresh meter reading'}`, waitUntil: until ? iso(until) : null, ...extra };
  };
  let fallback = '';
  if (pick !== 'auto') {
    const x = pairs.find(({ row, m }) => row.p.id === pick.provider && m.id === pick.model);
    if (x && !incompatible(x) && x.fits && !unchecked(x)) return go(x, 'fixed role pick');
    const why = `Fixed ${pick.model} on ${pick.provider}: ${!x ? 'provider/model no longer configured' : incompatible(x) || (x.fits && unchecked(x) ? 'no provider that checks its work has room' : x.small ?? x.row.summary)}`;
    if (pick.fallbackToAuto !== true) return { ...hold(x ? [x] : [], why, x), ...(!x ? { provider: pick.provider, model: pick.model, account: pick.provider } : {}) };
    fallback = `${why}; fallback to Auto enabled. `;
  }
  const eligible = pairs.filter(x => !unfit(x) &&
    !(config.autoDir && x.row.p.adapter === 'codex' && x.m.id === 'default' && x.row.p.models.length > 1));
  const order = (a, b) => Number(a.row.unknown) - Number(b.row.unknown)
    || (SLOWNESS[a.row.pace?.state] ?? 1) - (SLOWNESS[b.row.pace?.state] ?? 1)
    || (a.row.pace?.state === 'behind' && b.row.pace?.state === 'behind' ? (b.row.pace.expires ?? 0) - (a.row.pace.expires ?? 0) : 0)
    || b.room - a.room;
  const fits = eligible.filter((x) => x.fits && !unchecked(x));
  const weight = (x) => eng.paceWeight[x.row.pace?.state ?? 'on'] ?? 1;
  const score = (x) => +(capOf(x.m) * weight(x)).toFixed(2);
  // Engine: one model per provider (heavy work already kept only the top one; otherwise the lowest tier that meets the
  // need, the most capable on a tie), then the best capability x pace weight. A zero weight (out) takes nothing.
  const perProvider = (list) => Object.values(list.reduce((acc, x) => { const b = acc[x.row.p.id]; if (!b || x.m.tier < b.m.tier || (x.m.tier === b.m.tier && capOf(x.m) > capOf(b.m))) acc[x.row.p.id] = x; return acc; }, {}));
  const band = (list) => !eng ? list : (eng.qualityFirst ? list : perProvider(list)).filter((x) => score(x) > 0);
  let candidates = band(fits.filter((x) => x.m.tier >= needed.tier)), tier;
  if (candidates.length) { tier = Math.min(...candidates.map((x) => x.m.tier)); if (!eng) candidates = candidates.filter((x) => x.m.tier === tier); }
  else for (tier = needed.tier - 1; tier >= needed.floor; tier--) { candidates = band(fits.filter((x) => x.m.tier === tier)); if (candidates.length) break; }
  const sorted = candidates.sort(eng?.qualityFirst ? (a,b) =>
    Number(a.row.valid && a.room < .10) - Number(b.row.valid && b.room < .10) ||
    quality(a,b) ||
    (config.autoDir && (role === 'reviewer' || cls.category === 'words') ? Number(b.row.p.kind === 'claude') - Number(a.row.p.kind === 'claude') : 0) ||
    order(a,b) : eng ? (a, b) => Number(a.row.unknown) - Number(b.row.unknown) || score(b) - score(a) || order(a, b) : order);
  // Preserve short-window capacity only among known, already eligible peers.
  if (sorted[0]?.row.valid && preferPeer(job.kind, job.size ?? job.lane, sorted[0].row.five, 0)) {
    const other = sorted.find(x => x.row.valid && x.row.five != null && x.row.five < .6 && x.m.tier >= sorted[0].m.tier && x.room > sorted[0].room);
    if (other) sorted.unshift(...sorted.splice(sorted.indexOf(other),1));
  }
  // Engine: one plain line per provider, with its score or why it can't take the job (the panel shows them).
  const lines = !eng ? null : rows.map((row) => {
    const mine = pairs.filter((y) => y.row === row), compat = mine.filter((y) => !unfit(y)), fit = compat.filter((y) => y.fits);
    const c = sorted.find((y) => y.row === row);
    if (c && eng.qualityFirst) return [row.p.label, c.m.id, 'tier', c.m.tier, cls.category, row.summary].join(' ');
    if (c) return `${row.p.label} ${c.m.id}: ${capOf(c.m)} of 10 at ${cls.category} work, score ${score(c)} (${row.summary})`;
    if (!compat.length) return `${row.p.label}: ${mine.map(unfit).find(Boolean) ?? 'no model'}`;
    if (!fit.length) return `${row.p.label}: ${compat.find((y) => y.small)?.small ?? `no room (${row.summary})`}`;
    if (fit.every(unchecked)) return `${row.p.label}: no provider that checks its work has room`;
    if (row.pace?.state && !(eng.paceWeight[row.pace.state] > 0)) return `${row.p.label}: ${row.summary}`;
    return `${row.p.label}: not needed (a stronger tier has room)`;
  });
  const extra = eng ? { candidates: lines } : {};
  if (sorted.length) {
    const x = sorted[0];
    const excluded = rows.filter((r) => r !== x.row && r.valid && r.pace?.state === 'out').map((r) => `${r.p.label} at its goal`).join(', ');
    const lead = eng?.qualityFirst ? 'quality first for ' + cls.category + ', selected tier ' + x.m.tier + '; ' : eng ? `${cls.heavy ? 'a big or critical job, so its strongest model; ' : ''}best fit with room (${capOf(x.m)} of 10 at ${cls.category} work, score ${score(x)}); ` : '';
    return go(x, `${fallback}${lead}tier ${needed.tier} needed${tier < needed.tier ? `, stepped down to tier ${tier} (floor ${needed.floor})` : ''}${excluded ? `; ${excluded}` : ''}`, tier < needed.tier ? 3 : 1, extra);
  }
  const waiting = eligible.filter((x) => x.m.tier >= needed.floor);
  const exclusions = [...new Set(pairs.map((x) => unfit(x) ? `${x.row.p.label}: ${unfit(x)}` : x.fits && unchecked(x) ? `${x.row.p.label}: no provider that checks its work has room` : '').filter(Boolean))];
  return hold(waiting, `${fallback}No provider fits tier ${needed.tier} (floor ${needed.floor})${needed.needs.length ? ` with ${needed.needs.join(', ')}` : ''}; ${[...rows.map((r) => `${r.p.label}: ${r.summary}`), ...exclusions].join('; ')}`, null, extra);
}

export const ROLE_JOBS = { builder: { kind: 'build', size: 'light' }, reviewer: { kind: 'review', size: 'screens' }, quick: { kind: 'quick', task: 'summarize-counts', source: 'synthetic', counts: { passed: 4, failed: 1, pending: 0 } }, live: { kind: 'live' } };
export function peerState(config, usage, now, history, route) {
  const rows = providerRooms(config, usage, now, history);
  return { providers: rows.map(({ p, summary }) => ({ id: p.id, label: p.label, kind: p.kind, models: p.models.map(({ id, tier, kinds }) => ({ id, tier, ...(kinds ? { kinds } : {}) })), tools: p.tools, room: summary })),
    roles: Object.fromEntries(ROLES.map((role) => {
      const pick = rolePick(config, role), auto = route(ROLE_JOBS[role], { config: { ...config, roles: { ...config.roles, [role]: 'auto' } }, usage, now, history });
      const { provider, model, builder, account, role: autoRole, kind, size, rung, hold, why, waitUntil, pace } = auto;
      return [role, { pick: pick === 'auto' ? 'auto' : `${pick.provider}/${pick.model}`, fallbackToAuto: pick?.fallbackToAuto === true,
        auto: { provider, model, builder, account, role: autoRole, kind, size, rung, hold, why, waitUntil, ...(pace ? { pace } : {}) } }];
    })) };
}
