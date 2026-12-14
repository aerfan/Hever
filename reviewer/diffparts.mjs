const fileOf = (block) => /^\+\+\+ b\/(.+)$/m.exec(block)?.[1] ?? /^diff --git a\/(\S+) b\/(\S+)/.exec(block)?.[2] ?? /^--- a\/(.+)$/m.exec(block)?.[1] ?? "unknown";
const slug = (path) => String(path).split("/").pop().replace(/[^\w.-]+/g, "_").slice(0, 60) || "file";

export function wrapLongLines(text, maxLine = 2000) {
  return String(text).split("\n").flatMap((l) => {
    if (l.length <= maxLine || /^(diff --git|@@|\+\+\+ |--- |index )/.test(l)) return [l];
    const mark = /^[+\- ]/.test(l) ? l[0] : "", body = mark ? l.slice(1) : l, out = [];
    for (let i = 0; i < body.length; i += maxLine) out.push(i ? `${mark}↪ ${body.slice(i, i + maxLine)}` : `${mark}${body.slice(i, i + maxLine)}`);
    return out;
  }).join("\n");
}

export function splitDiff(diff, { maxLine = 2000, maxChars = 60_000 } = {}) {
  const blocks = String(diff).split(/^(?=diff --git )/m).filter((b) => b.trim());
  const parts = [];
  blocks.forEach((block, i) => {
    const file = fileOf(block), lines = wrapLongLines(block, maxLine).split("\n"), chunks = [[]];
    let size = 0;
    for (const l of lines) {
      if (size + l.length + 1 > maxChars && chunks.at(-1).length) { chunks.push([]); size = 0; }
      chunks.at(-1).push(l); size += l.length + 1;
    }
    chunks.forEach((c, k) => parts.push({ name: `${String(i + 1).padStart(3, "0")}-${slug(file)}${chunks.length > 1 ? `-part${k + 1}` : ""}.patch`, file, part: k + 1, of: chunks.length, text: c.join("\n"), lines: c.length }));
  });
  return parts;
}

export function partsIndex(parts) {
  return ["Each changed file's diff, in order. Long lines are split, and a line that starts with ↪ continues the line above.", "",
    ...parts.map((p) => `${p.name}  ${p.file}${p.of > 1 ? ` (part ${p.part} of ${p.of})` : ""}, ${p.lines} lines`)].join("\n") + "\n";
}
