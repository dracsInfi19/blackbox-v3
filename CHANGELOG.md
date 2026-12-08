# Changelog

## [3.3.0] - Quick Share
- Added `share.html` / `share.js`: unencrypted shared text/code pad and message list addressed by a 6-digit room code, with Copy, Download and join-by-link.
- Saved rooms: **Save permanently** sets a key; room, shared text and messages persist until deleted; wrong-key lockout (8 attempts, 10 minutes). Temporary rooms expire after 24 hours without visitors.
- Added `quickshare.sql` (Supabase schema, row-level security, RPC functions) and `QUICKSHARE.md` (setup, behavior, security notes).
- Entry screen and workspace header link to Quick Share.

## [3.2.0] - Working cross-device collaboration
- **Transport:** replaced the unconfigured Firebase path with zero-setup MQTT-over-WebSocket relays (3 in parallel, deduplicated, chunked) plus `BroadcastChannel`. Relay status pill added.
- **Presence:** join/leave notices, members panel with live tab and mic/camera/screen state, inactivity timeout, explicit leave packet.
- **Sync:** late-joiner `state_sync`; Lamport-revision ordering for code and notes.
- **Voice/video:** WebRTC perfect negotiation, ICE restart, queued candidates, public TURN fallback, remote audio, speaking indicators, per-peer tiles, offers accepted from peers whose presence has not yet arrived.
- **Screen share:** screen tracks are now sent to peers and displayed on their Live Screen stage.
- **Security:** AEAD associated data, encrypted alias, hashed topic, fingerprint decoupled from key bits, PBKDF2 310,000 iterations, sandboxed JS runner and HTML preview, DOMPurify, pinned CDN versions.
- **UI:** mobile chat drawer with unread badge, Enter to send, image downscaling, media limits.

## [3.1.0] - Simplified entry
- One-click room creation, invite-link join, Invite button, Advanced manual form, developer credit, `entry.js`.

## [3.0.0] - Repository baseline
- New repository `blackbox-v3` from v2.0; split into `index.html` and `app.js`; added `SECURITY.md`, `DEPLOYMENT.md`, `vercel.json`.

## [2.0.0] - BLACKBOX Release
- Rebranded UI; WebRTC voice and video with encrypted signaling; Sim Peer.

## [1.0.0] - Initial Encrypted Workspace
- `PBKDF2` + `AES-256-GCM`, Code Studio, Write & Read, screen capture, encrypted chat and media feed.
