const ROUTES = { review: "reviewer", "review-stop": "reviewer", approve: "reviewer", "pr-states": "reviewer", "alert-dismiss": "reviewer", "alert-retry": "reviewer" };
const PART_NAMES = { reviews: "reviewer" };
const ORDER_PARTS = { review: "reviewer" };
const ORDER_LIST = /^(none|\d{1,6}(,\d{1,6}){0,49})$/;
const oneLine = (x) => String(x).replace(/\s+/g, " ").trim().slice(0, 60);

export function isReviewRun(name, n) {
  if (!/^\d{1,6}$/.test(String(n))) return false;
  return new RegExp(`^[\\w.-]+-${n}-[0-9a-f]{7}(?:-\\d{1,4})?$`).test(String(name));
}

export function newestReviewRun(runs, n) {
  const mine = runs.filter((r) => isReviewRun(r.name, n) && Number.isFinite(r.t));
  if (!mine.length) return null;
  return mine.reduce((a, b) => (b.t > a.t || (b.t === a.t && b.name > a.name) ? b : a)).name;
}

export function route(verb, args) {
  if (["pause", "resume", "stop"].includes(verb)) {
    const part = args[0];
    if (part === "all") return [{ name: "reviewer", args: [verb, "all"] }];
    if (Object.hasOwn(PART_NAMES, String(part))) return [{ name: PART_NAMES[part], args: [verb, part] }];
    return { error: `this brain has the part "reviews" (or "all"), not "${part}"` };
  }
  if (verb === "set") {
    if (/^route\.roles\.(reviewer|quick|live)\.(pick|fallbackToAuto)$/.test(args[0] ?? "")) return [{ name: "reviewer", args: ["set", ...args] }];
    return /^(?:rule\.)?reviewer\./.test(args[0] ?? "") ? [{ name: "reviewer", args: ["set", ...args] }] : { error: `${args[0]} is not a setting of this brain (rule.reviewer.*)` };
  }
  if (verb === "defaults") return [{ name: "reviewer", args: ["defaults"] }];
  if (verb === "order") {
    if (!Object.hasOwn(ORDER_PARTS, String(args[0]))) return { error: args[0] === undefined ? `order needs "review" first` : `order needs "review" first, not "${oneLine(args[0])}"` };
    if (args.length !== 2 || !ORDER_LIST.test(args[1])) return { error: `order ${args[0]} needs one list: none, or up to 50 numbers separated by commas${args.length > 1 ? `, not "${oneLine(args.slice(1).join(" "))}"` : ""}` };
    return [{ name: ORDER_PARTS[args[0]], args: ["order", ...args] }];
  }
  if (verb === "log") {
    const [kind, id = ""] = args;
    const got = args.length > 1 ? `, not "${oneLine(args.slice(1).join(" "))}"` : "";
    if (kind === "review") return args.length === 2 && /^\d{1,6}$/.test(id) ? { log: "review", n: String(Number(id)) } : { error: `log review needs one PR number, digits only (up to 6)${got}` };
    return { error: kind === undefined ? `log needs a kind: "review"` : `this brain shows the "review" log, not "${oneLine(kind)}"` };
  }
  if (Object.hasOwn(ROUTES, String(verb))) return [{ name: ROUTES[verb], args: [verb, ...args] }];
  if (verb === "meter") return [{ name: "reviewer", args: ["meter"] }];
  return { error: `${verb} is not supported by this brain` };
}

const byTimeDesc = (a, b) => Date.parse(b.t ?? 0) - Date.parse(a.t ?? 0);

export function tidyState(r) {
  const out = { ...r };
  const seen = new Set();
  out.needsYou = [...(r.needsYou ?? [])].filter((c) => !seen.has(c.text) && seen.add(c.text)).sort((x, y) => (y.severity === "high") - (x.severity === "high"));
  out.rules = { reset: !!r.rules?.reset, catalog: [...(r.rules?.catalog ?? [])], values: { ...(r.rules?.values ?? {}) } };
  out.extra = { ...(r.extra ?? {}), activity: [...(r.extra?.activity ?? [])].sort(byTimeDesc) };
  return out;
}
