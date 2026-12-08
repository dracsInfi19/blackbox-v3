/*
 * BLACKBOX Quick Share client
 * Plain (unencrypted) shared pad + message list addressed by a 6-digit room code.
 * Storage: Supabase PostgreSQL through RPC functions defined in quickshare.sql.
 */
"use strict";

/* ============================ Configuration ============================ */

const QS_CONFIG = {
  supabaseUrl: "", // e.g. "https://abcdefghijkl.supabase.co"
  anonKey: ""      // Supabase anon (public) key or publishable key
};

const POLL_ACTIVE_MS = 2000;
const POLL_HIDDEN_MS = 8000;
const PAD_SAVE_DELAY_MS = 700;
const TYPING_GRACE_MS = 1500;
const MAX_PAD_CHARS = 200000;
const MAX_MESSAGE_CHARS = 20000;
const RECENT_KEY = "qs_recent_rooms";
const NAME_KEY = "qs_display_name";

const ERROR_TEXT = {
  room_not_found: "Room not found or expired.",
  bad_key: "Wrong key.",
  room_locked: "Too many wrong keys. Try again in 10 minutes.",
  too_large: "Content is too large.",
  key_length: "Key must be 4 to 64 characters.",
  no_free_code: "Could not allocate a room code. Try again.",
  bad_request: "Invalid request."
};

/* ============================== Utilities ============================== */

const $ = (id) => document.getElementById(id);

function readStore(key) {
  try { return localStorage.getItem(key); } catch (_) { return null; }
}

function writeStore(key, value) {
  try { localStorage.setItem(key, value); } catch (_) {}
}

function isConfigured() {
  return QS_CONFIG.supabaseUrl.startsWith("https://") && QS_CONFIG.anonKey.length > 20;
}

function formatCode(code) {
  return code.slice(0, 3) + " " + code.slice(3);
}

function showToast(msg) {
  const toast = $("toast");
  $("toast-msg").textContent = msg;
  toast.classList.remove("hidden");
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => toast.classList.add("hidden"), 2600);
}

async function copyText(text, okMessage) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(okMessage || "Copied");
    return;
  } catch (_) {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    showToast(ok ? (okMessage || "Copied") : "Copy failed");
  } catch (_) {
    showToast("Copy failed");
  }
}

function showView(name) {
  ["setup", "home", "room"].forEach((v) => $(`view-${v}`).classList.toggle("hidden", v !== name));
}

function getName() {
  const typed = $("name-input").value.trim().slice(0, 24);
  const name = typed || `Guest-${Math.floor(100 + Math.random() * 900)}`;
  if (typed) writeStore(NAME_KEY, typed);
  return name;
}

/* ============================== RPC layer ============================== */

