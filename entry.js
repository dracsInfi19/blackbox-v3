/*
 * BLACKBOX entry flow (loaded after app.js)
 *
 * Replaces the manual Room ID / Key form with:
 *   1. Create private room  -> room ID and key generated automatically
 *   2. Join via invite link or pasted invite code
 *   3. Invite-link auto-detect (URL fragment: #r=<room>&k=<key>)
 *
 * The original manual form (#join-form) remains available under
 * "Advanced" and is the single submit path into app.js.
 * The URL fragment is never sent to the server; it is removed from the
 * address bar after the room is entered.
 * Also adds links to the unencrypted Quick Share page (share.html).
 */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const NAME_KEY = "bb_display_name";
  const ROOM_WORDS = ["blackbox", "obsidian", "cipher", "orbit", "delta", "vertex", "krypton", "zenith"];

  function readStore(key) {
    try { return localStorage.getItem(key); } catch (_) { return null; }
  }

  function writeStore(key, value) {
    try { localStorage.setItem(key, value); } catch (_) {}
  }

  function randomHex(byteLength) {
    const bytes = window.crypto.getRandomValues(new Uint8Array(byteLength));
    return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  function generateRoomId() {
    const idx = window.crypto.getRandomValues(new Uint8Array(1))[0] % ROOM_WORDS.length;
    return `${ROOM_WORDS[idx]}-${randomHex(3)}`;
  }

  function generateKey() {
    return "BBX-" + randomHex(18).toUpperCase();
  }

  /* Accepts a full invite link, a fragment (#r=..&k=..) or a code (ROOM::KEY). */
  function parseInvite(text) {
    const value = (text || "").trim();
    if (!value) return null;
    const hashIdx = value.indexOf("#");
    if (hashIdx !== -1) {
      const params = new URLSearchParams(value.slice(hashIdx + 1));
      const room = params.get("r");
      const key = params.get("k");
      return room && key ? { room, key } : null;
    }
    const sep = value.indexOf("::");
    if (sep > 0 && sep < value.length - 2) {
      return { room: value.slice(0, sep), key: value.slice(sep + 2) };
    }
    return null;
  }

  function inviteLink() {
    const base = location.origin + location.pathname;
    return `${base}#r=${encodeURIComponent(state.roomId)}&k=${encodeURIComponent(state.passphrase)}`;
  }

  function showError(message) {
    const el = $("quick-error");
    el.textContent = message || "";
    el.classList.toggle("hidden", !message);
  }

  function setBusy(busy) {
    ["btn-quick-create", "btn-quick-accept", "btn-quick-join"].forEach((id) => {
      const el = $(id);
      if (el) el.disabled = busy;
    });
  }

  function enterRoom(roomId, key) {
    const typed = $("quick-name").value.trim().slice(0, 24);
    const name = typed || `Guest-${Math.floor(100 + Math.random() * 900)}`;
    writeStore(NAME_KEY, typed);

    $("input-alias").value = name;
    $("input-room").value = roomId;
    $("input-key").value = key;

    setBusy(true);
    history.replaceState(null, "", location.pathname + location.search);
    $("join-form").requestSubmit();
  }

  /* ---- Initial state ---- */
  const savedName = readStore(NAME_KEY);
  if (savedName) $("quick-name").value = savedName;

  let pendingInvite = null;
  if (location.hash) {
    pendingInvite = parseInvite(location.hash);
  }
  if (pendingInvite) {
    $("invite-room-name").textContent = pendingInvite.room;
    $("invite-banner").classList.remove("hidden");
    $("btn-quick-accept").classList.remove("hidden");
    $("btn-quick-create").classList.add("hidden");
    $("join-block").classList.add("hidden");
  }

  /* ---- Actions ---- */
  $("btn-quick-create").addEventListener("click", () => {
    showError("");
    enterRoom(generateRoomId(), generateKey());
  });

  $("btn-quick-accept").addEventListener("click", () => {
    if (pendingInvite) enterRoom(pendingInvite.room, pendingInvite.key);
  });

  $("btn-quick-join").addEventListener("click", () => {
    const invite = parseInvite($("quick-invite").value);
    if (!invite) {
      showError("Invite not recognised. Paste the full invite link you received.");
      return;
    }
    showError("");
    enterRoom(invite.room, invite.key);
  });

  $("quick-name").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (pendingInvite) $("btn-quick-accept").click();
    else $("btn-quick-create").click();
  });

  $("quick-invite").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    $("btn-quick-join").click();
  });

  $("btn-toggle-advanced").addEventListener("click", () => {
    const form = $("join-form");
    const open = form.classList.toggle("hidden") === false;
    $("btn-toggle-advanced").textContent = open
      ? "Hide advanced options"
      : "Advanced: set room ID and key manually";
  });

  /* ---- In-workspace invite button: copy invite link ---- */
  const originalInviteBtn = $("btn-copy-invite");
  const inviteBtn = originalInviteBtn.cloneNode(true);
  originalInviteBtn.replaceWith(inviteBtn);
  inviteBtn.title = "Copy invite link";
  inviteBtn.addEventListener("click", () => {
    navigator.clipboard.writeText(inviteLink()).then(
      () => showToast("Invite link copied. Share it to add people to this room."),
      () => showToast("Copy failed: clipboard unavailable in this context")
    );
  });

  /* ---- Quick Share links (unencrypted 6-digit rooms, separate page) ---- */
  const advancedToggle = $("btn-toggle-advanced");
  const gatewayLink = document.createElement("a");
  gatewayLink.href = "share.html";
  gatewayLink.className = "block text-center text-xs font-mono text-cyan-300 hover:text-cyan-200 transition border border-cyan-400/30 bg-cyan-400/10 rounded-xl py-2.5 px-3";
  gatewayLink.textContent = "Quick Share: send text or code with a 6-digit room (not encrypted)";
  advancedToggle.parentNode.insertBefore(gatewayLink, advancedToggle);

  const lockBtn = $("btn-lock-vault");
  const headerLink = document.createElement("a");
  headerLink.href = "share.html";
  headerLink.target = "_blank";
  headerLink.rel = "noopener noreferrer";
  headerLink.title = "Open Quick Share (unencrypted 6-digit rooms) in a new tab";
  headerLink.className = "hidden md:inline-flex items-center px-2.5 py-1.5 rounded-lg bg-cyan-400/10 hover:bg-cyan-400/20 border border-cyan-400/30 text-[11px] font-mono text-cyan-300 transition";
  headerLink.textContent = "Quick Share";
  lockBtn.parentNode.insertBefore(headerLink, lockBtn);
})();
