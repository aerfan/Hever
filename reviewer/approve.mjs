import { readJson, writeJsonAtomic } from "./common.mjs";
import { MARK } from "./plan.mjs";

export const TARGET = /^([\w.-]+\/[\w.-]+)#([1-9]\d{0,8})@([a-f0-9]{40})$/;

export function approvePr({ target, repos, ghFn }) {
  const m = TARGET.exec(String(target ?? ""));
  if (!m || !repos.includes(m[1])) return { ok: false, text: "Choose a current PR row with its repository and commit." };
  const [, repo, n, head] = m, name = `PR #${n}`, endpoint = `repos/${repo}/pulls/${n}/reviews`;
  const pr = JSON.parse(ghFn(["pr", "view", n, "-R", repo, "--json", "headRefOid,state,isDraft,author"]));
  if (pr.state !== "OPEN") return { ok: false, text: `${name} is already ${String(pr.state).toLowerCase()}.` };
  if (pr.isDraft) return { ok: false, text: `${name} is a draft, so it cannot be approved yet.` };
  if (pr.headRefOid !== head) return { ok: false, moved: pr.headRefOid, text: `${name} has a newer commit, ${String(pr.headRefOid).slice(0, 7)}. Look at it, then approve again.` };
  const me = ghFn(["api", "user", "--jq", ".login"]).trim();
  if (!me) return { ok: false, text: "Could not read which GitHub account approves." };
  if (String(pr.author?.login ?? "").toLowerCase() === me.toLowerCase()) return { ok: false, text: `You opened ${name}, and GitHub does not let you approve your own PR.` };
  const mine = JSON.parse(ghFn(["api", `${endpoint}?per_page=100`, "--paginate", "--slurp"])).flat().filter((r) => r.user?.login === me && ["APPROVED", "CHANGES_REQUESTED"].includes(r.state));
  const last = mine.at(-1);
  if (last?.state === "APPROVED" && last.commit_id === head) return { ok: true, already: true, at: last.submitted_at ?? null, text: `${name} already has your approval for ${head.slice(0, 7)}.` };
  const r = JSON.parse(ghFn(["api", endpoint, "-f", "event=APPROVE", "-f", `commit_id=${head}`, "-f", `body=${MARK}`]));
  if (!r.id || r.state !== "APPROVED" || r.commit_id !== head) throw new Error("GitHub did not confirm the approval");
  return { ok: true, at: r.submitted_at ?? new Date().toISOString(), text: `${name} approved at ${head.slice(0, 7)}.` };
}

export function noteApproval({ file, target, at, moved }) {
  const m = TARGET.exec(String(target ?? "")), f = readJson(file, null), p = m && f?.prs?.[`${m[1]}#${m[2]}`];
  if (!p) return;
  if (moved) p.head = moved;
  if (at) p.myApprovals = [...new Set([...(p.myApprovals ?? []), at])];
  writeJsonAtomic(file, f);
}
