export function chooseBuildWork({ current, paused, light = false, local = false, canPickIssue, probe, nextIssue }) {
  if (current) {
    if (!paused) return current;
    let routed;
    try { routed = probe?.(current); } catch {}
    if (routed?.builder === "codex" && !routed.hold) return current;
  }
  return canPickIssue ? nextIssue({ codexOnly: !!(light || paused || local) }) ?? null : null;
}

// Only narrow, non-visual work can opt out of the default frontend tool requirement.
export function buildLane({title = "", labels = []}) {
  const names = labels.map(l => typeof l === "string" ? l : l.name);
  const front = names.includes("Frontend") || /\[FE\]/i.test(title);
  if (names.some(n => /^(design|ui|ux|screens|visual)$/i.test(n)) ||
      /\b(design|screens?|screenshot\w*|ui|ux|layout|responsive|visual|pixel\w*|spacing|color|font|pencil|figma|breakpoint|css|modal|popup|alignment|width|height|styling|redesign)\b/i.test(title)) return "screens";
  const critical = names.some(n => /^(Payment|Billing|Login) Module$/i.test(n)) ||
    /migration|payout|refund|\b(fees?|price|currency|permissions?|login|auth|session|payment|billing|money|security|credentials?)\b/i.test(title);
  if (front) {
    if (critical) return "screens";
    if (/\b(unit tests?|lint(?:-off)?|typecheck|test coverage|mock(?:s|ing)?|flaky|specs? fail\w*|dead code|code comments|refactor(?:ing)?|imports?|polling cost)\b/i.test(title)) return "light";
    if (/\b(typo|spelling|misspell\w*|copy only|date format|abbreviation)\b|\bwrite[s]? ["“][^"”]+["”] for \w+/i.test(title)) return "words";
    return "screens";
  }
  if (critical) return "critical";
  return names.includes("Backend") || /^\s*\[(?:BE|BACKEND)\]/i.test(title) ? "light" : null;
}

const LANE_RANK = { words: 0, light: 1, screens: 3, critical: 4 };
export function buildScore({ title = "", labels = [], body = "" }) {
  const names = labels.map((l) => typeof l === "string" ? l : l.name);
  const lane = buildLane({ title, labels });
  const files = new Set(String(body).match(/[\w./-]+\.(?:md|mjs|js|ts|tsx|json|ya?ml|sql|py|css|html)\b/gi) ?? []).size;
  return (LANE_RANK[lane] ?? 2) * 2
    + names.filter((n) => / Module$/i.test(n)).length
    + (names.some((n) => /^(high|critical|urgent|blocker)$/i.test(n)) ? 2 : 0)
    + Math.min(3, Math.floor(String(body).length / 1500))
    + Math.min(3, Math.floor(files / 3));
}
export const sizeOfScore = (s) => s <= 6 ? "small" : s <= 10 ? "medium" : "large";

export function preferPeer(kind, lane, fiveHour, estimated, threshold = 0.8) {
  return ["build","fix","finish"].includes(kind) && ["words","light"].includes(lane)
    && Number.isFinite(fiveHour) && Number.isFinite(estimated) && fiveHour + estimated >= threshold;
}

export function queueTiming({lane, held, local, full, reset, now = Date.now()}) {
  const time = reset > now ? " Next quota reset " + new Date(reset).toISOString().slice(11,16) + " UTC." : " Rechecked on the next scan.";
  if (held && lane === "screens") return "Waiting for a provider with the design tool. Visual requirements need verification." + time;
  if (local && full) return "Local work queue full. Waiting for required review." + time;
  if (held) return "Waiting for an eligible provider with capacity." + time;
  if (local) return "Eligible for local preparation. Required review before publication." + time;
  return null;
}
