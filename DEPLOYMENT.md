# Deployment

## Vercel (static hosting)

No build step is required. HTTPS is mandatory for `getUserMedia` and `getDisplayMedia`; Vercel provides it by default.

1. Ensure `index.html`, `app.js` and `vercel.json` are in the repository root on `main`.
2. Vercel dashboard: **Add New → Project → Import Git Repository** → select `blackbox-v3`.
3. Framework Preset: **Other**. Build Command: empty. Output Directory: empty (repository root). Install Command: empty.
4. **Deploy**. Every push to `main` triggers a production redeploy.

CLI alternative:

```bash
npm i -g vercel
vercel --prod
```

## Verification Checklist

- Page loads over `https://`; the browser console shows no failed script loads.
- Two browser windows, same Room ID and passphrase: matching `FP` values and message exchange.
- Microphone/camera and screen-share permission prompts appear (confirms `Permissions-Policy` is not blocking same-origin use).

## Cross-Device Sync (Firebase Realtime Database)

1. Create a Firebase project and a Realtime Database.
2. Set `FIREBASE_CONFIG.databaseURL` in `app.js` to the database URL.
3. Add an index on `ts`; without it the `orderBy="ts"` query is rejected or degraded. Starting rules:

```json
{
  "rules": {
    "rooms": {
      "$room": {
        "packets": {
          ".indexOn": ["ts"],
          ".read": true,
          ".write": true,
          ".validate": "newData.hasChildren(['id','senderId','type','payload','ts'])"
        }
      }
    }
  }
}
```

These rules are open by design (no accounts); see S-07 and S-09 in [SECURITY.md](SECURITY.md) for implications.

## Limitations

- Without Firebase, synchronization is limited to tabs of one browser profile.
- WebRTC uses STUN only; some networks require a TURN relay.
- Screen sharing is local-only (see README, Known Limitations).
