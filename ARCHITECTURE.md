# BLACKBOX Architecture

## 1. Cryptography (`CryptoVault`)

- **Key derivation:** `PBKDF2-SHA256`, 310,000 iterations, 256-bit output. Salt = `Blackbox-Vault-v3::<roomId lowercased>`. The output is imported as a non-extractable `AES-GCM` key.
- **Cipher:** `AES-256-GCM`, fresh random 96-bit IV per packet. IV and ciphertext are base64 strings.
- **Associated data:** each packet is authenticated with `bbx3|<type>|<senderId>|<targetId>`; a ciphertext cannot be replayed as a different type, sender or target.
- **Fingerprint:** SHA-256 over a domain label (`bbx-fingerprint::`) concatenated with the derived key bits; the first 4 bytes are shown as `XXXX-XXXX`. It is a one-way hash, domain-separated from the key.
- **Encrypted payloads:** chat, code, documents, presence (including alias), state sync, screen-share status, WebRTC SDP and ICE.
- **Plaintext envelope:** `id`, `senderId`, `targetId`, `type`, `ts`, ciphertext. Topic = `blackbox/v3/` + first 32 hex characters of SHA-256 of `bbx-topic::<roomId>`.

## 2. Transport (`Transport`)

```json
{ "id": "pkt_...", "senderId": "u_...", "targetId": null, "type": "presence", "payload": { "iv": "b64", "data": "b64" }, "ts": 0 }
```

Packet types: `presence`, `code`, `doc`, `chat`, `state_sync`, `rtc_signal`, `screen_signal`, `bye`.

- **Channels:** `BroadcastChannel` (tabs in one browser) and three MQTT-over-WebSocket relays (`broker.emqx.io:8084`, `broker.hivemq.com:8884`, `test.mosquitto.org:8081`) connected in parallel. Every packet is published on all connected relays; receivers deduplicate by packet ID, so one relay outage does not interrupt sync.
- **Chunking:** packets larger than 24,000 characters are split into `{c:1, id, i, n, d}` chunks and reassembled by `id`; incomplete sets expire after 60 s.
- **Filtering:** own packets and packets targeted at another `senderId` are dropped; packets that fail AEAD verification are dropped, and a single notice is shown per sender (key mismatch).
- **Leave:** a pre-encrypted `bye` packet is sent on `pagehide` and on exit; peers also expire after 35 s without presence.

## 3. Presence and Synchronization

- **Presence:** encrypted packet every 5 s and immediately on relay connect, tab change and media change. A first-seen peer triggers a join notice, an immediate presence reply and a targeted `state_sync`.
- **Documents:** code and notes carry a Lamport revision `{rev, author}`. A remote version is applied only if `(rev, author)` is greater than the local one; local edits increment `rev`. Late joiners receive current content through `state_sync`.

## 4. Voice, Video and Screen (`WebRTCAV`)

- One `RTCPeerConnection` per peer (mesh). ICE: Google STUN plus public TURN (`openrelay.metered.ca`).
- **Perfect negotiation:** `onnegotiationneeded` creates offers; the peer with the lexicographically smaller `userId` is polite and rolls back on collision. ICE candidates are queued until a remote description exists. `restartIce()` runs on ICE failure.
- **Signaling:** `rtc_signal` packets (`description`, `candidate`, `hangup`) are encrypted and addressed with `targetId`. A `description` carries a `roles` map of stream ID to `av` or `screen`, so receivers route camera/microphone streams to tiles and screen streams to the Live Screen stage.
- **Tracks:** microphone/camera and screen tracks are added and removed with `addTrack`/`removeTrack`, triggering renegotiation. Remote `<audio>` elements play sound; tiles show speaking rings from an `AnalyserNode`.
- **Leave:** stopping local media closes connections (with a `hangup` signal) unless a screen is being shared or viewed; a participant who left ignores remote audio/video until they join again.

## 5. Application Modules

- **Code Studio:** JavaScript executes in an `<iframe sandbox="allow-scripts">` (opaque origin) with console messages returned by `postMessage`; HTML preview uses a sandboxed iframe; JSON is validated; Python is edit-only.
- **Write & Read:** `marked.parse()` output is sanitized with DOMPurify before `innerHTML`; links open with `rel="noopener noreferrer"`.
- **Feed:** images downscaled to at most 1280 px JPEG (quality 0.8); GIF/SVG up to 300 KB; video up to 700 KB. Message fields are type-checked before rendering.

## 6. Entry Flow (`entry.js`)

- Generates room ID (`<word>-<6 hex>`) and key (`BBX-` + 36 uppercase hex characters, 144 bits) with `crypto.getRandomValues`, fills the manual form fields and submits `#join-form`, so `app.js` remains the single entry path.
- Invite format `<origin><path>#r=<room>&k=<key>` (URL-encoded); `<room>::<key>` codes are also accepted. The fragment is removed with `history.replaceState` after entry.
- Display name stored in `localStorage` (`bb_display_name`). Adds links to Quick Share on the entry screen and in the workspace header.

## 7. Quick Share (`share.html`, `share.js`, `quickshare.sql`)

Separate, unencrypted page; shares no code or state with the encrypted workspace.

- **Storage:** Supabase PostgreSQL. Tables `qs_rooms` (code, key hash, saved flag, shared text, revision, lockout fields, activity timestamp) and `qs_messages`. Row-level security is enabled with no policies, and table privileges are revoked from API roles.
- **API:** `security definer` functions called through PostgREST RPC: `qs_create_room`, `qs_get`, `qs_set_pad`, `qs_post`, `qs_save`, `qs_delete`. An internal helper `qs_check` validates the code, expiry, lockout and key (bcrypt via pgcrypto) and is not callable by API roles. Functions return JSON `{ok, error}` instead of raising, so failed-attempt counters persist.
- **Sync:** the client polls `qs_get` every 2 s (8 s when the tab is hidden), passing the last message ID and the known pad revision so unchanged pad text is not re-sent. Pad edits are debounced by 0.7 s and applied last-writer-wins; remote pad text is applied only when the local pad is clean and not being typed in.
- **Lifecycle:** temporary rooms expire after 24 hours without visitors (purged on room creation and on access). Saved rooms persist until deleted.

See `QUICKSHARE.md` for setup and behavior.

## 8. Files and Dependencies

| File | Role |
|---|---|
| `index.html` | Encrypted workspace DOM, Tailwind config, CSS, pinned script includes |
| `app.js` | Encrypted workspace logic |
| `entry.js` | Entry flow and Quick Share links |
| `share.html`, `share.js` | Quick Share page and client |
| `quickshare.sql` | Quick Share database schema and functions |

| Dependency | Version | Source |
|---|---|---|
| Tailwind CSS (play CDN) | 3.4.17 | `cdn.tailwindcss.com` |
| Lucide | 0.454.0 | `unpkg.com` |
| marked | 12.0.2 | `cdn.jsdelivr.net` |
| DOMPurify | 3.1.6 | `cdn.jsdelivr.net` |
| mqtt.js | 5.10.1 | `cdn.jsdelivr.net` |
| Fonts | Inter, JetBrains Mono, Newsreader | Google Fonts |
