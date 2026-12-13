// Local controllers supply trusted tier lists. This module never invokes a model or publishes.
const id = /^[\w.-]+$/;
const oid = /^[a-f0-9]{40}$/;

export function pickWriter(choices, pin, fallback, down = {}, now = Date.now(), tool = "codex") {
  if (!Array.isArray(choices) || !Number.isFinite(now) || !down) return null;
  const available = choices.filter(m => m?.tool === tool && typeof m.model === "string" &&
    id.test(m.model) && ![tool + ":*", tool + ":" + m.model].some(key => {
      const entry = down[key];
      return entry != null && !(Date.parse(entry.until) <= now);
    }));
  const fixed = available.find(m => m.model === pin);
  if (pin != null && !fixed && fallback !== true) return null;
  return fixed ?? available[0] ?? null;
}

export function writerPreference(rolePick, fallbackToAuto) {
  const fixedModel = rolePick?.startsWith("codex/") ? rolePick.slice(6) : null;
  return { fixedModel, autoFallback: fallbackToAuto === true };
}

export function reviewTier(triage) {
  return ["screens", "design", "critical"].includes(triage?.lane) ||
    triage?.codex?.effort === "xhigh" ? "max" : "strong";
}

// Do not force a lower effort than the tier's local model configuration.
export function draftArgs(tier) {
  if (!["strong", "max"].includes(tier)) throw Error("Invalid review tier");
  return ["--tier", tier, "--mode", "read"];
}

export function reviewHeadline(list, paused, tiers) {
  const names = pool => Array.isArray(pool) ? pool.filter(m => m?.tool === "codex" &&
    typeof m.model === "string" && id.test(m.model)).map(m => m.model) : [];
  const strong = names(tiers?.strong), max = names(tiers?.max);
  const preferences = strong.length > 1 && max.length
    ? " | Codex preferences: " + strong[0] + " / " + strong[1] + " for checks, " + max[0] + " for max effort" : "";
  const active = list.filter(x => x.status === "active").length;
  const held = list.filter(x => x.status !== "active" && (x.blocked ?? x.why?.includes("Held."))).length;
  return (paused ? "Reviews paused" : active + " running | " + (list.length - active - held) +
    " queued | " + held + " held") + preferences;
}

// The PR API can report an ancestor of the branch tip. Only accept the same
// three-dot diff against the verified live tip. Never retarget a changed head.
export function verifySnapshot({ head, checkout, clean, branch, recorded, pinned }, git) {
  if (![head, checkout, recorded].every(s => typeof s === "string" && oid.test(s)) ||
      head !== checkout || clean !== true || typeof branch !== "string" ||
      !/^[\w][\w./-]*$/.test(branch) || branch.includes("..")) throw Error("Invalid review snapshot");
  const ref = "refs/heads/" + branch;
  const live = git("ls-remote", "--exit-code", "origin", ref).trim().split("\t");
  const base = git("rev-parse", "--verify", "refs/remotes/origin/" + branch).trim();
  if (live.length !== 2 || live[1] !== ref || live[0] !== base || !oid.test(base) ||
      (pinned != null && pinned !== base)) throw Error("Live base changed");
  if (recorded !== base) {
    // The adapter must throw for nonzero git exit codes, including a failed ancestry test.
    git("merge-base", "--is-ancestor", recorded, base);
    const before = git("merge-base", "--all", recorded, head).trim();
    const after = git("merge-base", "--all", base, head).trim();
    if (!oid.test(before) || before !== after) throw Error("Review diff changed");
  }
  return base;
}

// Only legacy base mismatches qualify for immediate revalidation. A fresh
// failure records a specific reason and follows normal retry limits.
export function recheckSnapshot(peer) {
  return peer?.phase === "held: Snapshot or base changed";
}

export function verificationProgress(peer, by = "") {
  const stages = {
    independent: "reading the PR", evidence: "collecting missing evidence", rechecking: "verifying new evidence", comparison: "comparing findings",
    validating: "checking publication rules", publishing: "submitting through Pitwall"
  };
  if (recheckSnapshot(peer)) return "Rechecking the live base and PR diff";
  if (!Object.hasOwn(stages, peer?.phase)) return "Preparing independent verification";
  return ["Independent verification" + (by ? " after " + by : ""), peer.checker,
    stages[peer.phase]].filter(Boolean).join(" · ");
}
