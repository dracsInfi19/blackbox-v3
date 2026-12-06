# Changelog

## [3.0.0] - Repository baseline
- New repository `blackbox-v3`; application code carried over from v2.0 with no functional change.
- Split the single `index.html` into `index.html` (markup, styles) and `app.js` (logic).
- Added `SECURITY.md` (static review, findings S-01 to S-13, remediation priority).
- Added `DEPLOYMENT.md` (Vercel and Firebase configuration).
- Added `vercel.json` (static hosting, `Permissions-Policy` and hardening headers).
- Rewrote `README.md` and `ARCHITECTURE.md` to match implemented behavior (fingerprint width, packet types, dependency list, mesh topology, no TURN, screen share is local-only).

## [2.0.0] - BLACKBOX Release
- Rebranded to BLACKBOX with a dark glassmorphic UI.
- Added WebRTC voice and video (`DTLS-SRTP`) with encrypted signaling, level meters, speaking indicators, top-bar mic/camera toggles and a floating call bar.
- Updated `Sim Peer` to demonstrate voice/video presence, screen streaming and encrypted media attachments.

## [1.0.0] - Initial Encrypted Workspace
- Client-side `PBKDF2` + `AES-256-GCM` key derivation and fingerprint verification.
- Code Studio with JavaScript/HTML execution.
- Write & Read Markdown editor with `.md` export.
- Live Screen capture (`getDisplayMedia`) and encrypted chat/image/video feed.
