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
export function quotaPauseUntil(text, now = Date.now()) {
  const t = String(text ?? "");
  if (!/RESOURCE_EXHAUSTED|error_code"?\s*:\s*429|code 429|quota (reached|exceeded)|usage limit|out of credits|credits?[ _]depleted|rate[ -]?limit(ed)?\b/i.test(t)) return null;
  const m = /resets? in (?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?\s*(?:(\d+)\s*s)?/i.exec(t);
  const ms = m && (m[1] || m[2] || m[3]) ? ((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1000 : 30 * 60_000;
  return now + ms + 60_000;
}

export function providerReset(log, now = Date.now()) {
  for (const line of log.split('\n').reverse()) {
    try {
      const msg = JSON.parse(line);
      const err = typeof msg.error === 'object' ? msg.error : msg;
      if (![err.code, err.type, err.error].some(code => ['usage_limit_reached','rate_limit_error'].includes(code))) continue;
      const reset = Number(err.resets_at ?? err.resetsAt ?? msg.resetsAt);
      if (reset > now / 1000 && reset < 1e10) return reset * 1000 + 60000;
      return now + 5 * 60000;
    } catch {}
  }
  return null;
}
