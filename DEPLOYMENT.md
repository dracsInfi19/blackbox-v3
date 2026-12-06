# Deployment

## Vercel (static hosting)

No build step and no environment variables are required. HTTPS is mandatory for `getUserMedia` and `getDisplayMedia`; Vercel provides it by default.

1. Ensure `index.html`, `app.js`, `entry.js` and `vercel.json` are in the repository root on `main`.
2. Vercel dashboard: **Add New > Project > Import Git Repository**, select `blackbox-v3`.
3. Framework Preset: **Other**. Build Command, Output Directory and Install Command: empty.
4. **Deploy**. Every push to `main` triggers a production redeploy.

CLI alternative:

```bash
npm i -g vercel
vercel --prod
```

## Verification Checklist

Use two different devices (or a normal window and a private window on different networks).

1. Device A: open the site, select **Create private room**, then **Invite** and send the link.
2. Device B: open the link, select **Join room**.
3. Both: the relay pill in the top bar shows `Online n/3`; the members button shows `2`; each side shows a "joined the room" notice within a few seconds.
4. Both: the `AES-GCM | XXXX-XXXX` fingerprints are identical.
5. Type in Code Studio and Write & Read on one device; the other updates within about a second.
6. Voice & Video tab: select **Join Voice Call** on one device (then optionally on the other). Allow the microphone. A tile for the peer appears with "Encrypted audio connected".
7. Live Screen tab (desktop browser): **Share Live Screen** on one device; the other device shows the stream.

## Troubleshooting

| Symptom | Cause / action |
|---|---|
| Relay pill shows `Connecting` or `Local only` | The network blocks WebSocket connections to the public brokers, or the `mqtt` script failed to load. Try another network; check the browser console. |
| Members count stays at 1 | Different room or key on each device (compare the room ID and `FP`), or relay not connected. |
| System note: "using a different key" | A participant entered a different key for the same room. |
| Voice connects on Wi-Fi but not mobile data | Strict NAT requires TURN. Configure your own TURN server in `RTC_CONFIG`. |
| No audio from a peer | Click anywhere on the page once (browser autoplay policy), and confirm the speaker is not muted. |
| Old behavior after a deploy | Hard refresh (Ctrl+Shift+R) to bypass the cached `app.js`. |

## Using a Private Relay

Change `RELAY_URLS` in `app.js` to your own MQTT-over-WebSocket broker (for example `wss://mqtt.example.com/mqtt`). The topic is `blackbox/v3/<32 hex characters>`; clients only publish and subscribe to that topic. Messages are at most about 24 KB each (larger packets are chunked).
