// Only the local Setup catalog opts into CLI discovery. Never run commands from panel data.
import { spawn } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const read = file => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
function save(file, value) {
  const tmp = file + '.' + randomUUID();
  try { writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 }); renameSync(tmp, file); } catch {}
}
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9][\w.:-]{0,120}$/.test(id);
export function managed(config, file, raw) {
  if (basename(file) !== 'setup-providers.json' || !Array.isArray(raw.providers) || raw.engine !== undefined) return;
  if (Object.keys(raw).some(key => !['providers','guidance'].includes(key))) return;
  if (!raw.providers.every(p => Object.keys(p).every(key => ['id','kind','label','meter','command','models','tools'].includes(key)) &&
    (p.tools ?? []).length === 0 && p.models?.every(m => Object.keys(m).every(key => ['id','tier'].includes(key))) &&
    p.meter === 'unknown' && !p.tokenEnv && !p.configDir && !p.legworkOnly &&
    (p.id === 'claude' && p.kind === 'claude' && p.models?.map(m => m.id).join() === 'sonnet,opus' ||
     p.id === 'codex' && p.kind === 'cli' && p.models?.length === 1 && p.models[0].id === 'default' &&
     p.command?.slice(-6).join() === 'exec,--sandbox,workspace-write,--add-dir,{runDir},-'))) return;
  config.autoDir = dirname(file);
  config.engine = { qualityFirst: true, heavyTakesTop: false, guidance: raw.guidance !== false };
  for (const p of config.providers) {
    p.adapter = p.id;
    const cached = read(join(config.autoDir, p.id + '-discovery.json'));
    if (cached && Date.now() - cached.at < 3600000) applyModels(p, cached);
  }
}

function applyModels(p, info) {
  if (p.id === 'codex' && validId(info.recommended) && info.recommended !== 'default') {
    p.models = [{ id: info.recommended, tier: 4 }, { id: 'default', tier: 4 }];
  }
  if (p.id === 'claude' && Array.isArray(info.models)) {
    const models = ['fable', 'opus', 'sonnet', 'haiku'].filter(id => info.models.includes(id));
    if (models.length) p.models = models.map(id => ({ id, tier: id === 'haiku' ? 1 : id === 'sonnet' ? 3 : 4 }));
  }
}

export function codexInfo(models, limits) {
  const recommended = models?.data?.find(m => m?.isDefault && !m.hidden);
  const rate = limits?.rateLimitsByLimitId?.codex ?? limits?.rateLimits;
  const usage = {};
  for (const w of [rate?.primary, rate?.secondary]) {
    if (!Number.isFinite(w?.usedPercent) || w.usedPercent < 0 || w.usedPercent > 100) continue;
    if (w.windowDurationMins === 300) Object.assign(usage, { fiveHour: w.usedPercent / 100, fiveResets: w.resetsAt * 1000 });
    if (w.windowDurationMins === 10080) Object.assign(usage, { week: w.usedPercent / 100, weekResets: w.resetsAt * 1000 });
  }
  const id = recommended?.model || recommended?.id;
  return { ...(validId(id) ? { recommended: id } : {}), usage };
}

// Metadata handshakes only. No task sent, no raw response or authentication data persisted.
export function discover(p, cwd) {
  return new Promise(resolve => {
    const claude = p.id === 'claude';
    const [file, ...args] = claude ? ['claude', '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--tools', '', '--settings', '{"disableAllHooks":true}', '--strict-mcp-config', '--no-session-persistence']
      : [...p.command.slice(0, -6), 'app-server'];
    const child = spawn(file, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      env: claude ? { ...process.env, CLAUDE_CONFIG_DIR: p.configDir } : process.env });
    let buffer = '', total = 0, finished = false;
    const results = {};
    const finish = value => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.stdin.destroy();
      child.stdout.destroy();
      child.kill();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 4500);
    const send = obj => child.stdin.write(JSON.stringify(obj) + '\n');
    child.on('error', () => finish(null)).on('close', () => finish(null));
    child.stdin.on('error', () => finish(null));
    child.stdout.setEncoding('utf8').on('data', chunk => {
      if ((total += chunk.length) > 1000000) return finish(null);
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (finished) return;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (claude) {
          const list = msg?.response?.response?.models;
          if (Array.isArray(list)) return finish({ models: list.map(m => m?.value).filter(validId) });
        } else if (msg?.id === 1 && msg.result) {
          send({ method: 'initialized' });
          send({ id: 2, method: 'model/list', params: {} });
          send({ id: 3, method: 'account/rateLimits/read', params: {} });
        } else if (msg?.id === 2 || msg?.id === 3) {
          results[msg.id] = msg.result ?? null;
          if (2 in results && 3 in results) return finish(codexInfo(results[2], results[3]));
        }
      }
    });
    send(claude ? { type: 'control_request', request_id: randomUUID(), request: { subtype: 'initialize' } }
      : { id: 1, method: 'initialize', params: { clientInfo: { name: 'pitwall', version: '1.0.0' } } });
  });
}

