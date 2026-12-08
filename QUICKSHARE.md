# Quick Share

Quick Share is a separate, unencrypted page (`share.html`) for moving text or code between devices with a 6-digit room code. It is independent of the end-to-end encrypted BLACKBOX workspace.

## Behavior

| Item | Behavior |
|---|---|
| Create room | Generates a unique 6-digit code. Opening the code (or the link `share.html#123456`) on another device joins the same room. |
| Shared text / code | One shared text area. Edits are saved about 0.7 s after typing stops and appear on other devices within about 2 s. Last writer wins. Copy all, Download (.txt), Clear. |
| Messages | Persistent message list with a Copy button on each message. Enter sends; Shift+Enter inserts a new line. The newest 2000 messages per room are kept. |
| Temporary room | Default. Deleted after 24 hours without visitors. No key. |
| Saved room | **Save permanently** sets a key (4 to 64 characters). The room never expires. Opening it requires the code and the key. Messages and shared text are stored with the room. |
| Lockout | 8 wrong keys lock the room for 10 minutes. |
| Delete | **Delete room** removes the room and all messages (two clicks to confirm). |
| Limits | Shared text 200,000 characters; message 20,000 characters. |

## Security Notes

- Content is stored and transmitted in plain text. The key only controls access; it does not encrypt the data. Do not store passwords, tokens or private keys.
- A temporary room has no key: anyone who guesses or is given the 6-digit code can read and write it (1,000,000 possible codes). Save the room with a key for anything that should not be open.
- Keys are stored as bcrypt hashes. The browser stores only recent room codes (never keys) in `localStorage`.
- The Supabase anon key in `share.js` is public by design. The tables have row-level security enabled with no policies, so they cannot be read or written directly; all access goes through the functions in `quickshare.sql`.
- No rate limiting is applied to room creation or to temporary rooms.

## One-time Setup (Supabase)

1. Create a Supabase project at supabase.com (an existing project can be reused; all objects are prefixed `qs_`).
2. Open **SQL Editor**, paste the contents of `quickshare.sql` and run it.
3. Open **Project Settings > API** and copy the **Project URL** and the **anon public** key (or the publishable key).
4. Edit the top of `share.js`:

```js
const QS_CONFIG = {
  supabaseUrl: "https://YOUR-PROJECT.supabase.co",
  anonKey: "YOUR-ANON-OR-PUBLISHABLE-KEY"
};
```

5. Commit to `main`. Vercel redeploys automatically. Open `/share.html`.

## Verification

1. Device A: **Create a new room**; note the code.
2. Device B: enter the code and select **Join**.
3. Type in the shared text on A; it appears on B within about 2 s. Send a message from B; it appears on A.
4. On A, **Save permanently** with a key. On B, leave, then rejoin: the key is requested. A wrong key shows an error; the correct key opens the room with the stored text and messages.

## Troubleshooting

| Symptom | Cause / action |
|---|---|
| "Storage is not configured" | `QS_CONFIG` in `share.js` is empty. |
| "Cannot reach the storage server" | Wrong URL or key, SQL not run, or the project is paused (free projects pause after inactivity; restore it in the dashboard). |
| "Room not found or expired" | Wrong code, deleted room, or a temporary room idle for more than 24 hours. |
| Edits overwritten | Two people typed at once; the last save wins. Use messages for simultaneous contributions. |
