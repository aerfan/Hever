// Issue sync demo data (made-up storefront issues). Pressing Sync now "runs" for 8 seconds, then shows a fresh result.
const SYNC_ITEMS = () => [
  { id: "storefront:402", repo: "storefront", issue: 402, title: "Invoices: show the tax line per country", url: "https://example.com/issues/402", his: true, verdict: "answered", why: "Spec 77 was answered: the tax line shows for every country.", evidence: { ref: "77", url: "https://example.com/specs/77", label: "Spec 77" }, action: "done", actionNote: "took Blocked off and commented" },
  { id: "storefront:415", repo: "storefront", issue: 415, title: "Release: rotate the payment provider keys", url: "https://example.com/issues/415", his: false, verdict: "answered", why: "The provider replied: the new key set is live.", evidence: { ref: "431", url: "https://example.com/issues/431", label: "issue 431" }, action: "proposed", actionNote: "Waiting for your Okay.", comment: "Issue 431 is closed: the provider confirmed the new key set is live. This can go ahead now. @dana" },
  { id: "storefront:377", repo: "storefront", issue: 377, title: "Checkout: remove the old coupon field", url: "https://example.com/issues/377", his: true, verdict: "done", why: "PR 1102 removed the field and every page that read it.", evidence: { ref: "1102", url: "https://example.com/pull/1102", label: "PR 1102" }, action: "close-proposed", actionNote: "Waiting for your Okay to close it." },
  { id: "storefront:421", repo: "storefront", issue: 421, title: "Cart: show saved-for-later items", url: "https://example.com/issues/421", his: false, verdict: "done", why: "PR 1160 already shows them on the cart page.", evidence: { ref: "1160", url: "https://example.com/pull/1160", label: "PR 1160" }, action: "done", actionNote: "commented" },
  { id: "storefront:433", repo: "storefront", issue: 433, title: "Footer: update the copyright year", url: "https://example.com/issues/433", his: true, verdict: "docchanged", why: "The docs line now says the year comes from the build date.", evidence: { ref: "9c1d2e4", url: null, label: "docs 9c1d2e4" }, action: "proposed", actionNote: "Waiting for your Okay.", comment: null, kind: "plain", newText: "## What to fix\n\nThe footer year comes from the build date (docs 9c1d2e4, footer.md L12: \"The year is read from the build date\").\n\n## Done when\n\nThe footer shows the build year and no typed number is left.\n\nUpdated to docs 9c1d2e4 on 7 Dec: the year now comes from the build date." },
  { id: "storefront:440", repo: "storefront", issue: 440, title: "Search: show the seller rating on result cards", url: "https://example.com/issues/440", his: true, verdict: "docchanged", why: "The docs line now hides ratings under five reviews, so the ask changed.", evidence: { ref: "9c1d2e4", url: null, label: "docs 9c1d2e4" }, action: "done", actionNote: "updated, needs your look", kind: "look" },
  { id: "storefront:447", repo: "storefront", issue: 447, title: "Orders: show the refund line", url: "https://example.com/issues/447", his: true, verdict: "docchanged", why: "Spec 91 now says the refund line shows for paid orders only; that answers what it waited on.", evidence: { ref: "91", url: "https://example.com/specs/91", label: "Spec 91" }, action: "done", actionNote: "updated and unblocked", kind: "unblocked" },
];
export const syncInit = () => ({ status: "done", startedAt: new Date(Date.now() - 6 * 3600e3).toISOString(), finishedAt: new Date(Date.now() - 6 * 3600e3 + 9 * 60e3).toISOString(), docsSha: "a41c9e2", devSha: "5be07d3c1", items: SYNC_ITEMS(), counts: { checked: 38, answered: 2, done: 2, docchanged: 3 }, line: "38 checked · 2 answered · 2 already done · 3 doc changed", running: null });
export function syncView(S, hhmm) {
  const now = Date.now();
  if (S.running && now > S.running.until) {
    // A finished run gives a fresh result, but a proposal the user already applied stays applied (it must not come back).
    const fresh = syncInit(), old = new Map(S.items.map((i) => [i.id, i]));
    fresh.items = fresh.items.map((i) => (i.action === "proposed" && old.get(i.id)?.action === "done" ? old.get(i.id) : i));
    Object.assign(S, fresh, { startedAt: new Date(S.running.at).toISOString(), finishedAt: new Date(now).toISOString() });
    S.running = null;
  }
  const run = !!S.running;
  return { on: true, post: false, rewrite: true, at: "07:30", status: run ? "running" : S.status, phase: run ? (now - S.running.at < 4000 ? "reading your open issues" : "judging 5 issues") : "", startedAt: S.startedAt, finishedAt: S.finishedAt, dry: false, line: S.line, error: null, docsSha: S.docsSha, devSha: S.devSha, counts: S.counts, previous: run ? { status: "done", finishedAt: S.finishedAt, line: S.line } : null, items: S.items.map((i) => ({ ...i })) };
}
export function syncAct(S, verb, args) {
  if (verb === "sync") {
    if (S.running) return { ok: true, output: "A sync is already running; the card shows how far it is. (demo)" };
    S.running = { at: Date.now(), until: Date.now() + 8000 };
    return { ok: true, output: "Started the sync. It usually takes 5 to 15 minutes; the card shows each step. (demo)" };
  }
  const [repo, n] = String(args[0]).split(":"), it = S.items.find((i) => i.repo === repo && i.issue === Number(n));
  if (!it || it.action !== "proposed") return { ok: false, output: `Nothing proposed for ${args[0]}. (demo)` };
  it.action = "done"; it.actionNote = it.kind === "plain" ? "updated" : it.verdict === "answered" && it.his ? "took Blocked off and commented" : "commented"; it.newText = null;
  return { ok: true, output: `Done on ${args[0]}: ${it.actionNote}. (demo)` };
}
