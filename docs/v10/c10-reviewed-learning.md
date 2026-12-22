# C10 · Review a reply-length preference

[Candidate #156](https://github.com/christopherpedersendk-web/jarvis-personal-assistant/pull/156) uses the Agent Hub review queue and PersonalClaims. It adds one optional choice. No passive inference runs on messages, dismissals or reminders.

## Staging check with disposable owner data

1. Open Agent Hub and find **Svarlængde i din chat** in the learning card. Start with **Foreslå korte svar**. Check the reason and source. Refresh. The proposal should still be pending and absent from the profile briefing.
2. Open a second tab. Choose **Skift til udførlige svar** in the first tab. Attempt to confirm the previous revision in the second tab. Expect a conflict. Reload the second tab.
3. Choose **Afvis og slet**. Confirm that no active preference appears. Dismiss an inventory recommendation if C8 is installed. No claim should be created.
4. Propose a length again and choose **Bekræft**. Verify the approved wording appears in active shared memory and the owner profile. Restart the test instance. Ask an ordinary owner chat question. An explicit request for a different length should take precedence.
5. Choose **Slet præference**. Verify the claim and its revision history disappear from active state. Start a fresh conversation and repeat profile and knowledge searches. The old preference should no longer be supplied by the memory system.

## Scope

The server accepts two fixed values through an owner-only endpoint. An edit leaves a draft pending. Approval uses the existing revision-checked confirmation action. Delete and reject remove the reply-style record and its revisions from current state. Other claim types retain their existing archival behavior.

The additional style instruction applies to normal owner chat. It does not change tool permissions, the persona file, private local chat routing or the guild prompt's style rules. Confirmed preferences use existing shared memory, including approved knowledge search and profile exports. Removing one cannot recall a copied profile, a previous backup, an earlier message or a prompt already delivered to a provider. The model may vary its output even when given the preference.