async function rpc(fn, args) {
  const headers = {
    "Content-Type": "application/json",
    apikey: QS_CONFIG.anonKey
  };
  if (QS_CONFIG.anonKey.startsWith("eyJ")) headers.Authorization = `Bearer ${QS_CONFIG.anonKey}`;
  const res = await fetch(`${QS_CONFIG.supabaseUrl.replace(/\/$/, "")}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers,
    body: JSON.stringify(args)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/* =============================== Room state ============================ */

const qs = {
  room: null,
  key: null,
  name: "",
  since: 0,
  padRev: -1,
  dirty: false,
  saving: false,
  polling: false,
  lastTypeAt: 0,
  saved: false,
  pollTimer: null,
  saveTimer: null,
  deleteArmed: false
};

function setStatus(text, isError) {
  const el = $("room-status");
  el.textContent = text;
  el.className = `text-[11px] font-mono ${isError ? "text-vault-amber" : "text-zinc-400"}`;
}

function updateBadges(saved, hasKey) {
  qs.saved = !!saved;
  const badge = $("room-badge");
  if (saved) {
    badge.textContent = hasKey ? "SAVED + KEY" : "SAVED";
    badge.className = "px-2.5 py-1 rounded-full text-[10px] font-mono bg-vault-emerald/15 text-vault-emerald border border-vault-emerald/40";
    $("btn-save-room").classList.add("hidden");
    $("save-form").classList.add("hidden");
    $("temp-warning").classList.add("hidden");
    $("saved-note").classList.remove("hidden");
  } else {
    badge.textContent = "TEMPORARY (24 h)";
    badge.className = "px-2.5 py-1 rounded-full text-[10px] font-mono bg-vault-amber/15 text-vault-amber border border-vault-amber/40";
    $("btn-save-room").classList.remove("hidden");
    $("temp-warning").classList.remove("hidden");
    $("saved-note").classList.add("hidden");
  }
}

function updatePadMeta(author) {
  const len = $("pad").value.length;
  const by = author ? ` | last edit: ${author}` : "";
  $("pad-meta").textContent = `${len.toLocaleString()} characters${by}`;
}

/* ============================== Recent rooms ============================ */

function loadRecent() {
  try {
    const raw = JSON.parse(readStore(RECENT_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((c) => /^\d{6}$/.test(c)).slice(0, 5) : [];
  } catch (_) {
    return [];
  }
}

function addRecent(code) {
  const list = [code].concat(loadRecent().filter((c) => c !== code)).slice(0, 5);
  writeStore(RECENT_KEY, JSON.stringify(list));
  renderRecent();
}

function renderRecent() {
  const list = loadRecent();
  const wrap = $("recent-wrap");
  const chips = $("recent-list");
  chips.innerHTML = "";
  wrap.classList.toggle("hidden", list.length === 0);
  list.forEach((code) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-xs font-mono text-zinc-200 transition";
    b.textContent = formatCode(code);
    b.addEventListener("click", () => {
      $("code-input").value = code;
      $("btn-join").click();
    });
    chips.appendChild(b);
  });
}

/* ============================== Home actions ============================ */

function setHomeError(msg) {
  const el = $("home-error");
  el.textContent = msg || "";
  el.classList.toggle("hidden", !msg);
}

function setHomeBusy(busy) {
  ["btn-create", "btn-join"].forEach((id) => { $(id).disabled = busy; });
}

function revealKeyField() {
  $("join-key-wrap").classList.remove("hidden");
  $("join-key").focus();
}

async function joinRoom(code, key) {
  setHomeError("");
  setHomeBusy(true);
  try {
    const r = await rpc("qs_get", { p_code: code, p_key: key || null, p_since: 0, p_known_rev: -1 });
    if (!r.ok) {
      if (r.error === "bad_key" && !key) {
        revealKeyField();
        setHomeError("This room is protected. Enter its key.");
      } else {
        setHomeError(ERROR_TEXT[r.error] || "Could not join the room.");
      }
      return false;
    }
    startRoom(code, key || null, r);
    return true;
  } catch (_) {
    setHomeError("Cannot reach the storage server. Check the connection and the configuration.");
    return false;
  } finally {
    setHomeBusy(false);
  }
}

$("btn-create").addEventListener("click", async () => {
  setHomeError("");
  setHomeBusy(true);
  try {
    const r = await rpc("qs_create_room", {});
    if (!r.ok) {
      setHomeError(ERROR_TEXT[r.error] || "Could not create a room.");
      return;
    }
    qs.name = getName();
    await joinRoom(r.code, null);
  } catch (_) {
    setHomeError("Cannot reach the storage server. Check the connection and the configuration.");
  } finally {
    setHomeBusy(false);
  }
});

$("btn-join").addEventListener("click", async () => {
  const code = $("code-input").value.replace(/\D/g, "");
  if (code.length !== 6) {
    setHomeError("Enter the 6-digit room code.");
    return;
  }
  qs.name = getName();
  await joinRoom(code, $("join-key").value || null);
});

$("code-input").addEventListener("input", (e) => {
  e.target.value = e.target.value.replace(/\D/g, "").slice(0, 6);
});

$("code-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); $("btn-join").click(); }
});

$("join-key").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); $("btn-join").click(); }
});

$("name-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); $("btn-create").click(); }
});

/* ================================ Room ================================== */

function startRoom(code, key, r) {
  qs.room = code;
  qs.key = key;
  qs.since = 0;
  qs.dirty = false;
  qs.saving = false;
  qs.polling = false;
  qs.deleteArmed = false;
  $("btn-delete-room").textContent = "Delete room";

  $("room-code").textContent = formatCode(code);
  $("pad").value = r.pad || "";
  qs.padRev = r.pad_rev;
  updatePadMeta(r.pad_author);
  $("messages").innerHTML = "";
  $("messages-empty").classList.remove("hidden");
  applyMessages(r.messages || []);
  updateBadges(r.saved, r.has_key);

  history.replaceState(null, "", `${location.pathname}#${code}`);
  addRecent(code);
  showView("room");
  setStatus("Synced");
  schedulePoll(r.messages && r.messages.length >= 200 ? 0 : undefined);
}

function leaveRoom() {
  clearTimeout(qs.pollTimer);
  clearTimeout(qs.saveTimer);
  qs.room = null;
  qs.key = null;
  qs.dirty = false;
  history.replaceState(null, "", location.pathname);
  $("code-input").value = "";
  $("join-key").value = "";
  $("join-key-wrap").classList.add("hidden");
  setHomeError("");
  renderRecent();
  showView("home");
}

function handleRoomError(error) {
  if (error === "room_not_found" || error === "bad_key" || error === "room_locked") {
    showToast(ERROR_TEXT[error] || "Room unavailable.");
    leaveRoom();
    return;
  }
  showToast(ERROR_TEXT[error] || "Request failed.");
}

function scrollMessagesIfNear(container, wasNear) {
  if (wasNear) container.scrollTop = container.scrollHeight;
}

function applyMessages(list) {
  if (!list.length) return;
  const container = $("messages");
  const wasNear = container.scrollHeight - container.scrollTop - container.clientHeight < 80;
  list.forEach((m) => {
    if (typeof m.id === "number" && m.id > qs.since) qs.since = m.id;
    container.appendChild(renderMessage(m));
  });
  $("messages-empty").classList.add("hidden");
  scrollMessagesIfNear(container, wasNear || container.children.length === list.length);
}

function renderMessage(m) {
  const card = document.createElement("div");
  card.className = "rounded-xl border border-white/[0.08] bg-white/[0.03] p-3";

  const head = document.createElement("div");
  head.className = "flex items-center justify-between gap-2 text-[11px] font-mono mb-1.5";
  const who = document.createElement("span");
  who.className = "text-vault-emerald font-semibold truncate";
  who.textContent = String(m.sender || "Guest");
  const right = document.createElement("span");
  right.className = "flex items-center gap-2 shrink-0";
  const time = document.createElement("span");
  time.className = "text-zinc-500";
  const d = new Date(m.created_at);
  time.textContent = isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "px-2 py-0.5 rounded-md bg-white/[0.06] hover:bg-white/[0.12] text-zinc-300 transition";
  copy.textContent = "Copy";
  copy.addEventListener("click", () => copyText(String(m.body || ""), "Message copied"));
  right.appendChild(time);
  right.appendChild(copy);
  head.appendChild(who);
  head.appendChild(right);

  const body = document.createElement("pre");
  body.className = "text-xs text-zinc-200 font-mono whitespace-pre-wrap break-words selectable";
  body.textContent = String(m.body || "");

  card.appendChild(head);
  card.appendChild(body);
  return card;
}

/* ---- polling ---- */

function schedulePoll(delay) {
  clearTimeout(qs.pollTimer);
  if (!qs.room) return;
  const wait = typeof delay === "number" ? delay : (document.hidden ? POLL_HIDDEN_MS : POLL_ACTIVE_MS);
  qs.pollTimer = setTimeout(poll, wait);
}

async function poll() {
  if (!qs.room || qs.polling) return;
  qs.polling = true;
  let more = false;
  try {
    const r = await rpc("qs_get", { p_code: qs.room, p_key: qs.key, p_since: qs.since, p_known_rev: qs.padRev });
    if (!r.ok) {
      handleRoomError(r.error);
      return;
    }
    updateBadges(r.saved, r.has_key);
    applyMessages(r.messages || []);
    more = (r.messages || []).length >= 200;

    const typing = Date.now() - qs.lastTypeAt < TYPING_GRACE_MS;
    if (r.pad !== null && r.pad !== undefined && r.pad_rev !== qs.padRev && !qs.dirty && !typing) {
      const ta = $("pad");
      const pos = ta.selectionStart;
      ta.value = r.pad;
      ta.selectionStart = ta.selectionEnd = Math.min(pos, r.pad.length);
      qs.padRev = r.pad_rev;
      updatePadMeta(r.pad_author);
      setStatus("Updated by " + (r.pad_author || "another user"));
    } else if (!qs.dirty) {
      setStatus("Synced");
    }
  } catch (_) {
    setStatus("Offline, retrying...", true);
  } finally {
    qs.polling = false;
    if (qs.room) schedulePoll(more ? 0 : undefined);
  }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && qs.room) schedulePoll(0);
});

