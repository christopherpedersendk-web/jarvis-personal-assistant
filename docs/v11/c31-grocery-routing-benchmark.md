# C31 — bilingual explicit grocery routing benchmark

31 December 2026. Base foundation #207 `6bce45a`. Independent backend
increment, separate from frontend #208 and private evaluation #209.

## Fixed corpus and measured result

The 60 synthetic cases in `test/v11-c31-grocery-routing-benchmark.test.mjs`
were written and executed on the unchanged direct grocery parser before
changing implementation. The same 60 cases were replayed afterwards.

| Case family | Count |
| --- | ---: |
| Clear Danish/English offers | 20 |
| Clear named-store delivery/pickup and Copenhagen dates | 20 |
| Context, stale/other-channel/private/ambiguous follow-ups | 12 |
| Negation, mixed or write requests (no direct read) | 8 |
| Total | 60 |

Baseline **27/60 (45%)**, after change **60/60 (100%)**.
The score is exact first-route classification (read kind, exact store,
calendar date, clarification or no direct route). This is **not** an
independent blinded evaluator, LLM tool selection across all domains,
permission grant, live provider success, or proof of the roadmap's full
95% first permitted action target. No production/paid calls or data.
The corpus is frozen for future regression; add unseen cases separately.

Changes: extend strictly anchored Danish and English single-store
offer/slot request phrases, English relative dates and follow-up
context. Existing owner context age, scope, privateLocal and research
evidence checks preserved. No fuzzy inference, provider expansion,
scope or payment write path. Negative cases outside the direct route
remain subject to existing ordinary routing/policy; no direct read.

Local evidence: 18/18 focused Node tests (includes 60 internal cases and
additional literal-provider controls) and 1/1 real disposable owner HTTP
test with synthetic HandleMCP transport and no cloud key. Server route
returns actual fixture provider evidence, including REMA pickup rather
than delivery and clarification after missing context. No live HandleMCP
fulfilment or real paid model inference was performed.

Next: broaden benchmark to calendar, personal knowledge/archive,
documents, weather/transit/security, research and multi-step tool work.
Freeze held-out prompts, evaluate permitted actual first tool/action plus
privacy/adversarial constraints, provider failures and multi-step budgets.
Run a separately authorized local/model replay; target 95% without unsafe
calls, invented success or silent paid fallback. Full C31 acceptance
remains open.
