// Only server-side receipts count as published. A saved request is not proof.
export function reviewHistory(saved, lines, link) {
  const events = {APPROVED:"APPROVE", CHANGES_REQUESTED:"REQUEST_CHANGES", COMMENTED:"COMMENT"};
  const seen = new Set(), posted = [], heads = new Set();
  for (const line of lines) {
    let v;
    try { v = JSON.parse(line); } catch { continue; }
    if (!v || typeof v.repo !== "string" || !/^[\w-][\w.-]*$/.test(v.repo) ||
        !Number.isSafeInteger(v.n) || v.n < 1 || !/^[1-9]\d{0,19}$/.test(String(v.id)) ||
        typeof v.head !== "string" || !/^[a-f0-9]{40}$/.test(v.head) ||
        typeof v.t !== "string" || !Number.isFinite(Date.parse(v.t)) ||
        !Object.hasOwn(events,v.state) || seen.has(String(v.id))) continue;
    seen.add(String(v.id));
    heads.add([v.repo,v.n,v.head].join(":"));
    const url = link(v.repo,v.n);
    posted.push({repo:v.repo,n:v.n,event:events[v.state],t:v.t,posted:true,
      url:url ? url + "#pullrequestreview-" + v.id : null});
  }
  return [...posted,...saved.filter(v=>!heads.has([v.repo,v.n,v.head].join(":")))]
    .sort((a,b)=>Date.parse(b.t)-Date.parse(a.t));
}
