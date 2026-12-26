# Applicant walkthrough (study, do not memorize)

## A two-minute explanation
Framecraft takes a natural-language creative goal, sends it through the fal Agent SDK from a Node backend, and renders real task snapshots in a conversational UI. I chose the simplest reliable flow first: prompt, progress, clarification, and artifact. No model-generated output is invented. The demo mode deliberately uses a static illustrative SVG so reviewers can exercise the interface without credentials; live acceptance requires an authorized fal account and a real output.

## Explain the code
- `public/index.html` lays out canvas history, examples, message thread and composer. `styles.css` defines the responsive studio visual system.
- `public/app.js` sends JSON to the local server, polls state, renders DOM using textContent, displays safe image links, and submits explicit choices. A request ID prevents accidental duplicate submissions.
- `src/server.mjs` handles HTTP routes and owns conversation/task IDs. The browser never sends an arbitrary provider response ID. It checks the local hostname or exact configured HTTPS reviewer origin, reviewer authentication and expiry, same origin, input size, cost consent and session ownership. It uses a small in-process store and serves static files.
- `src/provider.mjs` uses `createFalClient({credentials, retry:{maxRetries:0}}).agent`. Create returns the accepted response ID; retrieval observes that ID; answer continues it; cancel requests cancellation. The presentation adapter extracts the SDK's derived getters explicitly. It rejects unsafe preview URLs, video references/outputs and unknown answer options. The server requests review-before-generation and only approves an exact allowlisted, pinned, single plan step when the latest response matches the displayed target ID/revision. Provider enforcement is still required.
- `src/reviewer.mjs` uses constant-time hashed credential comparison and exclusive files in a private persistent directory to spend a fixed mutation slot before every create/answer, even when acknowledgement is lost. It cannot guarantee the provider's bill or model limits; provider-side policy must be verified separately.
- `src/demo.mjs` is a synthetic state machine, chosen only through `--demo`. It never uses the fal SDK or charges an account.
- `test/app.test.mjs` injects a synthetic fetch into the real pinned SDK, so the actual methods, request structure, response derived views, and server routes are exercised without a provider network call.

## Be ready to answer
1. Why not call a fixed model directly? The assignment asks for an agent that decides which tool/model and may need questions; the Agent SDK represents task lifecycle.
2. What happens if network drops after create? The task may have been accepted; we keep unknown state and do not issue a second mutation automatically. V2 would persist exact ID/idempotency records and reconcile.
3. Why not show 100% when status is completed? A response can finish even with failed operations or no media. Only a returned artifact is proof of an available output.
4. Why reviewer-only instead of public? It protects the limited server-owned key via short-lived authenticated HTTPS access and a durable mutation cap. V2 needs multiple accounts and provider-level budgets.
5. How did you verify? Run npm test and describe the synthetic transport boundary honestly. If a real provider acceptance is later completed, show the actual returned artifact and cost receipt—not a claim based on the fixture.

## Real acceptance checklist
Confirm the authorized key has AGENT permission, provider-enforced restrictions to the six listed image endpoints, and limited credit. Set it only in the server environment; pre-create a 0700 persistent mutation directory and set a small cap. Run local app, request exactly one small image (no video or extras), verify the pending pinned plan target before explicitly approving it. Stop if the target is missing, stale, unpinned, disallowed, or if approval is not requested. A low-cost candidate is FLUX.1 Schnell at $0.003 per billed megapixel; request one 768×768 output and check the actual chosen model and reported cost. The prompt is not a guaranteed price cap. Confirm the result appears, reopen history, and inspect provider usage. If access/credit/availability fails, report the actual blocker and do not claim the fixture is a live generation.
