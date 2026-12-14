// The pure parts of brains/both.mjs: which part gets a verb, and how two states merge. No files, no processes.

// ---- which part gets which verb ------------------------------------------------------------------------------------------
const ROUTES = { build: "builder", note: "builder", approve: "builder", reply: "builder", "collect-add": "builder", tell: "builder", untell: "builder", "hold-merge": "builder", "hold-keep": "builder", review: "reviewer", "review-stop": "reviewer", "pr-states": "reviewer" };
const PART_NAMES = { builder: "builder", reviews: "reviewer" }; // the panel's part name -> the brain that owns it
const ORDER_PARTS = { build: "builder", review: "reviewer" };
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
    if (part === "all") return [{ name: "builder", args: [verb, "all"] }, { name: "reviewer", args: [verb, "all"] }];
    if (Object.hasOwn(PART_NAMES, String(part))) return [{ name: PART_NAMES[part], args: [verb, part] }];
    return { error: `this brain has the parts "builder" and "reviews" (or "all"), not "${part}"` };
  }
  if (verb === "set") {
    if (/^route\.roles\.(builder|reviewer|quick|live)\.(pick|fallbackToAuto)$/.test(args[0] ?? '')) return [{ name: 'builder', args: ['set', ...args] }];
    const m = /^(?:rule\.)?(builder|reviewer)\./.exec(args[0] ?? "");
    return m ? [{ name: m[1], args: ["set", ...args] }] : { error: `${args[0]} is not a setting of this brain (rule.builder.* or rule.reviewer.*)` };
  }
  if (verb === "defaults") return [{ name: "builder", args: ["defaults"] }, { name: "reviewer", args: ["defaults"] }];
  if (verb === "order") {
    if (!Object.hasOwn(ORDER_PARTS, String(args[0]))) return { error: args[0] === undefined ? `order needs "build" or "review" first` : `order needs "build" or "review" first, not "${oneLine(args[0])}"` };
    if (args.length !== 2 || !ORDER_LIST.test(args[1])) return { error: `order ${args[0]} needs one list: none, or up to 50 numbers separated by commas${args.length > 1 ? `, not "${oneLine(args.slice(1).join(" "))}"` : ""}` };
    return [{ name: ORDER_PARTS[args[0]], args: ["order", ...args] }];
  }
  if (verb === "log") {
    const [kind, id = ""] = args;
    const got = args.length > 1 ? `, not "${oneLine(args.slice(1).join(" "))}"` : "";
    if (kind === "review") return args.length === 2 && /^\d{1,6}$/.test(id) ? { log: "review", n: String(Number(id)) } : { error: `log review needs one PR number, digits only (up to 6)${got}` };
    if (kind === "builder") return args.length <= 2 && /^[\w.-]{0,80}$/.test(id) && !id.includes("..") && !id.startsWith("-") ? { log: "builder", args: ["builder", id] } : { error: `log builder takes one plain name (letters, digits, dot, dash, underscore; no dash first)${got}` };
    return { error: kind === undefined ? `log needs a kind: "review" or "builder"` : `this brain shows the "review" and "builder" logs, not "${oneLine(kind)}"` };
  }
  if (Object.hasOwn(ROUTES, String(verb))) return [{ name: ROUTES[verb], args: [verb, ...args] }];
  if (verb === "meter") return [{ name: "builder", args: ["meter"] }, { name: "reviewer", args: ["meter"] }];
  return { error: `${verb} is not supported by this brain` };
}

// ---- merging two states --------------------------------------------------------------------------------------------------
const isObj = (x) => x != null && typeof x === "object" && !Array.isArray(x);
const byTimeDesc = (a, b) => Date.parse(b.t ?? 0) - Date.parse(a.t ?? 0);

// Objects merge key by key, arrays join, anything else: the later part wins only when the earlier one has nothing.
function mergeValue(a, b) {
  if (a === undefined) return b;
  if (b === undefined) return a;
  if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
  if (isObj(a) && isObj(b)) { const o = { ...a }; for (const k of Object.keys(b)) o[k] = mergeValue(a[k], b[k]); return o; }
  return a ?? b;
}

export function mergeStates(b, r) {
  const out = {};
  for (const k of new Set([...Object.keys(b), ...Object.keys(r)])) out[k] = mergeValue(b[k], r[k]);
  // Both starter brains expose the same local route catalog; do not concatenate provider models.
  if (b.providerRouting || r.providerRouting) out.providerRouting = b.providerRouting ?? r.providerRouting;
  // needsYou: the same card from both (the shared GitHub-limit card) shows once, high severity first.
  const seen = new Set();
  out.needsYou = [...(b.needsYou ?? []), ...(r.needsYou ?? [])].filter((c) => !seen.has(c.text) && seen.add(c.text)).sort((x, y) => (y.severity === "high") - (x.severity === "high"));
  // accounts: both read the same usage meter, so one entry per account; what each part is doing is joined.
  const acc = new Map();
  for (const a of [...(b.accounts ?? []), ...(r.accounts ?? [])]) {
    const have = acc.get(a.key);
    acc.set(a.key, have ? { ...have, doingNow: [...(have.doingNow ?? []), ...(a.doingNow ?? [])] } : a);
  }
  if (acc.size) out.accounts = [...acc.values()]; else delete out.accounts;
  // rules: one catalog; values keep their full keys, so the two never clash.
  out.rules = { reset: !!(b.rules?.reset && r.rules?.reset), catalog: [...(b.rules?.catalog ?? []), ...(r.rules?.catalog ?? [])], values: { ...(b.rules?.values ?? {}), ...(r.rules?.values ?? {}) } };
  // history: the builder's builds, the reviewer's verdicts, and one activity list with both parts' lines.
  out.extra = { ...(b.extra ?? {}), ...(r.extra ?? {}), activity: [...(b.extra?.activity ?? []), ...(r.extra?.activity ?? [])].sort(byTimeDesc) };
  return out;
}
