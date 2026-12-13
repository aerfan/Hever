// Aggregate the review-base card without turning historical failed attempts into current alerts.
// The brain supplies its latest base status and the last matching step's short diagnostic.
export function observeBase({ base, docker, failureLog = "", repeats = [] } = {}) {
  const status = base?.status ?? "unknown";
  const ordinary = repeats.filter((r) => r.part !== "base");
  if (status === "ready" || status === "building") return { status, notice: null, activeRepeats: ordinary };
  if (status !== "failing") return { status, notice: null, activeRepeats: repeats };
  const step = String(base?.line ?? "");
  const missingEngine = /FAILED build-backend/i.test(step) && (
    /failed to connect to the docker API[^\n]*(?:dockerDesktopLinuxEngine|docker\.sock)[^\n]*(?:cannot find|no such file|connection refused)/i.test(failureLog) ||
    /cannot connect to the docker daemon at [^\n]*docker\.sock/i.test(failureLog)
  );
  if (docker === "DOWN" && missingEngine) return { status, notice: null, activeRepeats: ordinary };
  const retry = /next try (\d{1,2}:\d{2}(?::\d{2})?(?: [A-Z]{2,5})?)(?:\.|\s|$)/.exec(step)?.[1] ?? null;
  if (docker === "up" && missingEngine && base.state === "on" && retry) {
    return { status: "recovering", notice: { owner: "auto", retry }, activeRepeats: ordinary };
  }
  const times = Math.max(1, ...repeats.filter((r) => r.part === "base").map((r) => Number(r.n) || 0));
  return { status, notice: { owner: "you", retry: base?.state === "on" ? retry : null, times }, activeRepeats: ordinary };
}
