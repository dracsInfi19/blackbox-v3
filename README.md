# BLACKBOX v3 — Zero-Knowledge Collaborative Workspace

BLACKBOX is a browser-native, end-to-end encrypted workspace for two or more participants. A session is sealed with a shared passphrase; all keys are derived and used client-side. No application server is required.

**Stack:** single-file static web app (`index.html`), Web Crypto API, WebRTC, Tailwind (CDN), Lucide icons, marked (Markdown).

## Features

| Module | Description |
|---|---|
| Vault entry | Passphrase-derived `AES-256-GCM` key (`PBKDF2-SHA256`, 120,000 iterations, room-scoped salt). Key fingerprint (`FP: XXXX-XXXX`) displayed for out-of-band verification. |
| Voice / video | WebRTC peer-to-peer audio and video (`DTLS-SRTP`). SDP and ICE signaling is encrypted with the room key. Microphone level meter, speaking indicator, floating call bar. |
| Code Studio | Synchronized editor with line numbers. JavaScript and HTML execution in-browser; Python and JSON editing. |
| Write & Read | Split-pane Markdown editor with live preview, word count and `.md` export. |
| Live Screen | Screen / window / tab broadcast via `getDisplayMedia`, fullscreen stage. |
| Encrypted feed | Text, image (lightbox) and video attachments (4 MB limit per attachment). |
| Sim Peer | Local simulated participant for UI demonstration without a second client. |

## Repository Layout

| Path | Purpose |
|---|---|
| `index.html` | Complete application (markup, styles, crypto, transport, WebRTC, UI logic) |
| `ARCHITECTURE.md` | Cryptography, transport and WebRTC design |
| `SECURITY.md` | Security review of the v2.0 baseline and remediation backlog |
| `DEPLOYMENT.md` | Vercel deployment and Firebase configuration |
| `CHANGELOG.md` | Version history |
| `vercel.json` | Static hosting configuration and response headers |

## Quick Start

Local: serve over `http://localhost` (camera, microphone and screen capture require a secure context).

```bash
python3 -m http.server 8080
```

Production: see [DEPLOYMENT.md](DEPLOYMENT.md).

## Synchronization Modes

- **Same browser:** tabs synchronize through `BroadcastChannel` with a `localStorage` fallback. No configuration.
- **Cross-device:** set `FIREBASE_CONFIG.databaseURL` in `index.html` to a Firebase Realtime Database URL. Only IV and ciphertext payloads plus routing metadata are transmitted. See [ARCHITECTURE.md](ARCHITECTURE.md) and [SECURITY.md](SECURITY.md) for the metadata exposed.

## Status

v3 baseline = v2.0 application code with updated documentation, deployment configuration and a documented security review. Remediation items are tracked in [SECURITY.md](SECURITY.md).
