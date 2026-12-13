export function chooseBuildWork({ current, paused, light = false, local = false, canPickIssue, probe, nextIssue }) {
  if (current) {
    if (!paused) return current;
    let routed;
    try { routed = probe?.(current); } catch {}
    if (routed?.builder === "codex" && !routed.hold) return current;
  }
  return canPickIssue ? nextIssue({ codexOnly: !!(light || paused || local) }) ?? null : null;
}
