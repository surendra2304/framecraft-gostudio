# Framecraft — conversational AI creative studio

A small GoStudio product-engineering assignment built with the official **fal Agent SDK** (`@fal-ai/client@1.11.0-alpha.4`) and a Node.js server, plus a responsive chat UI. The Agent plans the requested creative work within the allowed image-only scope. This repository includes a separate, clearly labeled local simulated preview for zero-credit UI testing.

## Setup

1. Install Node.js **22.22+** and npm.
2. Run `npm ci`.
3. No-credit UI preview: `npm start -- --demo`, then open http://127.0.0.1:3000. The image is a hand-authored SVG fixture, not a live provider result. No key or provider call is needed.
4. For live acceptance only, obtain an authorized AGENT-scoped key with provider-enforced model restrictions and a finite provider credit budget. Verify the six endpoints below and that video/other endpoints cannot execute, then configure the server environment. Do not set the scope-attestation flag merely to bypass the lock. Create a private persistent budget directory (0700) outside the repository and configure the path and total mutation count. Confirm cost consent on each task or answer. Never add a key to Git, browser code, logs or screenshots.

Environment variables:

| Variable | Meaning |
|---|---|
| FAL_KEY | Server-only Agent-scoped fal API key |
| ENABLE_LIVE_GENERATION | 1 explicitly unlocks provider requests; default off |
| FAL_IMAGE_SCOPE_VERIFIED | 1 only after independent verification of provider-enforced model and credit scope |
| FRAMECRAFT_BUDGET_DIR | Absolute pre-existing private persistent directory (0700); never clear while the key is active |
| FRAMECRAFT_MUTATION_LIMIT | Total create+answer mutations, 1–6; conservative slots spent even if provider acknowledgement is lost |
| REVIEWER_ORIGIN | Exact HTTPS origin, optional; without it server binds only to loopback |
| REVIEWER_USERNAME / REVIEWER_PASSWORD | Private reviewer credentials; password at least 20 characters |
| REVIEWER_EXPIRES_AT | Access expiry timestamp, no later than the provider key expiry |
| PORT | Optional port; default 3000 |

No public paid endpoint has been deployed. Reviewer mode requires an HTTPS reverse proxy that replaces (not appends) the forwarded-proto header, preserves the exact Host, and does not expose the backend port directly. Every route requires HTTP Basic authentication, access is time-boxed and session cookies are Secure. Use one instance with persistent storage. A proxy deployment, actual authentication and budget persistence must be independently verified before exposure. The app's mutation cap is an additional guardrail, not a promise about fal's image count, costs or provider-side behavior.

Exact permitted generation endpoint IDs: `fal-ai/flux/schnell`, `fal-ai/flux/dev`, `google/nano-banana-2.1`, `openai/gpt-image-2`; editing: `google/nano-banana-2.1/edit`, `openai/gpt-image-2/edit`. SDK request settings request a review checkpoint and prefer Flux Schnell, but preferences are NOT a provider enforceable allowlist. The app approves only a single, pinned plan step with an allowlisted endpoint and approval target ID/revision matching the current SDK response. Unrecognized targets fail closed; any stale or changed approval is rejected. A real SDK approval structure and actual provider key restriction are still unverified.

## V1: what is implemented

- A first-time user can start from one of three suggestions or type any creative goal.
- Real SDK `responses.create()` starts a task; accepted response ID is kept in a server-owned local conversation. `responses.retrieve()` observes the same task. Status and text are derived from actual response snapshots, not invented percentages.
- Completed image artifacts render in the thread; the user may refine a previous artifact or attach an accessible HTTPS image URL. Files are not fetched by our server; reference URLs are sent to the fal Agent only after explicit generation consent. Do not use private or sensitive media URLs.
- A pending clarification renders native options or permitted text. Approval is an explicit user decision; `responses.answer()` resumes the same response ID. Cancel uses `responses.cancel()` and displays the returned lifecycle state. Failed operations and incomplete results remain visible.
- History supports multiple conversations and reopens them after a browser refresh during the running local server process. Only one task per local browser session is active at a time, and session state is isolated using an HttpOnly, SameSite cookie.
- A failed or lost create acknowledgement is marked unknown, never automatically replayed; double-click/repeat request IDs are fenced. If a task is uncertain, check the fal dashboard before restarting the local server or dispatching new work. SDK mutation retries are disabled.
- A locked server, invalid input, absent media, expired preview, transport failure and explicit cancellation have clear states.

## V2, in user-priority order

1. Persistent history and exact response-ID/idempotency recovery across server restarts. Users can resume creative work safely.
2. Actual file upload with size/type validation, owner-controlled retention, and signed upload URLs. Users can work with their own local photos.
3. Persistent per-user authentication, provider-level spending budgets, access controls and verified deployment. Multiple users can explore without sharing a billing key or history.
4. Streaming operation snapshots and progress detail, replacing the simple polling loop. Long jobs can feel more responsive.
5. Model/format preferences, saved recipes and artifact organization. Power users can repeat consistent creative workflows.

## Tests and verification

`npm test` runs local HTTP integration and **the actual installed SDK** with an injected synthetic fetch transport (no fal requests). It checks create/read/answer/cancel, media getters, charge confirmation, duplicate/lost acknowledgement, session and artifact ownership, invalid references, origin fencing, exact pinned model/revision approval, video rejection, durable mutation slots, reviewer authentication and static UI delivery. The mock transport is deliberately separate from the real runtime provider.

**Acceptance status:** offline SDK transport and application path tested; no live fal generation has been run and no credits have been spent. The SVG demo is illustrative only. For a real acceptance, use an authorized account, create one low-cost image, inspect the returned SDK artifact and verify the actual cost in the provider dashboard. Then try a clarification or refinement and cancel a running task if safe. The provider, not this app, determines the generation cost; the checkbox is consent, not a hard cap.

Official references: [Agent quickstart](https://fal.ai/docs/documentation/agent/sdk/quickstart), [responses and recovery](https://fal.ai/docs/documentation/agent/sdk/responses), [questions and approvals](https://fal.ai/docs/documentation/agent/sdk/inputs), [media and costs](https://fal.ai/docs/documentation/agent/sdk/media), [access and pricing](https://fal.ai/docs/documentation/agent/access-and-pricing).

Built with AI coding assistance, as permitted by the assignment. The walkthrough explains each component so the applicant can study, run and independently explain it before interview.
