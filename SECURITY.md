# Security Review

Scope: static review of `app.js`, `index.html`, `entry.js`, `share.js`, `share.html`, `quickshare.sql`. No penetration testing was performed. Threat model for the encrypted workspace: participants share a key; any participant can inject content into other participants' sessions; relays and network observers are untrusted.

## Encrypted Workspace: Findings and Status

| ID | Severity | Area | Finding (v2.0 baseline) | Status in v3.2 |
|---|---|---|---|---|
| S-01 | High | Code Studio | `new Function` executed peer-supplied code in the page scope (access to `state.passphrase`). | **Fixed.** JavaScript runs in a sandboxed iframe (`allow-scripts` only, opaque origin); results return via `postMessage`. |
| S-02 | High | Code Studio | HTML preview iframe had no `sandbox`. | **Fixed.** `sandbox` without `allow-same-origin`. |
| S-03 | High | Write & Read | Markdown rendered to `innerHTML` unsanitized. | **Fixed.** DOMPurify sanitization; text fallback if the library is unavailable. |
| S-04 | Medium | Cryptography | Fingerprint derived from the same PBKDF2 output bytes as the AES key. | **Fixed.** Fingerprint is SHA-256 over a domain label and key bits; the key is derived once. |
| S-05 | Medium | Cryptography | 120,000 PBKDF2 iterations; deterministic room salt. | **Mitigated.** 310,000 iterations; default keys are 144-bit random. User-chosen passphrases (Advanced form) remain open to offline guessing from captured ciphertext. |
| S-06 | Medium | Transport | No associated data; replay and type substitution possible. | **Fixed.** AAD binds type, sender and target; packet IDs are deduplicated; document versions are monotonic (Lamport revision). |
| S-07 | Medium | Transport | Sender alias and room ID in plaintext. | **Mitigated.** Alias is encrypted; topic uses a SHA-256 hash of the room ID. Packet type, sender ID, size and timing remain visible to relays. |
| S-08 | Medium | Supply chain | Unpinned CDN scripts. | **Mitigated.** All scripts pinned to exact versions. Subresource Integrity hashes are not yet set. |
| S-09 | Medium | Backend | Open Firebase rules, no pruning. | **Removed.** Firebase is no longer used. Relays are public brokers (see S-15). |
| S-10 | Low | Performance | Ciphertext serialized as integer arrays. | **Fixed.** Base64 encoding with chunking. |
| S-11 | Low | Key handling | Passphrase retained in memory. | **Open.** Retained for invite generation. |
| S-12 | Low | Availability | STUN only. | **Mitigated.** Public TURN added; reliability not guaranteed. |
| S-13 | Info | Hosting | No Content-Security-Policy. | **Open.** `app.js` no longer uses `eval`; a CSP still requires removing the Tailwind play-CDN inline configuration. |
| S-14 | Low | Invite links | Link carries the room key in the URL fragment. | **Open (by design).** Fragment is not sent to servers and is removed from the address bar after entry; share the link over a trusted channel. |
| S-15 | Medium | Relays | Public third-party MQTT brokers: anyone who knows the topic can subscribe or publish; availability is not guaranteed; metadata (topic hash, timing, sizes, sender IDs) is visible. | **Open.** Content is end-to-end encrypted and authenticated; use a private broker for sensitive deployments. |
| S-16 | Low | Availability | Peers can flood a topic with invalid packets (dropped after AEAD failure; one notice per sender). | **Open.** Rate limiting requires a private broker with quotas. |
| S-17 | Low | Cryptography | No forward secrecy: compromise of the room key exposes captured traffic. | **Open.** Key rotation per session is a possible extension. |

## Quick Share (unencrypted by design)

| ID | Severity | Area | Finding | Status |
|---|---|---|---|---|
| Q-01 | Medium | Confidentiality | Content is stored and transmitted in plain text and is readable by the storage provider and database administrators. | **By design.** UI and documentation warn against sharing secrets. |
| Q-02 | Medium | Access control | Temporary rooms have no key; a 6-digit code space (1,000,000) can be enumerated. | **Open.** Mitigated by 24-hour expiry; saved rooms require a key. Enumeration of temporary rooms is not rate limited. |
| Q-03 | Low | Brute force | Keys of saved rooms can be guessed. | **Mitigated.** 8 failed attempts lock the room for 10 minutes; keys stored as bcrypt hashes; minimum key length 4 (a longer key is recommended). |
| Q-04 | Low | Database exposure | Public anon key in client code. | **Mitigated.** Row-level security with no policies, table privileges revoked, access only through `security definer` functions with fixed `search_path`; internal helper not executable by API roles. |
| Q-05 | Low | Abuse | Unlimited room creation and message volume from anonymous clients. | **Open.** Per-room caps: 200,000 characters of shared text, 20,000 per message, 2000 messages. No global rate limit. |
| Q-06 | Low | XSS | Peer-supplied text rendered in the page. | **Mitigated.** All content is rendered with `textContent`; no HTML parsing. |
| Q-07 | Info | Client storage | Recent room codes are stored in `localStorage` (no keys). | **By design.** |

## Applied Hardening

- `vercel.json`: `Permissions-Policy` (camera, microphone, display-capture for same origin), `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`.
- Message and signaling inputs are type-checked before use; media data URLs must begin with `data:`.

## Remaining Priority

1. Private relay and TURN deployment (S-15, S-12).
2. Quick Share rate limiting and longer minimum key (Q-02, Q-03, Q-05).
3. SRI hashes and CSP (S-08, S-13).
4. Key rotation / forward secrecy (S-17).
