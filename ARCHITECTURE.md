# BLACKBOX Architecture

## 1. Cryptography (`CryptoVault`)

- **Key derivation:** Web Crypto `PBKDF2`, hash `SHA-256`, 120,000 iterations. Salt = `Blackbox-Vault-v2::<roomId lowercased>` (deterministic, room-scoped).
- **Cipher:** `AES-GCM`, 256-bit, non-extractable `CryptoKey`. A fresh random 96-bit IV is generated per message. Ciphertext and IV are serialized as integer arrays in JSON.
- **Encrypted payloads:** chat, code updates, document edits, presence metadata, screen-share signals, WebRTC SDP and ICE packets.
- **Fingerprint:** 64 bits are derived with the same PBKDF2 parameters; the first 8 hex characters (32 bits) are displayed as `FP: XXXX-XXXX` for manual comparison between participants.
- **Decryption failure:** packets that fail AES-GCM authentication are discarded; a system note is shown for chat packets (key mismatch indicator).

## 2. Transport (`Transport`)

Packet envelope (plaintext routing fields, encrypted `payload`):

```json
{ "id": "pkt_<ts>_<rand>", "senderId": "u_<rand>", "senderAlias": "...", "targetId": null, "type": "chat|presence|code|doc|screen|rtc", "payload": { "iv": [], "data": [] }, "ts": 0 }
```

| Mode | Mechanism |
|---|---|
| Local | `BroadcastChannel("blackbox_room_<roomId>")` plus `localStorage` event fallback (`bb_pkt_<roomId>`) |
| Internet | Firebase Realtime Database REST: `POST /rooms/<roomId>/packets.json`; receive by polling `GET ...?orderBy="ts"&startAt=<since>` every 1.2 s |
| Presence | Encrypted presence packet broadcast every 5 s (alias, active tab, fingerprint, mic/camera state) |

Packets with `senderId` equal to the local user, or with a `targetId` different from the local user, are ignored.

## 3. Voice and Video (`WebRTCAV`)

- `RTCPeerConnection` mesh (one connection per remote peer), STUN servers `stun.l.google.com:19302` and `stun1.l.google.com:19302`. No TURN server is configured.
- Media encrypted by WebRTC `DTLS-SRTP`. SDP offers/answers and ICE candidates are exchanged as `CryptoVault.encrypt()` packets over `Transport`.
- `getUserMedia` for microphone/camera (720p ideal, echo cancellation, noise suppression); `AudioContext` analyser for level metering.
- Mesh topology scales poorly beyond approximately 4 participants (upstream bandwidth grows linearly per peer).

## 4. Application Modules

- **Code Studio:** `<textarea>` editor with synchronized line-number gutter. Run: `html` renders into an `<iframe srcdoc>`; `javascript` executes via `new Function("console", code)` with a captured console; `python` performs a line count only.
- **Write & Read:** `marked.parse()` output rendered to the preview pane; export as `.md`.
- **Live Screen:** `getDisplayMedia` stream presented on the stage; fullscreen via the Fullscreen API.
- **Feed:** attachments read with `FileReader.readAsDataURL`, limited to 4 MB, embedded in the encrypted message object.

## 5. External Dependencies (loaded from CDN)

| Dependency | Source |
|---|---|
| Tailwind CSS (play CDN) | `cdn.tailwindcss.com` |
| Lucide icons | `unpkg.com/lucide@latest` |
| marked | `cdn.jsdelivr.net/npm/marked/marked.min.js` |
| Fonts (Inter, JetBrains Mono, Newsreader) | Google Fonts |
