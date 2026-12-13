// Local provider catalog and executable contract. No panel data defines a command or path.
import { readFileSync } from 'node:fs';
import { otherConfig } from './other-builder.mjs';

export const ROLES = ['builder', 'reviewer', 'quick', 'live'];
const idOK = (s) => typeof s === 'string' && /^[a-zA-Z0-9_][\w.-]{0,63}$/.test(s) && !['__proto__', 'constructor', 'prototype'].includes(s);
const modelOK = (s) => typeof s === 'string' && /^[\w][\w./:-]{0,159}$/.test(s);
const tierOf = (m, i, n) => ({ haiku: 1, sonnet: 3, opus: 4, fable: 4 }[m] ?? Math.max(1, Math.min(4, Math.round(1 + i * 3 / Math.max(1, n - 1)))));
export const localDecision = (kind) => ['merge', 'fold', 'approved', 'can-merge'].includes(kind);
export const roleFor = ({ role, kind }) => localDecision(kind) ? null : ROLES.includes(role) ? role : ['build', 'fix', 'finish', 'check', 'held'].includes(kind) ? 'builder' : kind === 'review' ? 'reviewer' : kind === 'live' ? 'live' : 'quick';

// Only this closed shape can be converted to a legwork prompt. No arbitrary text or identifiers cross the boundary.
export function quickPrompt(job) {
  if (job?.kind !== 'quick' || job.task !== 'summarize-counts' || !['public', 'synthetic'].includes(job.source)
    || Object.keys(job).some(k => !['kind', 'task', 'source', 'counts'].includes(k))) return null;
  const c = job.counts;
  if (!c || typeof c !== 'object' || Array.isArray(c) || Object.keys(c).sort().join(',') !== 'failed,passed,pending') return null;
  const { passed, failed, pending } = c;
  if (![passed, failed, pending].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 9999)) return null;
  return `Summarize these check counts in one sentence: ${passed} passed, ${failed} failed, ${pending} pending. Do not recommend an action.`;
}