export async function refreshAuto(config, usage, probe = discover) {
  if (!config.autoDir || !config.engine?.qualityFirst) return;
  await Promise.all(config.providers.map(async p => {
    if (!['codex', 'claude'].includes(p.id) || p.adapter !== p.id) return;
    const file = join(config.autoDir, p.id + '-discovery.json');
    let info = read(file);
    if (!info || Date.now() - info.at > 60000) {
      const fresh = await probe(p, config.autoDir).catch(() => null);
      if (fresh) {
        const at = Date.now();
        const prior = info;
        info = { ...fresh, at };
        // A missing rate-limit response must not refresh or erase a previously measured cap.
        if (prior?.usage && !Object.keys(fresh.usage ?? {}).length) {
          info.usage = prior.usage;
          info.usageAt = prior.usageAt ?? prior.at;
        }
        save(file, info);
      }
    }
    if (info && Date.now() - info.at < 3600000) applyModels(p, info);
  }));
  cachedAutoUsage(config, usage.providers);
}

export function cachedAutoUsage(config, providers) {
  if (!config.autoDir) return;
  for (const p of config.providers) {
    const sample = read(join(config.autoDir, p.id === 'claude' ? 'claude-windows.json' : 'codex-discovery.json'));
    const at = sample?.usageAt ?? sample?.at;
    if (sample?.usage && Object.keys(sample.usage).length && Date.now() - at < 3600000 &&
        !(Date.parse(providers[p.id]?.at) >= at))
      providers[p.id] = { ...sample.usage, at: new Date(at).toISOString() };
  }
}

export function observeClaude(config, provider, log) {
  if (!config?.autoDir || provider !== 'claude') return;
  for (const line of log.split('\n').reverse()) {
    if (!line.includes('unifiedWindows')) continue;
    try {
      const event = JSON.parse(line);
      if (event.type !== 'rate_limit_event') continue;
      const w = event.rate_limit_info?.unifiedWindows;
      const a = w?.five_hour, b = w?.seven_day;
      if (![a?.utilization, b?.utilization].every(v => Number.isFinite(v) && v >= 0 && v <= 1)) continue;
      save(join(config.autoDir, 'claude-windows.json'), { at: Date.now(), usage: {
        fiveHour: a.utilization, week: b.utilization, fiveResets: a.resetsAt * 1000, weekResets: b.resetsAt * 1000 } });
      break;
    } catch {}
  }
}

// Use only structured provider errors, never quota keywords in a PR, tool output or assistant prose.
export const AFTER_RESET_MS = 5 * 60_000;

