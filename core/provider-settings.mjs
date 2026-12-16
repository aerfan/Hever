// The only panel-writable routing values. Never merge arbitrary saved JSON into local config.
import { readFileSync, mkdirSync, writeFileSync, renameSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { providersFor, rolePick, ROLES } from './providers.mjs';

const folder = () => process.env.PITWALL_DATA || join(homedir(), '.claude', 'control-panel');
export const roleSettingsFile = () => join(folder(), 'route-settings.json');
export function validateRoleSetting(config, key, raw) {
  const m = /^route\.roles\.(reviewer|quick|live)\.(pick|fallbackToAuto)$/.exec(key);
  if (!m || typeof raw !== 'string') throw new Error('only configured role picks and fallback switches can be changed');
  const [, role, field] = m;
  if (field === 'fallbackToAuto') {
    if (!['on', 'off'].includes(raw)) throw new Error('fallbackToAuto must be on or off');
    return { role, field, value: raw === 'on' };
  }
  if (raw === 'auto') return { role, field, value: 'auto' };
  const slash = raw.indexOf('/'), provider = raw.slice(0, slash), model = raw.slice(slash + 1);
  if (slash < 1 || !providersFor(config).some((p) => p.id === provider && p.models.some((m) => m.id === model))) throw new Error('choose a provider and model from the local route config');
  return { role, field, value: { provider, model } };
}
export function readRoleSettings(config) {
  let saved; try { saved = JSON.parse(readFileSync(roleSettingsFile(), 'utf8')); } catch { return {}; }
  const out = {};
  for (const role of ROLES) {
    const row = saved?.[role]; if (!row || typeof row !== 'object') continue;
    // A removed local pick must remain a visible hold, never silently revert to Auto.
    if (row.pick === 'auto') out[role] = 'auto';
    else if (typeof row.pick === 'string' && /^[\w.-]+\/[\w./:-]+$/.test(row.pick)) {
      const slash = row.pick.indexOf('/');
      out[role] = { provider: row.pick.slice(0, slash), model: row.pick.slice(slash + 1), fallbackToAuto: row.fallbackToAuto === true };
    }
  }
  return out;
}
export function setRoleSetting(config, key, raw) {
  const { role, field, value } = validateRoleSetting(config, key, raw);
  const roles = { ...config.roles, ...readRoleSettings(config) }, current = rolePick({ ...config, roles }, role);
  if (field === 'pick') roles[role] = value === 'auto' ? 'auto' : { ...value, fallbackToAuto: current !== 'auto' && current?.fallbackToAuto === true };
  else {
    if (!current || current === 'auto') throw new Error('choose a fixed provider before changing its fallback');
    // Revalidate the pair before changing a saved override.
    validateRoleSetting(config, `route.roles.${role}.pick`, `${current.provider}/${current.model}`);
    roles[role] = { provider: current.provider, model: current.model, fallbackToAuto: value };
  }
  const saved = Object.fromEntries(ROLES.filter((r) => roles[r] !== undefined).map((r) => [r, { pick: roles[r] === 'auto' ? 'auto' : `${roles[r].provider}/${roles[r].model}`, fallbackToAuto: roles[r]?.fallbackToAuto === true }]));
  mkdirSync(folder(), { recursive: true });
  const file = roleSettingsFile(), tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(saved, null, 2)); renameSync(tmp, file);
  return `${role}: ${field === 'pick' ? raw : `fallback ${raw}`}`;
}
export function resetRoleSettings() {
  const f = roleSettingsFile(); if (!existsSync(f)) return;
  copyFileSync(f, `${f}.bak-${Date.now()}`); writeFileSync(f, '{}\n');
}