/* ---- shared pad ---- */

function schedulePadSave(delay) {
  clearTimeout(qs.saveTimer);
  qs.saveTimer = setTimeout(savePad, typeof delay === "number" ? delay : PAD_SAVE_DELAY_MS);
}

async function savePad() {
  if (!qs.room || !qs.dirty || qs.saving) return;
  qs.saving = true;
  const text = $("pad").value;
  try {
    const r = await rpc("qs_set_pad", { p_code: qs.room, p_key: qs.key, p_text: text, p_author: qs.name });
    if (!r.ok) {
      handleRoomError(r.error);
      return;
    }
    qs.padRev = r.pad_rev;
    if ($("pad").value === text) {
      qs.dirty = false;
      setStatus("Saved");
      updatePadMeta(qs.name);
    } else {
      schedulePadSave();
    }
  } catch (_) {
    setStatus("Save failed, retrying...", true);
    schedulePadSave(3000);
  } finally {
    qs.saving = false;
  }
}

$("pad").addEventListener("input", () => {
  if ($("pad").value.length > MAX_PAD_CHARS) {
    $("pad").value = $("pad").value.slice(0, MAX_PAD_CHARS);
    showToast("Shared text is limited to 200,000 characters");
  }
  qs.dirty = true;
  qs.lastTypeAt = Date.now();
  setStatus("Saving...");
  updatePadMeta(qs.name);
  schedulePadSave();
});

