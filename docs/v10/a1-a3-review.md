# A1–A3 review · 22 December 2026

Compared with main `2b1b891` and the C5 approval contract. The three branches are independent. None is included in [candidate #146](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/146).

## A3 · Fix incorrect decision links before integration

[PR #147](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/147) at `a9e556f`, public/view-command.js, linkInboxItem and linkDecisionToFollowUp.

A matching title can win before an explicit identifier. This matters for C5 because every review request has the same title. A stale card can display another request's outcome or point to another follow-up. This reproduction showed the incorrect display. No approval was triggered.

Run from jarvis-starter on A3. This check currently fails.

```js
// node --input-type=module
import './public/view-command.js';
import assert from 'node:assert/strict';
const d = globalThis.JarvisDecisions;
const title = 'Gennemgå madplan og indkøbsforslag';
const rows = [
  { id: 'approval:other', title, status: 'rejected', result: 'Afvist' },
  { id: 'approval:target', title, status: 'pending', result: 'Afventer' },
];
const item = { approvalId: 'target', title };
const cases = [
  { id: 'wrong', status: 'open', awaiting: title, source: { kind: 'approval', id: 'other' } },
  { id: 'right', status: 'open', awaiting: 'Svar', source: { kind: 'approval', id: 'target' } },
];
assert.equal(d.linkInboxItem(item, rows, []).decision?.id, 'approval:target');
assert.equal(d.linkDecisionToFollowUp(rows[1], cases)?.id, 'right');
```

Search the complete set for typed ID matches first. Do not infer identity from text when a supplied ID is missing, mismatched or ambiguous. Test reversed ordering, duplicate titles without IDs and missing source IDs. Reading or opening a card must never submit a decision.

## A1 · Protect unsaved edits while saving

[PR #142](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/142) at `603c12f`, public/view-food.js, inventory-confirm-save-btn and row handlers.

1. With an unconfigured inventory at revision 1, add 100 g Ris and review. Delay the PUT response after recording the request.
2. While saving, edit the still-enabled quantity to 200 g.
3. Return a successful revision 2 with 100 g. The UI reverted to 100 g and displayed “Ingen ugemte ændringer.”

Freeze all draft mutations during submission, including add, remove, configure-empty and reload, or track edits made after submission and retain them as a new draft. Ensure a failed PUT preserves the draft and a second tab cannot overwrite a newer revision. The existing expectedRevision and complete-list PUT align with routes/meals.mjs.

## A2 · Limit search to visible labels and descriptions

[PR #145](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/145) at `4da1efd`, public/view-agents.js, searchSettingsIndex.

All 22 target IDs exist. The search also includes static keywords and tab and category names. Searching “indbakke” returned conn-email-accounts although neither its label nor description contains that word. No secret input values were observed in the index. Keep categories as filters and move useful aliases into visible descriptions. Add a negative keyword-only test.

## Integration checks

All three CSS patches append after line 832 of public/components.css. After applying A1, both A2 and A3 fail a clean git apply check there. Retain all three style blocks exactly once and check mobile wrapping. The HTML hunks applied together. All six existing UI Node tests passed with the combined files. The extra A1 reproduction used the real view and API element builder with a simulated DOM and a delayed synthetic response. A2 and A3 used exported helpers. Local Chromium was missing its executable. Repeat the three browser smoke scripts on a combined UI build with synthetic accounts before acceptance.
