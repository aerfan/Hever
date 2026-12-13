// Merge optional local meter files without changing the age of any reading.
import { cachedAutoUsage } from './auto.mjs';
import { readFileSync } from 'node:fs';
import { providersFor } from './providers.mjs';

export function readProviderUsage(config, usage = {}) {
  const providers = {};
  for (const p of providersFor(config)) {
    let value = p.meter === 'claude' ? usage?.accounts?.[p.id] ?? usage?.providers?.[p.id] : usage?.providers?.[p.id] ?? usage?.accounts?.[p.id] ?? usage?.tools?.[p.id];
    if (p.meter?.kind === 'file') {
      try { value = JSON.parse(readFileSync(p.meter.path, 'utf8')); if (!value?.at) value = { error: 'meter file needs its reading time (at)' }; }
      catch { value = { error: 'meter file could not be read' }; }
    }
    if (value) providers[p.id] = { ...value, at: value.at ?? value.readAt ?? usage?.at };
  }
  cachedAutoUsage(config, providers);
  return { ...usage, providers };
}