export function providersFor(config) {
  let list = config.providers;
  if (list === undefined) {
    const ladder = (config.models ?? ['haiku', 'sonnet', 'opus']).filter((m) => typeof m === 'string');
    const names = [...new Set([...ladder, ...Object.values(config.first ?? {}).flatMap((row) => Object.values(row ?? {})), config.ceiling, config.floor].filter((m) => typeof m === 'string' && m))];
    list = (config.accounts ?? []).map((a) => ({ id: a.key, label: a.label, kind: 'claude', configDir: a.configDir, tokenEnv: a.tokenEnv,
      meter: 'claude', tools: ['pen', 'browser'], models: names.map((id, i) => ({ id, tier: tierOf(id, i, ladder.length) })) }));
    const old = otherConfig(config.otherBuilder);
    if (old.enabled === true) list.push({ id: old.tool, label: old.tool, kind: 'cli', models: [{ id: old.tool, tier: 3, kinds: old.kinds, sizes: old.sizes }],
      command: old.command, input: old.input, timeoutSeconds: old.timeoutSeconds, caps: old.caps, tools: [], meter: 'unknown', legacy: true });
  }
  if (!Array.isArray(list) || !list.length) throw new Error('provider config needs a nonempty providers list');
  const seen = new Set();
  list = list.map((p) => {
    if (!p || !idOK(p.id) || seen.has(p.id) || !['claude', 'cli'].includes(p.kind)) throw new Error('provider config has an invalid or duplicate provider');
    seen.add(p.id);
    const models = p.models ?? (config.models ?? []).filter((m) => m?.provider === p.id);
    if (!Array.isArray(models) || !models.length) throw new Error(`provider config: ${p.id} needs models`);
    const names = new Set();
    const normalized = models.map((m) => {
      if (!m || !modelOK(m.id) || names.has(m.id) || !Number.isInteger(m.tier) || m.tier < 1 || m.tier > 4 || (m.provider && m.provider !== p.id)) throw new Error(`provider config: invalid model on ${p.id}`);
      if (m.kinds !== undefined && (!Array.isArray(m.kinds) || !m.kinds.every(idOK))) throw new Error(`provider config: invalid kinds on ${p.id}`);
      // Optional engine field: how well the model does each work category, 0-10 (see config.engine in core/README.md).
      if (m.capability !== undefined && (!m.capability || typeof m.capability !== 'object' || Array.isArray(m.capability) || !Object.entries(m.capability).every(([k, v]) => idOK(k) && Number.isFinite(v) && v >= 0 && v <= 10))) throw new Error(`provider config: invalid capability on ${p.id}`);
      names.add(m.id); return { ...m, provider: p.id };
    });
    if (p.tools !== undefined && (!Array.isArray(p.tools) || !p.tools.every(idOK))) throw new Error(`provider config: invalid tools on ${p.id}`);
    if (p.reviewAllowedTools !== undefined && (!Array.isArray(p.reviewAllowedTools) || !p.reviewAllowedTools.every((t) => typeof t === 'string' && /^[\w*().:\/-]+$/.test(t)))) throw new Error(`provider config: invalid reviewAllowedTools on ${p.id}`);
    if (p.reviewMcpConfig !== undefined && (typeof p.reviewMcpConfig !== 'string' || !p.reviewMcpConfig.trim() || p.reviewMcpConfig.includes('\0'))) throw new Error(`provider config: invalid reviewMcpConfig on ${p.id}`);
    // Optional engine fields: the share of the provider's tightest window one small job of a kind uses, and who checks its work.
    if (p.jobCost !== undefined && (!p.jobCost || typeof p.jobCost !== 'object' || Array.isArray(p.jobCost) || !Object.entries(p.jobCost).every(([k, v]) => idOK(k) && Number.isFinite(v) && v >= 0 && v <= 1))) throw new Error(`provider config: invalid jobCost on ${p.id}`);
    if (p.checkedBy !== undefined && (![p.checkedBy].flat().length || ![p.checkedBy].flat().every((id) => idOK(id) && id !== p.id))) throw new Error(`provider config: invalid checkedBy on ${p.id}`);
    const meter = p.meter ?? (p.kind === 'claude' ? 'claude' : 'unknown');
    if (meter !== 'claude' && meter !== 'unknown' && !(meter?.kind === 'file' && typeof meter.path === 'string' && meter.path.trim())) throw new Error(`provider config: invalid meter on ${p.id}`);
    if (meter === 'claude' && p.kind !== 'claude') throw new Error(`provider config: Claude meter requires a Claude account`);
    const out = { ...p, models: normalized, tools: p.tools ?? [], meter, label: p.label || p.id, account: p.id, configDir: p.configDir ?? '', tokenEnv: p.tokenEnv ?? '' };
    if (p.legworkOnly !== undefined && typeof p.legworkOnly !== 'boolean') throw new Error('legworkOnly must be a boolean');
    if (p.legworkOnly || /^openrouter$/i.test(p.id)) {
      if (p.kind !== 'cli' || out.tools.length || p.checkedBy) throw new Error('legwork providers must be tool-free CLIs without a checker');
      out.legworkOnly = true;
    }
    if (p.kind === 'cli') {
      out.input ??= 'stdin'; out.timeoutSeconds ??= 5400;
      if (!Array.isArray(p.command) || !p.command.length || !p.command.every((a) => typeof a === 'string' && !a.includes('\0')) || !p.command[0].trim()
        || /[{}]/.test(p.command[0]) || /\.(cmd|bat)$/i.test(p.command[0]) || !['stdin', 'file'].includes(out.input)
        || (out.input === 'file' && !p.command.includes('{promptFile}') && !p.command.includes('{prompt}')) || !Number.isFinite(out.timeoutSeconds) || out.timeoutSeconds < 1 || out.timeoutSeconds > 36000)
        throw new Error(`provider config: invalid local command, input or timeout for ${p.id}`);
    }
    if (p.checkedBy !== undefined) out.checkedBy = [p.checkedBy].flat();
    return out;
  });
  // checkedBy names other configured providers only.
  for (const p of list) if (p.checkedBy && !p.checkedBy.every((id) => list.some((q) => q.id === id))) throw new Error(`provider config: checkedBy on ${p.id} names an unknown provider`);
  return list;
}

