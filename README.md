# BLACKBOX v3 - Zero-Knowledge Collaborative Workspace

BLACKBOX is a browser-native, end-to-end encrypted workspace for two or more participants. A room is sealed with a shared key; keys are derived and used client-side. No account and no backend deployment are required: devices find each other through public MQTT relays that only see ciphertext.

It also includes **Quick Share**, a separate unencrypted page for moving text or code between devices with a 6-digit room code (see [QUICKSHARE.md](QUICKSHARE.md)).

**Stack:** static web app (`index.html`, `app.js`, `entry.js`), Web Crypto API, WebRTC, MQTT over WebSocket (mqtt.js), Tailwind (CDN), Lucide icons, marked + DOMPurify. Quick Share: `share.html`, `share.js`, Supabase PostgreSQL.

**Developer:** [dracsInfi19](https://github.com/dracsInfi19)

## Joining a Room

1. **Create:** enter an optional name and select **Create private room**. Room ID and a 144-bit random key are generated automatically.
2. **Invite:** select **Invite** in the top bar to copy an invite link (`https://<host>/#r=<room>&k=<key>`).
3. **Join:** the invitee opens the link and selects **Join room** (or pastes the link into the entry screen).
4. **Verify:** the top bar shows `AES-GCM | XXXX-XXXX`; all members must show the same value. The members button (top right) lists everyone in the room.
5. **Advanced:** manual Room ID / passphrase entry remains available for custom keys.

The invite link carries the key in the URL fragment (not sent to the server); the fragment is removed from the address bar after entry. Treat the link as a secret.

## Features

| Module | Description |
|---|---|
| Cross-device sync | Encrypted packets over public MQTT relays (3 in parallel, deduplicated) plus `BroadcastChannel` for tabs in one browser. Status pill shows relay connectivity. |
| Members / presence | Join and leave notices, member list with current tab and mic/camera/screen state, 35 s inactivity timeout, explicit leave packet. |
| Code Studio | Synchronized editor, late-joiner state sync, last-writer-wins by Lamport revision. JavaScript runs in a sandboxed iframe; HTML preview is sandboxed; JSON validation; Python is co-edited only. |
| Write & Read | Synchronized Markdown editor, sanitized live preview, `.md` export. |
| Voice / video | WebRTC mesh, `DTLS-SRTP`, encrypted signaling, perfect negotiation, STUN + public TURN fallback, speaking indicators. |
| Live Screen | Screen / window / tab capture sent to peers as WebRTC tracks; viewers see it on the Live Screen stage. Desktop browsers only. |
| Encrypted feed | Text, images (downscaled to 1280 px JPEG) and video clips up to 700 KB. Unread badge; Enter sends. |
| Quick Share | Unencrypted shared text/code pad and persistent messages in a 6-digit room; optional permanent save with a key. Separate page `share.html`. |
| Sim Peer | Local UI demonstration only; not a real connection. |

## Repository Layout

| Path | Purpose |
|---|---|
| `index.html` | Encrypted workspace markup, styles, Tailwind configuration, pinned CDN includes |
| `app.js` | Crypto, transport, presence, WebRTC, editors, chat, UI logic |
| `entry.js` | Simplified entry flow: room creation, invite-link parsing and copy; Quick Share links |
| `share.html`, `share.js` | Quick Share page and client |
| `quickshare.sql` | Quick Share database schema and functions (run once in Supabase) |
| `QUICKSHARE.md` | Quick Share setup, behavior and security notes |
| `ARCHITECTURE.md` | Cryptography, transport, WebRTC, Quick Share design |
| `SECURITY.md` | Security review, findings and status |
| `DEPLOYMENT.md` | Vercel deployment and troubleshooting |
| `CHANGELOG.md` | Version history |
| `vercel.json` | Static hosting configuration and response headers |

## Quick Start

Local: serve over `http://localhost` (camera, microphone and screen capture require a secure context).

```bash
python3 -m http.server 8080
```

Production: see [DEPLOYMENT.md](DEPLOYMENT.md). Quick Share needs a one-time Supabase setup: see [QUICKSHARE.md](QUICKSHARE.md).

## Known Limitations

- Relays are free public MQTT brokers operated by third parties (EMQX, HiveMQ, Eclipse Mosquitto). They see only ciphertext, a hashed room topic, packet sizes and timing. Availability is not guaranteed; for production use, run a private broker and change `RELAY_URLS` in `app.js`.
- Attachments travel through the relays: video clips are limited to 700 KB and images are downscaled.
- Voice/video uses a full mesh (practical limit about 4 participants). TURN is a shared public service (`openrelay.metered.ca`) and may be rate-limited or unavailable; add your own TURN credentials in `RTC_CONFIG` for reliable calls across strict NATs.
- Concurrent edits to the same document resolve as last-writer-wins on the whole text (no character-level merge).
- Mobile browsers generally do not support screen capture and may suspend background tabs.
- Quick Share content is not encrypted and temporary rooms are open to anyone with the 6-digit code.

## Status

v3.3: adds Quick Share. v3.2: cross-device relay transport, presence and members, WebRTC perfect negotiation, screen share to peers, sandboxed code runner, sanitized Markdown. See [CHANGELOG.md](CHANGELOG.md) and [SECURITY.md](SECURITY.md).
