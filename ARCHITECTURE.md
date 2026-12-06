# BLACKBOX Architecture

## 1. Cryptography (`CryptoVault`)

- **Key derivation:** Web Crypto `PBKDF2`, hash `SHA-256`, 120,000 iterations. Salt = `Blackbox-Vault-v2::<roomId lowercased>` (deterministic, room-scoped).
- **Cipher:** `AES-GCM`, 256-bit, non-extractable `CryptoKey`. A fresh random 96-bit IV is generated per message. Ciphertext and IV are serialized as integer arrays in JSON.
- **Encrypted payloads:** chat, code updates, document edits, presence metadata, screen-share status, WebRTC SDP and ICE packets.
- **Fingerprint:** 64 bits are derived with the same PBKDF2 parameters; the first 8 hex characters (32 bits) are displayed as `FP: XXXX-XXXX` for manual comparison between participants.
- **Decryption failure:** packets that fail AES-GCM authentication are discarded; a system note is shown for chat packets (key mismatch indicator).

## 2. Transport (`Transport`)

Packet envelope (plaintext routing fields, encrypted `payload`):

```json
{ "id": "pkt_<ts>_<rand>", "senderId": "u_<rand>", "senderAlias": "...", "targetId": null, "type": "chat|presence|code|doc|rtc_signal|screen_signal", "payload": { "iv": [], "data": [] }, "ts": 0 }
```

| Mode | Mechanism |
|---|---|
| Local | `BroadcastChannel("blackbox_room_<roomId>")` plus `localStorage` event fallback (`bb_pkt_<roomId>`) |
| Internet | Firebase Realtime Database REST: `POST /rooms/<roomId>/packets.json`; receive by polling `GET ...?orderBy="ts"&startAt=<since>` every 1.2 s |
| Presence | Encrypted presence packet broadcast every 5 s (alias, active tab, fingerprint, mic/camera state); peers inactive for more than 15 s are dropped from the presence list |

Packets with `senderId` equal to the local user, or with a `targetId` different from the local user, are ignored. `rtc_signal` packets are addressed with `targetId`.

## 3. Voice and Video (`WebRTCAV`)

- `RTCPeerConnection` mesh (one connection per remote peer), STUN servers `stun.l.google.com:19302` and `stun1.l.google.com:19302`. No TURN server is configured.
- Media encrypted by WebRTC `DTLS-SRTP`. SDP offers/answers and ICE candidates are exchanged as `CryptoVault.encrypt()` packets (`rtc_signal`) over `Transport`.
- Call setup: a peer with microphone or camera enabled sends an offer on receiving a new peer's presence packet. Simultaneous offers from both sides are not arbitrated.
- `getUserMedia` for microphone/camera (720p ideal, echo cancellation, noise suppression); `AudioContext` analyser for level metering.
- Mesh topology scales poorly beyond approximately 4 participants (upstream bandwidth grows linearly per peer).

## 4. Application Modules

- **Code Studio:** `<textarea>` editor with synchronized line-number gutter. Run: `html` renders into an `<iframe srcdoc>`; `javascript` executes via `new Function("console", code)` with a captured console; `python` performs a line count only.
- **Write & Read:** `marked.parse()` output rendered to the preview pane; export as `.md`.
- **Live Screen:** `getDisplayMedia` stream presented on the local stage; fullscreen via the Fullscreen API. The stream is not attached to peer connections; peers receive only an encrypted `screen_signal` (active flag and presenter alias).
- **Feed:** attachments read with `FileReader.readAsDataURL`, limited to 4 MB, embedded in the encrypted message object.

## 5. Entry Flow (`entry.js`)

- Loaded after `app.js`. Generates a room ID (`<word>-<6 hex>`) and a key (`BBX-` + 36 uppercase hex characters, 144 bits) with `crypto.getRandomValues`.
- Populates the hidden manual form fields (`#input-alias`, `#input-room`, `#input-key`) and calls `form.requestSubmit()`, so `app.js` remains the single entry path (key derivation, transport start).
- Invite format: `<origin><path>#r=<room>&k=<key>` (URL-encoded). Pasted codes of the form `<room>::<key>` are also accepted.
- Replaces the top-bar invite button (clone without the original listener) to copy the invite link built from `state.roomId` and `state.passphrase`.
- Stores the display name in `localStorage` (`bb_display_name`).

## 6. File Structure

- `index.html`: DOM structure, Tailwind configuration, CSS, CDN includes; loads `app.js` then `entry.js` at the end of `<body>`.
- `app.js`: `FIREBASE_CONFIG`, `RTC_CONFIG`, `state`, `CryptoVault`, `Transport`, `WebRTCAV`, UI handlers.
- `entry.js`: entry flow (section 5).

## 7. External Dependencies (loaded from CDN)

| Dependency | Source |
|---|---|
| Tailwind CSS (play CDN) | `cdn.tailwindcss.com` |
| Lucide icons | `unpkg.com/lucide@latest` |
| marked | `cdn.jsdelivr.net/npm/marked/marked.min.js` |
| Fonts (Inter, JetBrains Mono, Newsreader) | Google Fonts |
