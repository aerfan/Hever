# core: provider routing and usage

The shared router picks a provider and model for a job, using its required tools, model tier and available capacity. Claude accounts and capable local CLIs such as Codex compete per job. The example OpenRouter entry is restricted to [short, non-sensitive tasks](#short-tasks-and-local-decisions).

- `providers.mjs` reads local provider definitions and prepares safe runner arguments.
- `meter.mjs` reads Claude subscription usage; other providers can use a local meter file or report unknown room.
- `route.mjs` chooses a provider and model, or explains why the job must wait.
- `provider-settings.mjs` validates the role choices saved from the panel.

Any brain can use these modules. Set `"router": true` in the starter builder or reviewer to use them.

## Configure providers locally

Copy [`route.config.example.json`](route.config.example.json) to `route.config.json`, or set `PITWALL_ROUTE_CONFIG` to your own file. The example's model names, tiers, tools and commands are configuration examples, not a claim that those models are available on your account. Keep only providers you have installed and signed in to; replace the CLI paths and check their permissions before enabling routing.

Each entry in `providers` has:

| Field | Meaning |
| --- | --- |
| `id`, `label` | A unique ID using letters, digits, dash, underscore or dot; a readable name for the panel. |
| `kind` | `claude` for the Claude runner, or `cli` for a local command. |
| `models` | Objects with `id`, an editable `tier` from 1 to 4, and optional `kinds` to limit which job kinds that model can take. Model IDs may contain `/` and `:`. |
| `tools` | The capabilities available to this provider, such as `read`, `edit`, `shell` or `pen`. These declarations do not install or grant tools. |
| `meter` | `"claude"`, `"unknown"`, or `{ "kind": "file", "path": "/path/to/usage.json" }`. A CLI without a meter has unknown room. |
| `configDir`, `tokenEnv` | For Claude: the login folder, and optionally the name of an environment variable holding `CLAUDE_CODE_OAUTH_TOKEN`. Never put the token itself in this file. |
| `command`, `input`, `timeoutSeconds` | For a CLI: an argument array, `"stdin"` or `"file"` input, and a run timeout. See [CLI execution](#cli-execution). |
| `checkedBy` | Optional. A provider ID, or a list of them, that must check this provider's work before it is pushed. See [Checked providers](#checked-providers). |
| `jobCost` | Optional, used by the [provider engine](#provider-engine-optional). The share (0 to 1) of this provider's tightest window that one small job of a kind uses, for example `{ "build": 0.03, "fix": 0.01 }`. |

A model may also carry `capability`, how well it does each kind of work from 0 to 10, for example `{ "words": 8, "light": 9, "critical": 9 }`. It is used only when `engine` is set.

Tiers describe the capability you need, not a fixed ranking of companies. Set them for the models you actually use. Optional model `kinds` narrow eligibility; a provider's name does not reserve a role for it.

## Who does what

Every role defaults to Auto:

```json
"roles": { "builder": "auto", "reviewer": "auto", "quick": "auto", "live": "auto" }
```

You can instead fix a role to a locally configured pair:

```json
"roles": {
  "builder": { "provider": "codex", "model": "gpt-6.1-sol", "fallbackToAuto": false },
  "reviewer": "auto", "quick": "auto", "live": "auto"
}
```

A fixed role uses the model you chose regardless of Auto's tier table, but waits if it lacks room, required tools or kind/size eligibility. `fallbackToAuto` is off by default; turn it on only if you want Auto to choose another eligible pair when the fixed pick cannot run. Settings > Who does what offers the same choices, with the fallback switch visible only for a fixed pick. Overview summarizes the roles. A role applies only to jobs the brain routes; choosing Live does not start an interactive session.

The panel selects from locally defined pairs. It cannot add providers, models, tools, executable paths, meter paths or commands. Role overrides are kept separately in `route-settings.json` in the Pitwall data folder and validated again when read.

## Short tasks and local decisions

The Quick preview uses synthetic check counts. Approval, merge readiness and folding a branch are local decisions, not model roles. The starter keeps its existing controls for those actions. A separately opted-in held-change job uses the Builder role, never Quick.

The example OpenRouter entry is for bounded legwork only. A CLI named `openrouter` has this restriction automatically; set `"legworkOnly": true` on aliases and similar services. Its tools must be empty, and it cannot perform or require a pre-push check. Even a fixed role cannot give it a build or a PR review.

A trusted brain may preflight one task:

```js
import { quickPrompt } from "./providers.mjs";
const job = { kind: "quick", task: "summarize-counts", source: "synthetic",
  counts: { passed: 4, failed: 2, pending: 1 } };
const prompt = quickPrompt(job);
```

The brain, not the model, must establish that the source is public or synthetic. The helper returns a single text prompt or `null`. It accepts only those three integer counts (0–9999 each), no extra fields, free text, identifiers or paths. The starter does not send it anywhere. The ordinary CLI runner refuses legwork-only providers: use only the validated string in a separately isolated read-only adapter with no checkout, tools or ambient credentials. Do not pass the original job, a diff or a prompt file. A summary is not a verdict or authorization.

## Requirements and Auto

`requirements` is a table by job kind, then size or lane; `"*"` matches the remaining kinds or sizes. Each entry has a desired `tier`, a minimum `floor` and `needs`, the tools the job requires:

```json
"requirements": {
  "build": { "light": { "tier": 3, "floor": 3, "needs": [] }, "critical": { "tier": 4, "floor": 4, "needs": [] } },
  "review": { "screens": { "tier": 4, "floor": 4, "needs": ["pen"] } },
  "quick": { "*": { "tier": 1, "floor": 1, "needs": [] } },
  "live": { "*": { "tier": 4, "floor": 4, "needs": [] } }
}
```

These examples include the default floors for light builds, critical builds, screen reviews, quick tasks and live work. Build, fix and finish share the default tier policy. Add tool requirements for your own workflow; declaring a tool on a provider means you have made it available to that runner.

Auto first excludes models that do not accept the job kind, providers missing required tools, and providers with no usable capacity. It chooses the lowest available tier meeting the desired tier, then prefers known room, suitable pacing and remaining capacity. Configuration order breaks ties. An unmetered provider has **unknown** room and ranks after a metered provider at the same tier.

If no provider meets the desired tier, Auto can step down only as far as the job's floor. When none fits, it waits and reports the earliest usable reset when known. It never raises a small job's tier merely to consume unused allowance. Required tools still apply to fixed picks and every fallback.

## Provider engine (optional)

Without `engine` in the route config, Auto works exactly as above. With it, Auto also asks how good each model is at this kind of work and how big the job is:

```json
"engine": { "minCapability": 8, "paceWeight": { "behind": 1.25, "on": 1, "fast": 0.6, "out": 0 }, "sizeRoom": { "small": 1, "medium": 2, "large": 4 }, "heavyTakesTop": true }
```

| Field | Default | Meaning |
| --- | --- | --- |
| `minCapability` | `0` | A model whose `capability` for the job's category is below this is skipped. A model with a `capability` map but no entry for the category counts as 0; a model with no map counts as `minCapability` (at least 1). |
| `paceWeight` | as above | Multiplies the capability by the provider's weekly pace: a provider that would leave room unused gets more work, one spending fast gets less, one at its goal none. |
| `sizeRoom` | as above | A job needs `jobCost[kind] x sizeRoom[scale]` of room left. No `jobCost`: no extra room is needed. |
| `jobScale` | build large; fix, finish, check and review medium; others small | A job's scale by kind. Text-only (`words`) jobs are always small. A job may set `scale` itself. |
| `heavyTakesTop` | `true` | Heavy work (critical, or large) takes each provider's top model: highest tier, then highest capability. |
| `defaultCategory` | `"light"` | The category of a job with no lane. |

The job's category is its lane (`words`, `light`, `screens`, `design`, `critical` or your own); a job may set `category` and `heavy` itself. Each provider offers one model: its top model for heavy work, otherwise its lowest tier that meets the job's tier, the most capable on a tie. Providers are then ranked by capability x pace weight. The tier floor and required tools still apply, and so do fixed picks. Each routed job carries `category`, `scale`, `heavy` and `candidates`: one plain line per provider with its score or why it could not take the job.

## Checked providers

A provider with `checkedBy` (for example a CLI whose work you want a Claude account to review) is chosen only when one of the named providers has room for the check after it. Its route carries `checkBy` with the checker's provider and model (its strongest model that fits). The starter builder then:

1. runs the checked provider with git told, through that job's own environment, to refuse every push (any remote, any URL; fetch still works) and a prompt line that says to commit only and end with outcome `committed`;
2. queues a check job for the checker, which starts before any new work, reads the diff and the first run's notes, fixes what it finds, and is the only one that pushes and opens the PR (`builder/prompts/check.md`);
3. records the original build, fix or finish as done when the check ends, with `checked` naming who did the first pass.

The push refusal guards against mistakes. It is not a sandbox: a program that clears its own environment, or a remote with its own `pushurl`, can still push. Add a pre-push hook that refuses when `PITWALL_NO_PUSH=1` if you need more.

The `rung` field remains for existing brain displays: a normal choice, pacing advice, a step down or a wait. Providers compete in the same selection; there is no separate draft-only provider rung.

## Usage and pacing

```sh
node core/meter.mjs --json [--force] [--config core/route.config.json]
node core/meter.mjs --show
```

For Claude subscription accounts the meter makes a small headless Haiku call with no tools or MCP servers, using the account's `CLAUDE_CONFIG_DIR`. Its rate-limit windows are cached in `usage.json` in the Pitwall data folder (`PITWALL_DATA`, otherwise the panel default) for 30 minutes. API-key logins do not provide subscription windows. Failed reads carry an error; expired logins also carry `loginExpired`.

A local file meter contains one reading:

```json
{ "at": "2026-12-11T12:00:00Z", "fiveHour": 0.31, "week": 0.52,
  "fiveResets": 1796994000000, "weekResets": 1797595200000 }
```

Usage values are fractions from 0 to 1, reset times are epoch milliseconds, and `at` is required. Your meter writes this file; Pitwall does not invent an allowance for a provider. Custom brains can also supply `usage.providers[providerId]`. A stale, failed or unreadable configured meter makes that provider unavailable. It is not silently treated as unmetered. Explicit `meter: "unknown"` allows routing with unknown room.

A routed builder with explicit providers remembers an actual quota rejection until one minute past the reported reset, even if the cached meter says there is room. The other providers remain eligible. A fixed pick still waits unless fallback is enabled, and a queued check waits for its named checker. A legacy pause without an account holds all Claude accounts, not the CLI peers. Manual pauses, GitHub limits and router-off behavior stay separate.

`caps` sets percentage limits (`fiveHour`, `week`, optional `byModel`), and `reserve` can preserve room on an account for your own sessions. `staleMinutes` limits reading age. Weekly pacing spreads remaining allowance toward a target at reset and can prefer a provider whose allowance would expire unused. It does not change the job's required tier or tools.

## CLI execution

`command` is a local argument list, for example `["node", "/path/to/agent.mjs", "--model", "{model}", "--prompt", "{promptFile}"]`. With `input: "file"`, a whole `{promptFile}` argument is required. `input: "stdin"` sends the prompt on standard input instead.

Only whole arguments are substituted: `{model}`, `{promptFile}`, `{cwd}`, `{runDir}`, `{outFile}` (the review answer file, `<runDir>/primary.md`), `{prompt}` (the prompt text itself, for a tool that takes it only as an argument), `{kind}`, `{size}` and `{provider}`. `--model={model}` stays literal. The runner resolves the provider from local config again, uses no shell, and enforces `timeoutSeconds` (default 5400, range 1–36000) plus the job's own cap. On Windows use a native executable or `node` with a CLI script; `.cmd` and `.bat` shims are refused, including when found through PATH.

The provider must implement the job's result contract and have the tools, credentials and folder access the job needs. Prompts describe unavailable tools without assuming every provider shares another provider's tools or skills. Declaring `tools` describes access you have configured; it does not install or enable tools or grant credentials. The builder's existing `allowedTools` and `claudeArgs` configure Claude execution.

For a Claude peer doing tool-dependent reviews, set local `reviewAllowedTools` to the actual allowed tool names and optionally `reviewMcpConfig` to a local MCP config path. The reviewer otherwise retains its read-only defaults. For example, a provider advertising `pen` needs the matching Pencil tool names in `reviewAllowedTools`; the router and runner refuse a screen review without this binding. These fields cannot be set from the panel and are omitted from its state.

## Router API

```sh
node core/route.mjs <kind> [size] [--json] [--config file] [--running N]
```

`route({ kind, size }, { usage, config, now, running })` is the pure selection function. `routeNow(job)` reads configured usage before selecting. Results include `provider`, `model`, `account`, `builder` (`"claude"` or `"cli"`), `rung`, `hold`, `why` and `waitUntil`. A held job may have no reset time when the problem is configuration or unknown availability; always show `why`.

```js
import { routeNow } from "../core/route.mjs";
const selected = await routeNow({ kind: "build", size: "light" });
if (selected.hold) {
  // Show selected.why and wait; do not start a runner.
} else {
  // Pass selected.provider and selected.model to your runner.
  // Resolve CLI arguments from local config, never from panel state.
}
```

`routingState()` returns a safe provider inventory and role choices for the panel, including representative Auto routes. See [the brain contract](../docs/state-schema.md) for the public state. `providerInvocation(config, route, { promptFile, runDir, cwd })` prepares `{ file, args, stdin, timeoutMs }` for a CLI runner. Commands, login folders and meter paths are never part of the public inventory.

## Existing configurations

Old `accounts`, string `models`, `first`, `ceiling`, `floor` and `noStepDown` remain readable. A Claude-only configuration with no new provider or role choices keeps its existing routing outcomes; you do not need to migrate just to update Pitwall. Its legacy no-reading behavior also remains: use the configured model and first account with rung 0. This exception is distinct from the unavailable configured-meter rule for peer routing.

An enabled `otherBuilder` is adapted to a tier 3 CLI provider, retaining its kind and size allow-lists. Its executable settings stay local. The old `when` field is deprecated: `always` migrates to a fixed Builder pick with Auto fallback when no role override exists; `claudeLow` joins ordinary Auto selection. Move it to `providers` to declare its models, tiers and tools directly, and use model `kinds` plus job `requirements` for eligibility. `draftTool` is deprecated; peer routing has no draft-only rung 4.

The starter builder and reviewer still support their own model settings with `router: false`. With routing enabled, they pass the chosen provider to the runner and retain their normal logs and results. A provider choice does not change the builder's merge rules or the reviewer's posting policy.

## Check

Run the core selftests listed in [the Check workflow](../.github/workflows/check.yml), including provider configuration, role settings and routing scenarios. They use local fixtures and made-up usage.
