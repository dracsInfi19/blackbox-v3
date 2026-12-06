# BLACKBOX v3 — Zero-Knowledge Collaborative Workspace

BLACKBOX is a browser-native, end-to-end encrypted workspace for two or more participants. A session is sealed with a shared key; all keys are derived and used client-side. No application server is required.

**Stack:** static web app (`index.html`, `app.js`, `entry.js`), Web Crypto API, WebRTC, Tailwind (CDN), Lucide icons, marked (Markdown).

**Developer:** [dracsInfi19](https://github.com/dracsInfi19)

## Joining a Room

1. **Create:** enter an optional name and select **Create private room**. Room ID and a 144-bit random key are generated automatically.
2. **Invite:** select **Invite** in the top bar to copy an invite link (`https://<host>/#r=<room>&k=<key>`).
3. **Join:** the invitee opens the link and selects **Join room**. A link can also be pasted into the **Paste invite link** field on the entry screen.
4. **Advanced:** the manual Room ID / passphrase form remains available under *Advanced* for custom keys.

The invite link carries the encryption key in the URL fragment. Fragments are not sent to the server, and the fragment is removed from the address bar after entry. Treat the link as a secret.

## Features

| Module | Description |
|---|---|
| Vault entry | Passphrase-derived `AES-256-GCM` key (`PBKDF2-SHA256`, 120,000 iterations, room-scoped salt). Key fingerprint (`FP: XXXX-XXXX`) displayed for out-of-band verification. |
| Voice / video | WebRTC peer-to-peer audio and video (`DTLS-SRTP`). SDP and ICE signaling is encrypted with the room key. Microphone level meter, speaking indicator, floating call bar. |
| Code Studio | Synchronized editor with line numbers. JavaScript and HTML execution in-browser; Python and JSON editing. |
| Write & Read | Split-pane Markdown editor with live preview, word count and `.md` export. |
| Live Screen | Local screen / window / tab capture via `getDisplayMedia` with fullscreen stage. Peers receive an encrypted start/stop status signal (see Known Limitations). |
| Encrypted feed | Text, image (lightbox) and video attachments (4 MB limit per attachment). |
| Sim Peer | Local simulated participant for UI demonstration without a second client. |

## Repository Layout

| Path | Purpose |
|---|---|
| `index.html` | Markup, styles, Tailwind configuration, CDN script includes |
| `app.js` | Crypto, transport, WebRTC and UI logic |
| `entry.js` | Simplified entry flow: room creation, invite-link parsing and copy |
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
- **Cross-device:** set `FIREBASE_CONFIG.databaseURL` in `app.js` to a Firebase Realtime Database URL. Only IV and ciphertext payloads plus routing metadata are transmitted. See [ARCHITECTURE.md](ARCHITECTURE.md) and [SECURITY.md](SECURITY.md) for the metadata exposed.

## Known Limitations

- **Screen sharing is not transmitted to peers.** The captured stream is displayed locally; only an encrypted active/inactive status packet is sent. Peer-side video requires adding the screen track to each `RTCPeerConnection` with renegotiation.
- Without Firebase, synchronization is limited to tabs of one browser profile; invite links do not connect different devices until Firebase is configured.
- Voice/video uses STUN only (no TURN); some networks cannot establish a connection.
- Full-mesh WebRTC; practical limit is approximately 4 participants.

## Status

v3.1 = v2.0 application code with a simplified entry flow, developer credit, updated documentation, deployment configuration and a documented security review. Remediation items are tracked in [SECURITY.md](SECURITY.md).
