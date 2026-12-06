# Security Review — v2.0 Baseline (updated for v3.1)

Scope: static review of the application code (`app.js`, `index.html`, `entry.js`). No dynamic testing performed. Severity reflects the shared-room trust model, in which any participant can inject content (code, documents, messages) into other participants' sessions.

## Findings

| ID | Severity | Area | Finding | Recommended remediation |
|---|---|---|---|---|
| S-01 | High | Code Studio | JavaScript Run uses `new Function("console", code)` in the page's global scope. Code received from a peer can read `state` (including `state.passphrase`) and the DOM. | Execute in a sandboxed iframe or Web Worker with no access to the application scope; or require explicit confirmation before running remotely modified code. |
| S-02 | High | Code Studio | HTML preview iframe uses `srcdoc` without a `sandbox` attribute and inherits the application origin. | Add `sandbox="allow-scripts"` (omit `allow-same-origin`). |
| S-03 | High | Write & Read | `marked.parse()` output is assigned to `innerHTML` unsanitized; a peer can deliver script-bearing Markdown/HTML. | Sanitize with DOMPurify before insertion. |
| S-04 | Medium | Cryptography | Fingerprint is taken from the first bytes of a PBKDF2 output computed with the same salt, iterations and password as the AES key, exposing leading key-derivation output. Displayed fingerprint is 32 bits although documented as 64. | Derive the fingerprint from a domain-separated hash (for example SHA-256 over key-derived material with a distinct label) and display at least 64 bits. |
| S-05 | Medium | Cryptography | PBKDF2-SHA256 at 120,000 iterations is below current OWASP guidance (600,000). Salt is deterministic per room, so captured ciphertext permits offline passphrase guessing. Auto-generated keys (144-bit) are not practically guessable; user-chosen passphrases remain at risk. | Raise iterations; enforce passphrase length/strength for the Advanced form; consider Argon2id (WASM) or a PAKE. |
| S-06 | Medium | Transport | Packets are unauthenticated at the transport layer and AES-GCM is used without associated data. Packet type, sender and timestamp are not bound to the ciphertext, permitting replay and type substitution by a party with write access. | Bind `type`, `senderId`, `ts` and a sequence counter as AAD; reject stale/duplicate packets. |
| S-07 | Medium | Transport | Routing metadata is plaintext: room ID, sender alias, packet type, timestamps and payload sizes. | Encrypt alias; use a hashed room identifier for the database path. |
| S-08 | Medium | Supply chain | Scripts load from CDNs without pinned versions or Subresource Integrity (`lucide@latest`, unversioned `marked`, Tailwind play CDN). | Pin exact versions with SRI hashes, or vendor/bundle the dependencies. |
| S-09 | Medium | Firebase | Realtime Database rules must allow unauthenticated read/write for the packet path; there is no pruning, rate limiting or size cap. | Apply restrictive rules (see DEPLOYMENT.md), add TTL cleanup, enable App Check or anonymous auth. |
| S-10 | Low | Performance | Ciphertext is serialized as JSON integer arrays (approximately 3 to 4 bytes of JSON per byte). A 4 MB attachment can exceed practical packet limits. | Encode as base64; chunk large attachments. |
| S-11 | Low | Key handling | `state.passphrase` is retained in memory for the session. | Clear the passphrase after key derivation (requires an alternative source for invite generation, for example retaining only the invite string). |
| S-12 | Low | Availability | STUN only; calls fail behind symmetric NAT. | Add a TURN server (credentials issued per session). |
| S-13 | Info | Hosting | No Content-Security-Policy is set. The current code requires `unsafe-inline` and `unsafe-eval`, which makes a CSP ineffective until S-01 and inline script usage are refactored. | Add a strict CSP after refactor. |
| S-14 | Low | Invite links | The invite link carries the room key in the URL fragment. The fragment is not sent to the server and is removed from the address bar after entry, but the link persists in the clipboard, chat history, browser history before entry and any channel used to share it. Anyone holding the link can decrypt the room. | Share links over a trusted channel only; consider one-time or expiring invites and key rotation per session. |

## Applied in v3

- `vercel.json` response headers: `Permissions-Policy` (camera, microphone, display-capture restricted to same origin), `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`.
- v3.1: auto-generated room IDs and 144-bit random keys replace user-chosen values in the default flow; invite fragment stripped from the address bar after entry.

## Remediation Priority

1. S-01, S-02, S-03 (content-injection paths)
2. S-04, S-06 (cryptographic construction)
3. S-08, S-09 (supply chain, backend rules)
4. S-05, S-07, S-10, S-11, S-12, S-14
