// Local controllers pass facts. No model output is interpreted as an action.
export function nextChecker({priority, phase, author, previous, candidates, tried, hasNewContext}) {
  if (!priority || tried || !hasNewContext || phase !== "held: Independent review found missing evidence") return null;
  if (!author || !previous || !Array.isArray(candidates) || !candidates.includes(previous) || !candidates.includes(author)) return null;
  const used = [author, previous].map(name => name.split(" ").at(-1).toLowerCase());
  return candidates.find(name => /^[\w.-]+ [\w.-]+$/.test(name) && !used.includes(name.split(" ")[1].toLowerCase())) ?? null;
}

export function reviewMessage({phase, next, notes, concerns, author, checker, checks=[], verdict, retry, paused, baseRetry}) {
  const held = phase?.startsWith("held:");
  const detail = [];
  if (author) detail.push("Draft by " + author);
  if (checker) detail.push("Checked by " + checker);
  if (verdict) detail.push("Second opinion: " + verdict);
  if (checks.length) detail.push("Still needed: " + checks.join(", "));
  const count = Number.isInteger(notes) ? " · " + notes + (notes === 1 ? " note" : " notes") : "";
  const draft = (concerns ? "Changes suggested" : "Draft saved") + count + ". ";
  const card = (label, why) => ({label, why, detail, blocked:label === "Checks needed"});
  if (phase === "posted") return card("Posted","Review confirmed on GitHub.");
  if (phase === "publishing" || /readback|publication status/i.test(phase ?? ""))
    return card("Confirming","Checking whether the review was posted.");
  if (paused) return card("Paused","Reviews are paused.");
  if (baseRetry) return card("Queued","Pitwall will recheck the target branch.");
  if (next) return card("Queued",draft + "Next check: " + next + ". Nothing posted.");
  if (held) {
    const reason = phase.slice(6).trim();
    const why = /missing evidence/.test(reason) ? "Required checks are incomplete."
      : /disagree|further verification/.test(reason) ? "The reviewers disagree."
      : /base|snapshot|diff changed/i.test(reason) ? "The code changed. A fresh review is needed."
      : /CI pending/.test(reason) ? "GitHub checks are pending or failed."
      : /model returned/.test(reason) ? "No other model completed the check."
      : "The review could not finish.";
    if (!/missing evidence/.test(reason)) detail.push("Reason: " + reason);
    return card("Checks needed",draft + why + " Nothing posted.");
  }
  return card("Queued",draft + "Waiting for another reviewer." + (retry ? " " + retry : ""));
}
