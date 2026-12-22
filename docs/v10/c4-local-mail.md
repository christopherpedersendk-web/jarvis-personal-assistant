# C4 · Local email preview

Use the existing authenticated settings API. The caller must explicitly opt in for each message. POST /api/email-triage/preview with JSON, for example

```json
{"optIn":true,"subject":"Din regning","body":"Betalingsfristen er på fredag."}
```

A possible HTTP 200 response is

```json
{"status":"preview","category":"bill","uncertainty":"medium","reason":"Beskeden nævner en regning, faktura eller betalingsfrist."}
```

Fields from, subject and body accept up to 200, 300 and 4400 characters respectively. Supply a subject or body. Disabled (200) means opt-in was absent. Review (200) flags suspected manipulation or phishing without a model call. Invalid input returns 400. A stopped, unconfigured or unavailable local model or invalid model output returns 503 unavailable. Never retry through a cloud model. No mailbox read, mutation, delivery or preview history. Use a trusted local Ollama host. Its own logging policy is external to ASTINUS.

The reason is a fixed Danish explanation of the suggested category. The preview forces high uncertainty when the category lacks matching Danish or English keywords in the redacted subject or body. Otherwise it uses the model's qualitative assessment. Neither authorizes automatic actions. The existing sync route is unchanged. The UI can display this result on explicit request and discard it on close.

Run `node --test test/v10-mail-preview.test.mjs` from jarvis-starter. Synthetic English and Danish responses test the request and validation path. They do not measure real model accuracy.