export function rolePick(config, role) {
  const pick = config.roles?.[role];
  if (pick !== undefined) return pick;
  const old = otherConfig(config.otherBuilder);
  if (!config.providers && role === 'builder' && old.enabled === true && old.when === 'always') return { provider: old.tool, model: old.tool, fallbackToAuto: true };
  return 'auto';
}

export function providerInvocation(config, route, { promptFile, runDir, cwd }) {
  const p = providersFor(config).find((p) => p.id === route.provider);
  if (localDecision(route.kind)) throw new Error('a local decision cannot start a provider');
  if (p?.legworkOnly) throw new Error('legwork cannot run with a repository prompt; use quickPrompt with an isolated, read-only adapter');
  const m = p?.models.find((m) => m.id === route.model);
  if (!p || p.kind !== 'cli' || route.builder !== 'cli' || !m || (m.kinds && !m.kinds.includes(route.kind) && !(route.kind === 'check' && m.kinds.some((k) => ['build', 'fix', 'finish'].includes(k)))) || (m.sizes && !m.sizes.includes(route.size))) throw new Error('selected CLI provider/model is no longer configured for this job; route again');
  const wantsPrompt = p?.command?.includes('{prompt}');
  const values = { promptFile, runDir, cwd, outFile: `${runDir}/primary.md`, ...(wantsPrompt ? { prompt: readFileSync(promptFile, 'utf8') } : {}), kind: route.kind, size: route.size ?? '', model: route.model, provider: p.id };
  const [file, ...args] = p.command.map((a) => /^\{\w+\}$/.test(a) ? (Object.hasOwn(values, a.slice(1, -1)) ? String(values[a.slice(1, -1)]) : (() => { throw new Error(`unknown provider command placeholder ${a}`); })()) : a);
  if (config.autoDir && p.adapter === 'codex') {
    const exec = args.indexOf('exec');
    if (exec < 0) throw new Error('missing Codex exec command');
    if (route.model !== 'default') args.splice(exec + 1, 0, '--model', route.model);
    if (route.kind === 'review') {
      args.splice(exec + 1, 0, '--skip-git-repo-check', '--output-last-message', runDir + '/primary.md');
      args[args.indexOf('--sandbox') + 1] = 'read-only';
      args.splice(args.indexOf('--add-dir'), 2);
    }
  }
  return { file, args, stdin: p.input === 'stdin', timeoutMs: p.timeoutSeconds * 1000 };
}

export function missingToolsPrompt(config, route, text) {
  const p = providersFor(config).find((p) => p.id === route.provider);
  if (!p) return '';
  const known = new Set(['pen', 'browser', ...providersFor(config).flatMap((p) => p.tools)]);
  const missing = [...known].filter((tool) => !p.tools.includes(tool) && (tool === 'pen' ? /\b(pen|pencil|\.pen)\b/i : new RegExp(`\\b${tool.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')).test(text));
  const cli = p.kind === 'cli' && /\b(Bash|Glob|Grep|Claude Code|subagents|skills)\b|[`"](?:Read|Write|Edit)[`"]|\b(?:Read|Write|Edit),/.test(text);
  if (!missing.length && !cli) return '';
  return `Tools available on ${p.label}: ${p.tools.join(', ') || 'your CLI and file tools'}. ${missing.length ? `This provider does not have ${missing.join(', ')}. ` : ''}${cli ? "Claude Code's named tools, subagents and skills are not automatically available here. " : ''}Use your own supported tools; if a required tool is unavailable, report the blocker and follow the job's retry/result contract. Never claim a tool check you could not perform.`;
}
