// Optional local controller adapter. Return timings and fixed labels only.
import { openSync, closeSync, readSync, fstatSync } from "node:fs";
import { join } from "node:path";

function tail(file, limit) {
  let fd;
  try {
    fd = openSync(file, "r");
    const { size, mtimeMs } = fstatSync(fd);
    const buf = Buffer.alloc(Math.min(size, limit));
    const n = readSync(fd, buf, 0, buf.length, size - buf.length);
    const lines = buf.toString("utf8", 0, n).split("\n");
    if (size > limit) lines.shift();
    return { lines, mtimeMs };
  } catch { return { lines: [] }; }
  finally { if (fd != null) closeSync(fd); }
}

function parse(line) { try { return JSON.parse(line); } catch { return null; } }

export function baseline(lines, repo) {
  const times = [];
  for (let i = lines.length - 1; i >= 0 && times.length < 30; i--) {
    const r = parse(lines[i]);
    if (r?.ok === true && r.pr?.split?.(" ")[0] === repo &&
        Number.isFinite(r.totalMin) && r.totalMin > 0) times.push(r.totalMin);
  }
  if (times.length < 5) return {};
  times.sort((a,b) => a-b);
  const mid = Math.floor(times.length / 2);
  return { samples: times.length, typicalMin: (times[mid] + times[Math.floor((times.length-1)/2)]) / 2 };
}

export function lastStep(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const event = parse(lines[i]);
    if (event?.type !== "assistant" || !Array.isArray(event.message?.content)) continue;
    for (const tool of event.message.content.slice().reverse()) {
      if (tool?.type !== "tool_use") continue;
      const cmd = tool.name === "Bash" ? String(tool.input?.command ?? "") : "";
      if (/\b(post|record)\.mjs\b/.test(cmd)) return "Review submission";
      if (/\b(vitest|jest|tsc|typecheck|test)\b/.test(cmd)) return "Tests";
      if (/^mcp__pencil/.test(tool.name) || /\b(shoot|compare)\.mjs\b/.test(cmd)) return "Design check";
      if (tool.name === "Agent" || /\bask\.mjs\b/.test(cmd)) return "Second opinion";
      if (/\bready\.mjs\b/.test(cmd)) return "Setup";
      if (["Read","Grep","Glob"].includes(tool.name)) return "File inspection";
      return "Tool activity";
    }
  }
}

// Call once per dashboard refresh. Keys use the controller's own repository alias.
export function reviewProgress(dir, now = Date.now()) {
  let history, logs;
  return (name, run, draft, updateAt) => {
    if (!(run || draft) || !/^[\w.-]+ [1-9]\d*$/.test(name)) return;
    const repo = name.split(" ")[0];
    logs ??= tail(join(dir, "watcher.log"), 131072).lines.reverse();
    const marker = run ? "review started for " + name + " in " :
      draft.provider === "Independent checker" ? "Independent review of " + name + " in " :
      "Codex drafts " + name + " in ";
    const start = logs.find(l => l.includes(marker));
    const logged = Date.parse(start?.split(" ")[0]);
    const time = run ? Date.parse(run.startedAt) : logged;
    if (!Number.isFinite(time) || time > now) return;
    const result = { startedAt: new Date(time).toISOString(), elapsedSec: Math.floor((now - time)/1000) };
    let last = updateAt;
    if (run) {
      history ??= tail(join(dir, "timings.jsonl"), 262144).lines;
      Object.assign(result, baseline(history, repo));
      const file = start?.trim().match(/(?:^|[\\/])(run-[\w.-]+\.log)$/)?.[1];
      if (file?.endsWith("-" + name.replace(" ", "-") + ".log") && Math.abs(time - logged) < 120000) {
        const log = tail(join(dir, "runs", file), 65536);
        last = log.mtimeMs;
        result.lastStep = lastStep(log.lines);
      }
    }
    if (Number.isFinite(last) && last >= time && last <= now) result.quietSec = Math.floor((now-last)/1000);
    return result;
  };
}

// Milestones reflect completed phases, not elapsed time. A recovery attempt
// stays in the independent assessment phase until the checker accepts it.
export function verificationSteps(phase) {
  const completed = {independent:0, evidence:0, rechecking:0, comparison:1, validating:2, publishing:3};
  if (Object.hasOwn(completed, phase)) return {completed:completed[phase], total:4};
  return {};
}
