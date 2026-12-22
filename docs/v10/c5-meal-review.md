# C5 · Review a saved meal plan

Use the existing authenticated owner session. No integration credentials are needed. Start with a saved plan from the meal editor. These endpoints never contact a retailer, reserve stock, edit a list, initiate a transfer or check out.

1. POST `/api/meals/review/preview` with `{"planId":"<saved plan ID>"}`. Display preview.dishes, preview.inventory.source (inventory or fallback profile), revision and requirements. Each requirement contains requiredQuantity, pantryUsed and the remaining quantity in its unit. Display missing separately from shoppingList because saved manual choices can change the proposal. This step does not create an approval.
2. On explicit request POST `/api/meals/review/request` with `{"planId":"<same ID>","basis":"<preview.basis>"}`. The server recomputes the plan and stores its own snapshot in action.mealReview. The basis identifies the reviewed state and grants no permission. Repeating a request for the same basis returns the existing unexpired decision or pending action.
3. Use the existing owner decision flow, POST `/api/approvals/<action.id>/decision` with `{"decision":"approve"}` or `{"decision":"reject"}`. Approval records approved_not_executed. Any later basket operation needs the existing separate product review and owner controls.

Return to the meal editor on 409. Refresh stale plans and request a new preview. A stock revision, a different projection, a plan revision, a stop or a stop followed by resume invalidates the old basis. Approval expires after 24 hours. An invalid pending request can still be rejected before expiry. Changes never grant permission to execute a replacement proposal.

Run `node --test test/v10-meal-review.test.mjs` in jarvis-starter. Six local fixture tests cover read-only projection, concurrent duplicate decisions, edited inventory, a revision-only change, stop/resume, expiry, restart, and ordinary approval isolation. Browser controls remain separate work.
