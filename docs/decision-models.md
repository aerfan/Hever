# Decision models: Kev and Jev, tried on Hever's small decisions

Checked on 9 December 2026. Result: **neither model is wired in.** Jev works and is cheap, but on Hever's real past
data it did not beat what Hever does today by enough to justify a network call in the loop.

## What they are

Both answer typed questions about a piece of text instead of writing prose: a yes/no probability (`noul`), one
option out of a list with a probability for each (`choice`), or a rating on ordered levels (`score`). Code reads the
number and acts; below a threshold it can fall back to a rule or a person.

| | Jev | Kev |
| - | - | - |
| Who | TypeSafe (hosted, closed weights) | Jared Palmer, open source |
| Licence | Commercial API | Apache-2.0 (adapter, head and Qwen base models) |
| Sizes | One model, `jev-1.14.0` (also `jev-1.13.0`) | 0.8B, 4B, 9B (Qwen3.5 base), 27B (Qwen3.8) |
| Access | TypeSafe API, or OpenRouter with an OpenRouter key | Run it yourself: local server, or your own Modal endpoint |
| Price | $0.042 per million input tokens, output free | Free weights; you pay for the GPU |
| API | `POST /v1/systemone` | The same API, so the TypeSafe SDK works against it |

Facts and where they come from:

- Jev's model ids, price, context limits (64k per request, 32k per question) and question types: TypeSafe's
  [Models page](https://docs.typesafe.ai/models.md). Jev 1.14 is from 14 October 2026
  ([changelog](https://docs.typesafe.ai/changelog.md)). TypeSafe says Jev is not trained on customer requests.
- Jev through OpenRouter: base URL `https://openrouter.ai/api`, path `/v1/systemone`, OpenRouter key as the bearer
  token, model `typesafe/jev-1.14` ([OpenRouter guide](https://openrouter.ai/docs/guides/community/typesafe-sdk.md)).
  It does not appear in `/api/v1/models` as a chat model; only "Jev Router" does, which is a different product
  (it picks a chat model for you).
- Jev's known weak spots, from TypeSafe itself: literal reading, numbers and counting, dates, indirection, long
  irrelevant state, and **option order can change a Choice answer**
  ([Model jaggedness](https://docs.typesafe.ai/model-jaggedness.md)).
- Kev's sizes, licence, API and numbers: the [repo README](https://github.com/jaredpalmer/kev) and its model cards.
  All Kev accuracy and speed numbers are the author's own measurements. On "new sources" Kev-27B scores 0.851 and
  Jev 0.857; Kev-4B and 9B are within about four points. At a 5% error budget Jev can automate 70% of decisions,
  Kev-4B to 27B 52 to 69%, Kev-0.8B 14%.
- Kev has no hosted inference: no OpenRouter listing and no Hugging Face inference provider (checked through both
  APIs). The Hugging Face Space is a public demo on shared GPU time, fine for a synthetic try, not for real data.
- Kev speed (author's numbers): Kev-4B answers six questions in about 18 ms on an H100 and 41 ms on an L40S. On an
  Apple M5, five questions take 721 ms. The README gives no CPU numbers; a Modal endpoint that scales to zero
  takes about 35 s to wake up.

Numbers seen in blog posts (other request paths, other prices, "70 to 500 ms") are not used here.

## Measured on our side

One OpenRouter key, model `typesafe/jev-1.14`, from a busy Windows PC:

- Latency per request: **p50 about 460 ms**, worst 1.9 s (in-process `fetch`, 53 requests).
- Cost: **about $0.00002 per request** (380 to 500 input tokens); the whole trial cost $0.0011. The `usage.cost`
  field in the answer matched $0.042 per million tokens.

## The decisions we looked at

| Decision | Today | Verdict |
| - | - | - |
| Review lane (how deep a review goes) | Path rules in code | Not a fit. Money, migrations and login are decided by file path on purpose; a model may never lower a lane. |
| Is a failed job worth retrying | The job writes a typed `retry` field itself; a regex is the backstop | No win (below). |
| Which group a skipped issue goes in | The job's own `next`, a saved note, then a regex | No win (below). |
| Grouping repeated alerts | Numbers and paths stripped into a signature | Not a fit. ~950 failure events fold into 39 groups; exact and free. |
| Kind of a review comment | Read by the fix job as part of its work | Not a separate decision today. |
| Daily issue check | A model reads docs and code, then rewrites issues | Not a fit: it has to read code and write text. |

### Trial: retry or not

25 real job ends that were not a success, each labelled by hand before any rule or model output was seen.

- Today's way (the regex plus the job's own `retry` field): **22 of 25** right.
- The regex alone: 20 of 25.
- Jev (one yes/no question, threshold 0.5): **21 of 25.**

Jev caught one machine stall the regex missed, but the job's own `retry` field had already caught it.

### Trial: skipped issue group

14 real notes (from 9 issues), three groups: waiting on someone, owner decides, nothing left to code.

- Today's way: **12 of 14** right. Only 2 of the 14 ever reached the regex; the rest had a label from the job.
- Jev: **13 of 14**, and 13 of 14 again with the options in reverse order. Two answers flipped with the order.
- Read with care: the sample is small, the labels and Jev's option wording were written by the same person
  looking at the same rows, so 13 of 14 is an in-sample number.

## Why nothing is wired

1. **The decisions are already mostly made by the job.** Since the jobs write typed `retry` and `next` fields,
   the free-text rules are backstops that fire a few times a month.
2. **A regex is free and instant.** Against a regex a decision model can only win on accuracy, and one more right
   answer in 14 does not pay for a network call, a timeout path and a new setting.
3. **Speed and cost can only win where today's way is a model call per item.** Hever has no such small decision;
   its model calls read code or write text.

## When to look again

- A new decision that today needs a full model call but has a short typed answer (yes/no, pick one).
- Many more items per week, so a few points of accuracy add up.
- If that happens: start with Jev through OpenRouter (no new account), pin `typesafe/jev-1.14`, ask Choice questions
  in two option orders and fall back to the rule when they disagree or confidence is low. Never let it approve,
  merge or touch money.
- Kev becomes worth it only with a GPU nearby; on a busy CPU-only PC it is not.