$("btn-copy-pad").addEventListener("click", () => copyText($("pad").value, "Shared text copied"));

$("btn-download-pad").addEventListener("click", () => {
  const blob = new Blob([$("pad").value], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `quickshare-${qs.room || "room"}.txt`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

$("btn-clear-pad").addEventListener("click", () => {
  $("pad").value = "";
  $("pad").dispatchEvent(new Event("input"));
});

/* ---- messages ---- */

async function sendMessage() {
  const input = $("msg-input");
  const body = input.value.trim();
  if (!body || !qs.room) return;
  if (body.length > MAX_MESSAGE_CHARS) {
    showToast("Message is limited to 20,000 characters");
    return;
  }
  input.value = "";
  try {
    const r = await rpc("qs_post", { p_code: qs.room, p_key: qs.key, p_sender: qs.name, p_body: body });
    if (!r.ok) {
      input.value = body;
      handleRoomError(r.error);
      return;
    }
    schedulePoll(0);
  } catch (_) {
    input.value = body;
    showToast("Send failed. Check the connection.");
  }
}

$("msg-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

$("btn-send").addEventListener("click", sendMessage);

/* ---- room actions ---- */

$("btn-copy-code").addEventListener("click", () => copyText(qs.room || "", "Room code copied"));

$("btn-copy-link").addEventListener("click", () => {
  copyText(`${location.origin}${location.pathname}#${qs.room}`, "Room link copied");
});

$("btn-leave").addEventListener("click", leaveRoom);

$("btn-save-room").addEventListener("click", () => {
  $("save-form").classList.toggle("hidden");
  $("save-key").focus();
});

$("btn-cancel-save").addEventListener("click", () => $("save-form").classList.add("hidden"));

$("btn-confirm-save").addEventListener("click", async () => {
  const newKey = $("save-key").value;
  if (newKey.length < 4 || newKey.length > 64) {
    $("save-error").textContent = ERROR_TEXT.key_length;
    $("save-error").classList.remove("hidden");
    return;
  }
  $("save-error").classList.add("hidden");
  try {
    const r = await rpc("qs_save", { p_code: qs.room, p_key: qs.key, p_new_key: newKey });
    if (!r.ok) {
      $("save-error").textContent = ERROR_TEXT[r.error] || "Could not save the room.";
      $("save-error").classList.remove("hidden");
      return;
    }
    qs.key = newKey;
    $("save-key").value = "";
    updateBadges(true, true);
    showToast("Room saved permanently. Use the code and key to open it again.");
  } catch (_) {
    $("save-error").textContent = "Cannot reach the storage server.";
    $("save-error").classList.remove("hidden");
  }
});

$("btn-delete-room").addEventListener("click", async () => {
  if (!qs.deleteArmed) {
    qs.deleteArmed = true;
    $("btn-delete-room").textContent = "Click again to delete forever";
    setTimeout(() => {
      qs.deleteArmed = false;
      $("btn-delete-room").textContent = "Delete room";
    }, 4000);
    return;
  }
  try {
    const r = await rpc("qs_delete", { p_code: qs.room, p_key: qs.key });
    if (!r.ok) {
      handleRoomError(r.error);
      return;
    }
    showToast("Room deleted");
    leaveRoom();
  } catch (_) {
    showToast("Delete failed. Check the connection.");
  }
});

/* =============================== Startup =============================== */

(function init() {
  const savedName = readStore(NAME_KEY);
  if (savedName) $("name-input").value = savedName;
  renderRecent();

  if (!isConfigured()) {
    showView("setup");
    return;
  }
  showView("home");

  const hashCode = location.hash.replace("#", "");
  if (/^\d{6}$/.test(hashCode)) {
    $("code-input").value = hashCode;
    qs.name = getName();
    joinRoom(hashCode, null);
  }
})();
