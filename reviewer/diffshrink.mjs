const fmt = (n) => n.toLocaleString("en-US");
const gap = (n) => `[… ${fmt(n)} unchanged characters …]`;

function common(a, b) {
  let p = 0;
  const lim = Math.min(a.length, b.length);
  while (p < lim && a[p] === b[p]) p++;
  let s = 0;
  while (s < lim - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return [p, s];
}

function trimPair(a, b, keep) {
  const [p, s] = common(a, b);
  const cut = (t) => {
    const head = Math.max(0, p - keep), tail = Math.max(0, s - keep);
    const mid = t.slice(head, t.length - tail);
    return (head ? gap(head) : "") + mid + (tail ? gap(tail) : "");
  };
  return [cut(a), cut(b)];
}

function trimOne(t, max) {
  if (t.length <= max) return t;
  const head = Math.floor(max * 0.75), tail = max - head;
  return t.slice(0, head) + `[… ${fmt(t.length - head - tail)} more characters …]` + t.slice(t.length - tail);
}

export function shrinkLongLines(diff, { maxLine = 4000, keep = 400 } = {}) {
  const lines = String(diff).split("\n");
  if (!lines.some((l) => l.length > maxLine)) return diff;
  const out = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].startsWith("-") || lines[i].startsWith("--- ")) {
      const l = lines[i];
      out.push(l.length > maxLine ? l[0] + trimOne(l.slice(1), maxLine) : l);
      i++;
      continue;
    }
    const minus = [];
    while (i < lines.length && lines[i].startsWith("-") && !lines[i].startsWith("--- ")) minus.push(lines[i++].slice(1));
    const plus = [];
    while (i < lines.length && lines[i].startsWith("+") && !lines[i].startsWith("+++ ")) plus.push(lines[i++].slice(1));
    const a = [...minus], b = [...plus];
    for (let k = 0; k < Math.min(a.length, b.length); k++) {
      if (a[k].length > maxLine || b[k].length > maxLine) [a[k], b[k]] = trimPair(a[k], b[k], keep);
    }
    for (const t of a) out.push("-" + trimOne(t, maxLine));
    for (const t of b) out.push("+" + trimOne(t, maxLine));
  }
  return out.join("\n");
}