export function quotaLimit(text, now = Date.now()) {
  const t = String(text ?? "");
  if (!/RESOURCE_EXHAUSTED|error_code"?\s*:\s*429|code 429|quota (reached|exceeded)|usage limit|out of credits|credits?[ _]depleted|rate[ -]?limit(ed)?\b/i.test(t)) return null;
  const m = /resets? in (?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(?:(\d+)\s*s)?/i.exec(t);
  if (!m || !(m[1] || m[2] || m[3])) return { until: now + 31 * 60_000, resetsAt: null };
  const resetsAt = now + ((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1000;
  return { until: resetsAt + AFTER_RESET_MS, resetsAt };
}

export const quotaPauseUntil = (text, now = Date.now()) => quotaLimit(text, now)?.until ?? null;

export function codexLimit(log, status = null, now = Date.now()) {
  const line = String(log ?? '').split('\n').slice(-40).filter((l) => /^\s*(error\b|\{"type":"(error|turn\.failed)")/i.test(l)).reverse().find((l) => /usage limit|rate limit|out of credits/i.test(l));
  if (!line) return null;
  const credits = /out of credits/i.test(line);
  const full = [[status?.five, status?.fiveResets], [status?.week, status?.weekResets]].filter(([used, at]) => used >= 1 && at > now).map(([, at]) => at);
  const resetsAt = credits ? null : full.length ? Math.max(...full) : resetFromText(line, now);
  return resetsAt ? { until: resetsAt + AFTER_RESET_MS, resetsAt } : { until: now + 31 * 60_000, resetsAt: null };
}

const LIMIT_CODES = ['usage_limit_reached', 'rate_limit_error'];
const FAMILIES = ['haiku', 'sonnet', 'opus', 'fable'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function wallParts(ms, zone) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  const o = Object.fromEntries(f.formatToParts(new Date(ms)).filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
  return { y: o.year, mo: o.month - 1, d: o.day, h: o.hour % 24, mi: o.minute, s: o.second };
}

function wallToMs(y, mo, d, h, mi, zone) {
  const guess = Date.UTC(y, mo, d, h, mi);
  let ms = guess;
  for (let i = 0; i < 2; i++) {
    const w = wallParts(ms, zone);
    ms -= Date.UTC(w.y, w.mo, w.d, w.h, w.mi, w.s) - guess;
  }
  return ms;
}

export function resetFromText(text, now = Date.now()) {
  const t = String(text ?? '');
  const rel = /(?:resets?|try again) in (?:(\d+)\s*d(?:ays?)?)?\s*(?:(\d+)\s*h(?:ours?)?)?\s*(?:(\d+)\s*m(?:in(?:ute)?s?)?)?\s*(?:(\d+)\s*s)?/i.exec(t);
  if (rel && (rel[1] || rel[2] || rel[3] || rel[4])) return now + ((+rel[1] || 0) * 86400 + (+rel[2] || 0) * 3600 + (+rel[3] || 0) * 60 + (+rel[4] || 0)) * 1000;
  const m = /(?:resets?|try again)\s+(?:at\s+)?(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:\d{4},?\s+)?(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b(?:\s*\(([\w+\-]+(?:\/[\w+\-]+)*)\))?/i.exec(t);
  if (!m) return null;
  try {
    const zone = m[6] || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const h = (+m[3] % 12) + (m[5].toLowerCase() === 'pm' ? 12 : 0), mi = +(m[4] ?? 0);
    if (+m[3] < 1 || +m[3] > 12 || mi > 59) return null;
    const today = wallParts(now, zone);
    if (m[1]) {
      const mo = MONTHS.indexOf(m[1].toLowerCase());
      if (mo < 0) return null;
      let at = wallToMs(today.y, mo, +m[2], h, mi, zone);
      if (at <= now - 864e5) at = wallToMs(today.y + 1, mo, +m[2], h, mi, zone);
      return at;
    }
    for (let add = 0; add < 3; add++) {
      const day = new Date(Date.UTC(today.y, today.mo, today.d + add));
      const at = wallToMs(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h, mi, zone);
      if (at > now) return at;
    }
  } catch {}
  return null;
}

export const modelFamily = (id) => FAMILIES.find(f => String(id ?? '').toLowerCase().includes(f)) ?? null;

export function limitInfo(log, now = Date.now()) {
  const lines = String(log ?? '').split('\n');
  for (const line of [...lines].reverse()) {
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (!msg || typeof msg !== 'object') continue;
    const err = msg.error && typeof msg.error === 'object' ? msg.error : msg;
    if (![err.code, err.type, err.error, msg.api_error, msg.api_error_type].some(code => LIMIT_CODES.includes(code))) continue;
    const text = [msg.result, err.message, msg.message].filter(x => typeof x === 'string').join(' ');
    const fam = /\bhit your (\w+) limit\b/i.exec(text)?.[1]?.toLowerCase();
    const family = FAMILIES.includes(fam) ? fam : null;
    let ran = null;
    for (const l of lines) { try { const j = JSON.parse(l); if (j?.type === 'system' && typeof j.model === 'string') { ran = j.model; break; } } catch {} }
    const epoch = Number(err.resets_at ?? err.resetsAt ?? msg.resetsAt);
    const says = /\bresets?\b/i.test(text);
    const resetsAt = epoch > now / 1000 && epoch < 1e10 ? epoch * 1000 : says ? resetFromText(text, now) : null;
    const until = resetsAt ? resetsAt + AFTER_RESET_MS : now + (says ? 30 : 5) * 60000;
    return { until, resetsAt, family, ran };
  }
  return null;
}

export function providerReset(log, now = Date.now()) {
  return limitInfo(log, now)?.until ?? null;
}

export function limitedModel(info, model) {
  if (!info?.family) return null;
  if (modelFamily(model) === info.family) return model;
  if (modelFamily(info.ran) === info.family) return info.ran;
  return model || info.ran || info.family;
}

export function modelPausedUntil(pauses, model, now = Date.now()) {
  const fam = modelFamily(model);
  let best = null;
  for (const [id, at] of Object.entries(pauses ?? {})) {
    if (!(Date.parse(at) > now)) continue;
    if (id !== model && !(fam && modelFamily(id) === fam)) continue;
    if (!best || Date.parse(at) > Date.parse(best)) best = at;
  }
  return best;
}

export const familyName = (id) => { const f = modelFamily(id); return f ? f[0].toUpperCase() + f.slice(1) : String(id ?? ''); };
