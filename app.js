/*
 * BLACKBOX v3 application logic
 * Sections: configuration, utilities, crypto, transport (BroadcastChannel + MQTT relays),
 * presence / members, WebRTC (perfect negotiation), screen share, editors, chat, UI wiring.
 */
"use strict";

/* ============================ Configuration ============================ */

const RELAY_URLS = [
  "wss://broker.emqx.io:8084/mqtt",
  "wss://broker.hivemq.com:8884/mqtt",
  "wss://test.mosquitto.org:8081/mqtt"
];

const RTC_CONFIG = {
  iceServers: [
    { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
    {
      urls: [
        "turn:openrelay.metered.ca:80",
        "turn:openrelay.metered.ca:443",
        "turn:openrelay.metered.ca:443?transport=tcp"
      ],
      username: "openrelayproject",
      credential: "openrelayproject"
    }
  ]
};

const KDF_ITERATIONS = 310000;
const CHUNK_SIZE = 24000;
const PRESENCE_INTERVAL_MS = 5000;
const PEER_TIMEOUT_MS = 35000;
const MAX_VIDEO_BYTES = 700 * 1024;
const MAX_GIF_SVG_BYTES = 300 * 1024;
const MAX_IMAGE_DIMENSION = 1280;

/* ============================== Utilities ============================== */

const $ = (id) => document.getElementById(id);

function randomId(len) {
  const bytes = window.crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes).map((b) => (b % 36).toString(36)).join("");
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (s) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[s]));
}

function refreshIcons() {
  if (window.lucide && typeof window.lucide.createIcons === "function") {
    try { window.lucide.createIcons(); } catch (_) {}
  }
}

function showToast(msg) {
  const toast = $("toast");
  $("toast-msg").textContent = msg;
  toast.classList.remove("hidden");
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => toast.classList.add("hidden"), 3000);
}

function bytesToB64(bytes) {
  let s = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(s);
}

function b64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function sha256Hex(text) {
  const digest = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function initialsOf(name) {
  return (String(name || "U").trim().slice(0, 2) || "U").toUpperCase();
}

function nowTime() {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function appendSystemNote(text) {
  const wrap = document.createElement("div");
  wrap.className = "text-[11px] font-mono text-center text-zinc-400 bg-white/[0.03] border border-white/[0.07] rounded-xl py-1.5 px-2.5";
  wrap.textContent = text;
  $("feed-messages").appendChild(wrap);
  $("feed-messages").scrollTop = $("feed-messages").scrollHeight;
}

/* =============================== State ================================= */

const state = {
  alias: "",
  roomId: "",
  passphrase: "",
  cryptoKey: null,
  fingerprint: "0000-0000",
  userId: "u_" + randomId(8),
  activeTab: "code",
  pendingMedia: null,
  screenStream: null,
  localAVStream: null,
  micEnabled: false,
  camEnabled: false,
  deafened: false,
  audioCtx: null,
  micMeterTimer: null,
  conns: {},
  peers: {},
  remoteScreen: null,
  simInterval: null,
  code: { rev: 0, author: "" },
  doc: { rev: 0, author: "" },
  unread: 0,
  runListener: null,
  runTimer: null
};

/* ============================== Crypto ================================= */

const CryptoVault = {
  async deriveKey(passphrase, roomId) {
    const enc = new TextEncoder();
    const material = await window.crypto.subtle.importKey(
      "raw", enc.encode(passphrase), "PBKDF2", false, ["deriveBits"]
    );
    const salt = enc.encode("Blackbox-Vault-v3::" + roomId.toLowerCase());
    const bits = await window.crypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations: KDF_ITERATIONS, hash: "SHA-256" },
      material,
      256
    );
    const key = await window.crypto.subtle.importKey(
      "raw", bits, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]
    );
    const label = enc.encode("bbx-fingerprint::");
    const joined = new Uint8Array(label.length + bits.byteLength);
    joined.set(label, 0);
    joined.set(new Uint8Array(bits), label.length);
    const digest = new Uint8Array(await window.crypto.subtle.digest("SHA-256", joined));
    const hex = Array.from(digest.slice(0, 4)).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
    return { key, fp: `${hex.slice(0, 4)}-${hex.slice(4, 8)}` };
  },

  async encrypt(plainText, aad) {
    if (!state.cryptoKey) throw new Error("Key not derived");
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const enc = new TextEncoder();
    const cipher = await window.crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: enc.encode(aad) },
      state.cryptoKey,
      enc.encode(plainText)
    );
    return { iv: bytesToB64(iv), data: bytesToB64(new Uint8Array(cipher)) };
  },

  async decrypt(payload, aad) {
    if (!state.cryptoKey || !payload || typeof payload.iv !== "string" || typeof payload.data !== "string") return null;
    try {
      const plain = await window.crypto.subtle.decrypt(
        { name: "AES-GCM", iv: b64ToBytes(payload.iv), additionalData: new TextEncoder().encode(aad) },
        state.cryptoKey,
        b64ToBytes(payload.data)
      );
      return new TextDecoder().decode(plain);
    } catch (_) {
      return null;
    }
  }
};

/* ============================== Transport ============================== */

const Transport = {
  channel: null,
  relays: [],
  seen: new Map(),
  partials: new Map(),
  topic: "",
  byePacket: null,
  warnedSenders: new Set(),

  aad(type, senderId, targetId) {
    return `bbx3|${type}|${senderId}|${targetId || ""}`;
  },

  markSeen(id) {
    this.seen.set(id, Date.now());
    if (this.seen.size > 5000) {
      const keys = Array.from(this.seen.keys()).slice(0, 2500);
      keys.forEach((k) => this.seen.delete(k));
    }
  },

  async init() {
    const topicHash = (await sha256Hex("bbx-topic::" + state.roomId)).slice(0, 32);
    this.topic = "blackbox/v3/" + topicHash;

    if ("BroadcastChannel" in window) {
      this.channel = new BroadcastChannel("blackbox_v3_" + topicHash);
      this.channel.onmessage = (ev) => this.handleIncomingPacket(ev.data);
    }

    await this.prepareBye();
    this.connectRelays();
    this.broadcastPresence();

    setInterval(() => this.broadcastPresence(), PRESENCE_INTERVAL_MS);
    setInterval(() => this.housekeeping(), 5000);
    window.addEventListener("pagehide", () => this.sendBye());
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) this.broadcastPresence();
    });
  },

  connectRelays() {
    if (!window.mqtt) {
      updateRelayStatus();
      appendSystemNote("Relay library failed to load. Only tabs in this browser can sync.");
      return;
    }
    RELAY_URLS.forEach((url) => {
      const entry = { url, connected: false, client: null };
      try {
        const client = window.mqtt.connect(url, {
          clientId: "bbx_" + state.userId + "_" + randomId(4),
          clean: true,
          reconnectPeriod: 4000,
          connectTimeout: 10000,
          keepalive: 30
        });
        client.on("connect", () => {
          client.subscribe(this.topic, { qos: 0 }, (err) => {
            if (err) return;
            entry.connected = true;
            updateRelayStatus();
            this.broadcastPresence();
          });
        });
        client.on("close", () => { entry.connected = false; updateRelayStatus(); });
        client.on("offline", () => { entry.connected = false; updateRelayStatus(); });
        client.on("error", () => {});
        client.on("message", (_topic, payload) => {
          try { this.receiveWire(JSON.parse(payload.toString())); } catch (_) {}
        });
        entry.client = client;
      } catch (_) {}
      this.relays.push(entry);
    });
    updateRelayStatus();
  },

  publishRaw(text) {
    this.relays.forEach((r) => {
      if (r.connected && r.client) {
        try { r.client.publish(this.topic, text, { qos: 0 }); } catch (_) {}
      }
    });
  },

  publishWire(packet) {
    const json = JSON.stringify(packet);
    if (json.length <= CHUNK_SIZE) {
      this.publishRaw(json);
      return;
    }
    const n = Math.ceil(json.length / CHUNK_SIZE);
    for (let i = 0; i < n; i++) {
      this.publishRaw(JSON.stringify({ c: 1, id: packet.id, i, n, d: json.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE) }));
    }
  },

  receiveWire(msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.c === 1) {
      if (typeof msg.id !== "string" || !Number.isInteger(msg.i) || !Number.isInteger(msg.n)) return;
      if (msg.n < 1 || msg.n > 800 || msg.i < 0 || msg.i >= msg.n || typeof msg.d !== "string") return;
      const chunkKey = msg.id + "#" + msg.i;
      if (this.seen.has(chunkKey)) return;
      this.markSeen(chunkKey);
      let p = this.partials.get(msg.id);
      if (!p) {
        p = { parts: new Array(msg.n), got: 0, ts: Date.now() };
        this.partials.set(msg.id, p);
      }
      if (p.parts[msg.i] === undefined) {
        p.parts[msg.i] = msg.d;
        p.got++;
      }
      if (p.got === msg.n) {
        this.partials.delete(msg.id);
        try { this.handleIncomingPacket(JSON.parse(p.parts.join(""))); } catch (_) {}
      }
      return;
    }
    this.handleIncomingPacket(msg);
  },

  async send(type, plainText, targetId = null) {
    if (!state.cryptoKey) return;
    const id = "pkt_" + Date.now().toString(36) + "_" + randomId(6);
    const payload = await CryptoVault.encrypt(plainText, this.aad(type, state.userId, targetId));
    const packet = { id, senderId: state.userId, targetId, type, payload, ts: Date.now() };
    this.markSeen(id);
    if (this.channel) {
      try { this.channel.postMessage(packet); } catch (_) {}
    }
    this.publishWire(packet);
  },

  async prepareBye() {
    const id = "bye_" + randomId(10);
    const payload = await CryptoVault.encrypt("bye", this.aad("bye", state.userId, null));
    this.byePacket = { id, senderId: state.userId, targetId: null, type: "bye", payload, ts: Date.now() };
  },

  sendBye() {
    if (!this.byePacket) return;
    if (this.channel) {
      try { this.channel.postMessage(this.byePacket); } catch (_) {}
    }
    this.publishRaw(JSON.stringify(this.byePacket));
  },

  async broadcastPresence() {
    if (!state.cryptoKey) return;
    try {
      await this.send("presence", JSON.stringify({
        alias: state.alias,
        tab: state.activeTab,
        mic: state.micEnabled,
        cam: state.camEnabled,
        screen: !!state.screenStream
      }));
    } catch (_) {}
    renderPresence();
  },

  async sendStateSync(peerId) {
    if (state.code.rev === 0 && state.doc.rev === 0) return;
    await this.send("state_sync", JSON.stringify({
      code: { code: $("code-editor").value, lang: $("code-lang").value, rev: state.code.rev, author: state.code.author },
      doc: { text: $("doc-editor").value, rev: state.doc.rev, author: state.doc.author }
    }), peerId);
  },

  housekeeping() {
    const now = Date.now();
    Object.entries(state.peers).forEach(([id, p]) => {
      if (!p.isSim && now - p.lastSeen > PEER_TIMEOUT_MS) removePeer(id);
    });
    this.partials.forEach((p, id) => {
      if (now - p.ts > 60000) this.partials.delete(id);
    });
  },

  warnUndecryptable(senderId) {
    if (this.warnedSenders.has(senderId)) return;
    this.warnedSenders.add(senderId);
    appendSystemNote("A participant in this room is using a different key. Their data cannot be decrypted. Compare the FP values.");
  },

  async handleIncomingPacket(pkt) {
    if (!pkt || typeof pkt.id !== "string" || typeof pkt.senderId !== "string" ||
        typeof pkt.type !== "string" || !pkt.payload) return;
    if (pkt.senderId === state.userId) return;
    if (this.seen.has(pkt.id)) return;
    this.markSeen(pkt.id);
    if (pkt.targetId && pkt.targetId !== state.userId) return;
    if (!state.cryptoKey) return;

    const plain = await CryptoVault.decrypt(pkt.payload, this.aad(pkt.type, pkt.senderId, pkt.targetId));
    if (plain === null) {
      this.warnUndecryptable(pkt.senderId);
      return;
    }
    try {
      await this.dispatch(pkt, plain);
    } catch (err) {
      console.warn("Packet handling error:", pkt.type, err);
    }
  },

  async dispatch(pkt, plain) {
    const senderId = pkt.senderId;
    switch (pkt.type) {
      case "presence": {
        const meta = JSON.parse(plain);
        const isNew = !state.peers[senderId];
        state.peers[senderId] = {
          alias: String(meta.alias || "Guest").slice(0, 24),
          tab: String(meta.tab || ""),
          mic: !!meta.mic,
          cam: !!meta.cam,
          screen: !!meta.screen,
          lastSeen: Date.now()
        };
        if (isNew) onPeerJoined(senderId);
        if (state.conns[senderId]) WebRTCAV.renderRemote(state.conns[senderId]);
        renderPresence();
        break;
      }
      case "bye":
        removePeer(senderId);
        break;
      case "state_sync": {
        const data = JSON.parse(plain);
        if (data.code) applyRemoteCode(data.code, senderId, true);
        if (data.doc) applyRemoteDoc(data.doc, true);
        break;
      }
      case "code":
        applyRemoteCode(JSON.parse(plain), senderId, false);
        break;
      case "doc":
        applyRemoteDoc(JSON.parse(plain), false);
        break;
      case "chat":
        renderMessage(JSON.parse(plain), false);
        break;
      case "rtc_signal":
        await WebRTCAV.handleSignal(senderId, JSON.parse(plain));
        break;
      case "screen_signal":
        handleScreenSignal(JSON.parse(plain), senderId);
        break;
      default:
        break;
    }
  }
};

function updateRelayStatus() {
  const total = Transport.relays.length;
  const up = Transport.relays.filter((r) => r.connected).length;
  const dot = $("relay-dot");
  const label = $("relay-label");
  if (!dot || !label) return;
  if (!window.mqtt) {
    dot.className = "w-2 h-2 rounded-full bg-vault-crimson";
    label.textContent = "Local only";
  } else if (up === 0) {
    dot.className = "w-2 h-2 rounded-full bg-vault-amber animate-pulse";
    label.textContent = "Connecting";
  } else {
    dot.className = "w-2 h-2 rounded-full bg-vault-emerald";
    label.textContent = `Online ${up}/${total}`;
  }
}

/* ========================= Presence and members ======================== */

const AVATAR_COLORS = ["bg-indigo-600", "bg-emerald-600", "bg-cyan-600", "bg-purple-600", "bg-amber-600"];
const TAB_LABELS = { code: "Code Studio", docs: "Write & Read", av: "Voice & Video", screen: "Live Screen" };

function renderPresence() {
  if (!$("members-list")) return;
  const members = [{
    id: state.userId, alias: state.alias, self: true, tab: state.activeTab,
    mic: state.micEnabled, cam: state.camEnabled, screen: !!state.screenStream
  }];
  Object.entries(state.peers).forEach(([id, p]) => members.push(Object.assign({ id }, p)));

  const strip = $("presence-list");
  strip.innerHTML = "";
  members.slice(0, 4).forEach((m, idx) => {
    const badge = document.createElement("div");
    badge.className = `w-6 h-6 rounded-full ${AVATAR_COLORS[idx % AVATAR_COLORS.length]} ring-2 ring-obsidian-900 flex items-center justify-center text-[9px] font-bold text-white`;
    badge.textContent = initialsOf(m.alias);
    strip.appendChild(badge);
  });
  $("members-count").textContent = String(members.length);

  const list = $("members-list");
  list.innerHTML = "";
  members.forEach((m, idx) => {
    const flags = [m.mic ? "MIC" : null, m.cam ? "CAM" : null, m.screen ? "SCREEN" : null].filter(Boolean).join(" · ");
    const row = document.createElement("div");
    row.className = "flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-white/[0.04]";
    row.innerHTML = `
      <div class="w-7 h-7 rounded-full ${AVATAR_COLORS[idx % AVATAR_COLORS.length]} flex items-center justify-center text-[10px] font-bold text-white shrink-0">${escapeHtml(initialsOf(m.alias))}</div>
      <div class="min-w-0 flex-1">
        <div class="text-xs text-white truncate">${escapeHtml(m.alias || "Guest")}${m.self ? ' <span class="text-zinc-500">(you)</span>' : ""}</div>
        <div class="text-[10px] font-mono text-zinc-500 truncate">${escapeHtml(TAB_LABELS[m.tab] || "Online")}${flags ? " · " + escapeHtml(flags) : ""}</div>
      </div>`;
    list.appendChild(row);
  });
}

function onPeerJoined(peerId) {
  const p = state.peers[peerId];
  appendSystemNote(`${p.alias} joined the room`);
  showToast(`${p.alias} joined the room`);
  Transport.broadcastPresence();
  Transport.sendStateSync(peerId);
  if (state.localAVStream || state.screenStream) WebRTCAV.ensureConnection(peerId);
}

function removePeer(peerId) {
  const p = state.peers[peerId];
  if (!p) return;
  delete state.peers[peerId];
  appendSystemNote(`${p.alias} left the room`);
  WebRTCAV.removeConn(peerId);
  renderPresence();
}

/* ============================ Voice and video ============================ */

const RemoteMeters = {
  ctx: null,
  nodes: {},
  timer: null,

  watch(peerId, stream) {
    if (!stream.getAudioTracks().length) return;
    if (this.nodes[peerId] && this.nodes[peerId].streamId === stream.id) return;
    this.unwatch(peerId);
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this.ctx = this.ctx || new Ctx();
      if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
      const src = this.ctx.createMediaStreamSource(stream);
      const analyser = this.ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      this.nodes[peerId] = { streamId: stream.id, src, analyser, data: new Uint8Array(analyser.frequencyBinCount) };
      if (!this.timer) this.timer = setInterval(() => this.tick(), 120);
    } catch (_) {}
  },

  unwatch(peerId) {
    const n = this.nodes[peerId];
    if (!n) return;
    try { n.src.disconnect(); } catch (_) {}
    delete this.nodes[peerId];
    const tile = document.getElementById(`remote-tile-${peerId}`);
    if (tile) tile.classList.remove("speaking-ring");
  },

  tick() {
    Object.entries(this.nodes).forEach(([peerId, n]) => {
      n.analyser.getByteFrequencyData(n.data);
      let sum = 0;
      for (let i = 0; i < n.data.length; i++) sum += n.data[i];
      const level = (sum / n.data.length) * 2.2;
      const tile = document.getElementById(`remote-tile-${peerId}`);
      if (tile) tile.classList.toggle("speaking-ring", level > 18);
    });
  }
};

const WebRTCAV = {
  roles() {
    const r = {};
    if (state.localAVStream) r[state.localAVStream.id] = "av";
    if (state.screenStream) r[state.screenStream.id] = "screen";
    return r;
  },

  getConn(peerId) {
    if (state.conns[peerId]) return state.conns[peerId];
    const pc = new RTCPeerConnection(RTC_CONFIG);
    const conn = {
      pc, peerId,
      polite: state.userId < peerId,
      makingOffer: false,
      ignoreOffer: false,
      queued: [],
      roles: {},
      streams: {}
    };
    state.conns[peerId] = conn;

    pc.onnegotiationneeded = async () => {
      try {
        conn.makingOffer = true;
        await pc.setLocalDescription();
        await Transport.send("rtc_signal", JSON.stringify({
          kind: "description", description: pc.localDescription, roles: this.roles()
        }), peerId);
      } catch (_) {
      } finally {
        conn.makingOffer = false;
      }
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        Transport.send("rtc_signal", JSON.stringify({ kind: "candidate", candidate: ev.candidate }), peerId);
      }
    };

    pc.ontrack = (ev) => {
      const stream = ev.streams[0] || new MediaStream([ev.track]);
      conn.streams[stream.id] = stream;
      const refresh = () => this.renderRemote(conn);
      ev.track.addEventListener("mute", refresh);
      ev.track.addEventListener("unmute", refresh);
      ev.track.addEventListener("ended", refresh);
      stream.addEventListener("removetrack", refresh);
      this.renderRemote(conn);
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === "failed") {
        try { pc.restartIce(); } catch (_) {}
      }
    };

    return conn;
  },

  ensureConnection(peerId) {
    if (!state.peers[peerId] || state.peers[peerId].isSim) return null;
    const conn = this.getConn(peerId);
    this.syncTracks(conn);
    return conn;
  },

  connectAll() {
    Object.keys(state.peers).forEach((id) => this.ensureConnection(id));
  },

  syncTracks(conn) {
    const pc = conn.pc;
    const wanted = [];
    if (state.localAVStream) state.localAVStream.getTracks().forEach((t) => wanted.push([t, state.localAVStream]));
    if (state.screenStream) state.screenStream.getTracks().forEach((t) => wanted.push([t, state.screenStream]));
    pc.getSenders().forEach((s) => {
      if (s.track && !wanted.some(([t]) => t === s.track)) {
        try { pc.removeTrack(s); } catch (_) {}
      }
    });
    wanted.forEach(([track, stream]) => {
      if (!pc.getSenders().some((s) => s.track === track)) {
        try { pc.addTrack(track, stream); } catch (_) {}
      }
    });
  },

  syncAll() {
    Object.values(state.conns).forEach((c) => this.syncTracks(c));
  },

  async handleSignal(peerId, signal) {
    if (signal.kind === "hangup") {
      this.removeConn(peerId);
      return;
    }
    const conn = this.getConn(peerId);
    const pc = conn.pc;

    if (signal.kind === "description" && signal.description) {
      if (signal.roles && typeof signal.roles === "object") Object.assign(conn.roles, signal.roles);
      const desc = signal.description;
      const collision = desc.type === "offer" && (conn.makingOffer || pc.signalingState !== "stable");
      conn.ignoreOffer = !conn.polite && collision;
      if (conn.ignoreOffer) return;
      await pc.setRemoteDescription(desc);
      while (conn.queued.length) {
        const c = conn.queued.shift();
        try { await pc.addIceCandidate(c); } catch (_) {}
      }
      if (desc.type === "offer") {
        await pc.setLocalDescription();
        await Transport.send("rtc_signal", JSON.stringify({
          kind: "description", description: pc.localDescription, roles: this.roles()
        }), peerId);
      }
      this.renderRemote(conn);
    } else if (signal.kind === "candidate" && signal.candidate) {
      if (!pc.remoteDescription) {
        conn.queued.push(signal.candidate);
        return;
      }
      try {
        await pc.addIceCandidate(signal.candidate);
      } catch (_) {
        if (!conn.ignoreOffer) { /* candidate rejected for a superseded negotiation */ }
      }
    }
  },

  removeConn(peerId, notify = false) {
    const conn = state.conns[peerId];
    if (notify && conn) {
      Transport.send("rtc_signal", JSON.stringify({ kind: "hangup" }), peerId);
    }
    if (conn) {
      try { conn.pc.close(); } catch (_) {}
      delete state.conns[peerId];
    }
    RemoteMeters.unwatch(peerId);
    this.removeTile(peerId);
    if (state.remoteScreen && state.remoteScreen.peerId === peerId) clearRemoteScreen();
  },

  /* ---- remote rendering ---- */

  renderRemote(conn) {
    const peerId = conn.peerId;
    Object.entries(conn.streams).forEach(([id, s]) => {
      if (s.getTracks().length && s.getTracks().every((t) => t.readyState === "ended")) delete conn.streams[id];
    });
    const streams = Object.values(conn.streams);
    const live = (s) => s.getTracks().some((t) => t.readyState === "live");

    const avStreams = streams.filter((s) => (conn.roles[s.id] || "av") === "av" && live(s));
    const screenStreams = streams.filter((s) => conn.roles[s.id] === "screen" && live(s));

    if (avStreams.length && !state.deafened) {
      const stream = avStreams[avStreams.length - 1];
      const tile = this.ensureTile(peerId);
      const alias = (state.peers[peerId] && state.peers[peerId].alias) || "Collaborator";
      tile.querySelectorAll(".remote-name").forEach((el) => { el.textContent = alias; });
      tile.querySelector(".remote-initials").textContent = initialsOf(alias);
      const video = tile.querySelector("video");
      const audio = tile.querySelector("audio");
      video.muted = true;
      if (video.srcObject !== stream) video.srcObject = stream;
      if (audio.srcObject !== stream) audio.srcObject = stream;
      audio.play().catch(() => {});
      const hasVideo = stream.getVideoTracks().some((t) => t.readyState === "live" && !t.muted);
      const hasAudio = stream.getAudioTracks().some((t) => t.readyState === "live");
      video.classList.toggle("hidden", !hasVideo);
      tile.querySelector(".remote-avatar").classList.toggle("hidden", hasVideo);
      tile.querySelector(".remote-state").textContent = hasAudio ? "Encrypted audio connected" : "Video only";
      RemoteMeters.watch(peerId, stream);
    } else {
      RemoteMeters.unwatch(peerId);
      this.removeTile(peerId);
    }

    const withVideo = screenStreams.filter((s) => s.getVideoTracks().length);
    if (withVideo.length) {
      showRemoteScreen(peerId, withVideo[withVideo.length - 1]);
    } else if (state.remoteScreen && state.remoteScreen.peerId === peerId) {
      clearRemoteScreen();
    }
  },

  ensureTile(peerId) {
    let tile = document.getElementById(`remote-tile-${peerId}`);
    if (tile) return tile;
    const alias = (state.peers[peerId] && state.peers[peerId].alias) || "Collaborator";
    tile = document.createElement("div");
    tile.id = `remote-tile-${peerId}`;
    tile.className = "remote-av-tile relative rounded-2xl glass-panel border-vault-emerald/40 overflow-hidden flex flex-col items-center justify-center min-h-[230px]";
    tile.innerHTML = `
      <video class="hidden w-full h-full object-cover" autoplay playsinline muted></video>
      <audio autoplay></audio>
      <div class="remote-avatar flex flex-col items-center gap-3 p-6 text-center">
        <div class="remote-initials w-20 h-20 rounded-full bg-vault-emerald/20 border-2 border-vault-emerald flex items-center justify-center text-2xl font-bold text-white">${escapeHtml(initialsOf(alias))}</div>
        <div>
          <div class="remote-name text-sm font-semibold text-white">${escapeHtml(alias)}</div>
          <div class="remote-state text-[11px] font-mono text-vault-emerald mt-0.5">Connecting audio...</div>
        </div>
      </div>
      <div class="absolute bottom-3 left-3 right-3 flex items-center justify-between pointer-events-none">
        <span class="px-2.5 py-1 rounded-lg bg-black/75 backdrop-blur-md text-[11px] font-mono text-white flex items-center gap-1.5 border border-white/10">
          <span class="w-2 h-2 rounded-full bg-vault-emerald"></span>
          <span class="remote-name">${escapeHtml(alias)}</span>
        </span>
      </div>`;
    $("av-grid").appendChild(tile);
    $("remote-av-empty").classList.add("hidden");
    return tile;
  },

  removeTile(peerId) {
    const el = document.getElementById(`remote-tile-${peerId}`);
    if (el) el.remove();
    updateRemoteEmpty();
  },

  /* ---- local media ---- */

  async toggleAV({ wantAudio = null, wantVideo = null }) {
    const nextMic = wantAudio !== null ? wantAudio : state.micEnabled;
    const nextCam = wantVideo !== null ? wantVideo : state.camEnabled;

    if (!nextMic && !nextCam) {
      this.stopAllAV();
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast("Camera and microphone require HTTPS");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: nextMic ? { echoCancellation: true, noiseSuppression: true } : false,
        video: nextCam ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" } : false
      });
      if (state.localAVStream) state.localAVStream.getTracks().forEach((t) => t.stop());
      state.localAVStream = stream;
      state.micEnabled = nextMic;
      state.camEnabled = nextCam;
      state.deafened = false;

      this.updateLocalUI();
      if (nextMic) this.startMicLevelMeter(stream);
      else this.stopMicLevelMeter();

      this.connectAll();
      this.syncAll();
      Object.values(state.conns).forEach((c) => this.renderRemote(c));
      Transport.broadcastPresence();
      showToast(nextCam ? "Video and voice active" : "Voice active");
    } catch (_) {
      showToast("Camera or microphone permission denied or unavailable");
    }
  },

  stopAllAV() {
    if (state.localAVStream) {
      state.localAVStream.getTracks().forEach((t) => t.stop());
      state.localAVStream = null;
    }
    state.micEnabled = false;
    state.camEnabled = false;
    state.deafened = true;
    this.stopMicLevelMeter();

    if (state.screenStream || state.remoteScreen) {
      this.syncAll();
      Object.values(state.conns).forEach((c) => this.renderRemote(c));
    } else {
      Object.keys(state.conns).forEach((id) => this.removeConn(id, true));
    }
    document.querySelectorAll(".remote-av-tile:not(#remote-tile-sim)").forEach((el) => el.remove());
    updateRemoteEmpty();
    this.updateLocalUI();
    Transport.broadcastPresence();
    showToast("Left voice and video");
  },

  updateLocalUI() {
    const active = state.micEnabled || state.camEnabled;
    const localVideo = $("local-video");
    const localAvatar = $("local-av-avatar");
    const pipBar = $("pip-call-bar");
    const pipVideo = $("pip-local-video");
    const pipIcon = $("pip-audio-icon");

    $("local-av-name").textContent = `${state.alias} (You)`;
    $("local-tile-label").textContent = `${state.alias} (You)`;
    $("local-avatar-circle").textContent = initialsOf(state.alias || "ME");

    if (state.camEnabled && state.localAVStream) {
      localVideo.srcObject = state.localAVStream;
      localVideo.classList.remove("hidden");
      localAvatar.classList.add("hidden");
      pipVideo.srcObject = state.localAVStream;
      pipVideo.classList.remove("hidden");
      pipIcon.classList.add("hidden");
    } else {
      localVideo.srcObject = null;
      localVideo.classList.add("hidden");
      localAvatar.classList.remove("hidden");
      pipVideo.srcObject = null;
      pipVideo.classList.add("hidden");
      pipIcon.classList.remove("hidden");
    }

    $("btn-quick-mic").innerHTML = state.micEnabled
      ? `<i data-lucide="mic" class="w-3.5 h-3.5 text-vault-emerald"></i>`
      : `<i data-lucide="mic-off" class="w-3.5 h-3.5 text-zinc-400"></i>`;
    $("btn-quick-cam").innerHTML = state.camEnabled
      ? `<i data-lucide="video" class="w-3.5 h-3.5 text-cyan-400"></i>`
      : `<i data-lucide="video-off" class="w-3.5 h-3.5 text-zinc-400"></i>`;
    $("local-mic-badge").innerHTML = state.micEnabled
      ? `<i data-lucide="mic" class="w-3.5 h-3.5 text-vault-emerald"></i>`
      : `<i data-lucide="mic-off" class="w-3.5 h-3.5 text-vault-crimson"></i>`;

    $("local-tile-dot").className = `w-2 h-2 rounded-full ${active ? "bg-vault-emerald" : "bg-zinc-500"}`;
    $("local-av-state").textContent = `${state.micEnabled ? "Mic Live" : "Mic Off"} • ${state.camEnabled ? "Camera Live" : "Camera Off"}`;

    if (active) {
      $("av-status-pill").textContent = state.camEnabled ? "VIDEO + VOICE LIVE" : "VOICE LIVE";
      $("av-status-pill").className = "px-2.5 py-0.5 rounded-full text-[11px] font-mono bg-vault-emerald/20 text-vault-emerald border border-vault-emerald/40";
      $("av-live-badge").classList.remove("hidden");
      $("btn-leave-av").classList.remove("hidden");
      $("label-join-voice").textContent = state.micEnabled ? "Mute Mic" : "Enable Mic";
      $("label-join-video").textContent = state.camEnabled ? "Stop Camera" : "Enable Camera";
    } else {
      $("av-status-pill").textContent = "AV STANDBY";
      $("av-status-pill").className = "px-2.5 py-0.5 rounded-full text-[11px] font-mono bg-white/[0.05] text-zinc-400 border border-white/10";
      $("av-live-badge").classList.add("hidden");
      $("btn-leave-av").classList.add("hidden");
      $("label-join-voice").textContent = "Join Voice Call";
      $("label-join-video").textContent = "Start Video Call";
    }

    if (active && state.activeTab !== "av") {
      pipBar.classList.remove("hidden");
      $("pip-subtext").textContent = `${state.micEnabled ? "Voice On" : "Muted"} • ${state.camEnabled ? "Cam On" : "Audio Only"}`;
    } else {
      pipBar.classList.add("hidden");
    }
    refreshIcons();
  },

  startMicLevelMeter(stream) {
    this.stopMicLevelMeter();
    if (!stream.getAudioTracks().length) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      state.audioCtx = new Ctx();
      const source = state.audioCtx.createMediaStreamSource(stream);
      const analyser = state.audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      state.micMeterTimer = setInterval(() => {
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const pct = Math.min(100, Math.round((sum / data.length) * 2.2));
        $("local-mic-bar").style.width = pct + "%";
        $("local-av-tile").classList.toggle("speaking-ring", pct > 18);
      }, 80);
    } catch (_) {}
  },

  stopMicLevelMeter() {
    clearInterval(state.micMeterTimer);
    if (state.audioCtx) {
      state.audioCtx.close().catch(() => {});
      state.audioCtx = null;
    }
    $("local-mic-bar").style.width = "0%";
    $("local-av-tile").classList.remove("speaking-ring");
  }
};

function updateRemoteEmpty() {
  const hasTiles = document.querySelectorAll(".remote-av-tile").length > 0;
  $("remote-av-empty").classList.toggle("hidden", hasTiles);
}

function resumeMedia() {
  document.querySelectorAll(".remote-av-tile audio").forEach((a) => { if (a.paused) a.play().catch(() => {}); });
  const sv = $("screen-video");
  if (sv && sv.srcObject && sv.paused) sv.play().catch(() => {});
  if (RemoteMeters.ctx && RemoteMeters.ctx.state === "suspended") RemoteMeters.ctx.resume().catch(() => {});
}
document.addEventListener("click", resumeMedia);

/* ============================== Screen share ============================= */

function setScreenPill(text, cls) {
  const pill = $("screen-status-pill");
  pill.textContent = text;
  pill.className = `px-2.5 py-0.5 rounded-full text-[11px] font-mono ${cls}`;
}

const PILL_IDLE = "bg-white/[0.05] text-zinc-400 border border-white/10";
const PILL_LIVE = "bg-vault-emerald/20 text-vault-emerald border border-vault-emerald/40";
const PILL_SELF = "bg-vault-crimson/20 text-vault-crimson border border-vault-crimson/40";

function showRemoteScreen(peerId, stream) {
  if (state.screenStream) return;
  const alias = (state.peers[peerId] && state.peers[peerId].alias) || "Collaborator";
  const video = $("screen-video");
  state.remoteScreen = { peerId, streamId: stream.id };
  if (video.srcObject !== stream) video.srcObject = stream;
  video.muted = false;
  video.classList.remove("hidden");
  video.play().catch(() => {});
  $("screen-placeholder").classList.add("hidden");
  $("screen-sim-stream").classList.add("hidden");
  setScreenPill("PEER LIVE", PILL_LIVE);
  $("screen-presenter-label").textContent = `${alias} is sharing their screen`;
  $("screen-live-badge").classList.remove("hidden");
}

function clearRemoteScreen() {
  state.remoteScreen = null;
  if (state.screenStream) return;
  const video = $("screen-video");
  video.srcObject = null;
  video.classList.add("hidden");
  $("screen-placeholder").classList.remove("hidden");
  setScreenPill("STANDBY", PILL_IDLE);
  $("screen-presenter-label").textContent = "No active screen broadcast";
  $("screen-live-badge").classList.add("hidden");
}

async function startScreenShare() {
  if (state.screenStream) {
    stopScreenShare();
    return;
  }
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      throw new Error("Screen capture API unavailable in this context");
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: true });
    state.screenStream = stream;
    state.remoteScreen = null;

    const videoEl = $("screen-video");
    videoEl.srcObject = stream;
    videoEl.muted = true;
    videoEl.classList.remove("hidden");
    videoEl.play().catch(() => {});
    $("screen-placeholder").classList.add("hidden");
    $("screen-sim-stream").classList.add("hidden");
    setScreenPill("LIVE BROADCAST", PILL_SELF);
    $("screen-presenter-label").textContent = `Sharing live screen as ${state.alias}`;
    $("label-share-screen").textContent = "Stop Sharing";
    $("screen-live-badge").classList.remove("hidden");

    stream.getVideoTracks()[0].onended = () => stopScreenShare();

    await Transport.send("screen_signal", JSON.stringify({ active: true }));
    WebRTCAV.connectAll();
    WebRTCAV.syncAll();
    Transport.broadcastPresence();
  } catch (_) {
    showToast("Screen capture cancelled or restricted by browser");
  }
}

async function stopScreenShare() {
  if (state.screenStream) {
    state.screenStream.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    state.screenStream = null;
  }
  const video = $("screen-video");
  video.srcObject = null;
  video.classList.add("hidden");
  $("screen-placeholder").classList.remove("hidden");
  setScreenPill("STANDBY", PILL_IDLE);
  $("screen-presenter-label").textContent = "No active screen broadcast";
  $("label-share-screen").textContent = "Share Live Screen";
  $("screen-live-badge").classList.add("hidden");

  if (state.cryptoKey) {
    WebRTCAV.syncAll();
    await Transport.send("screen_signal", JSON.stringify({ active: false }));
    Transport.broadcastPresence();
  }
  Object.values(state.conns).forEach((c) => WebRTCAV.renderRemote(c));
}

function handleScreenSignal(sig, senderId) {
  const alias = (state.peers[senderId] && state.peers[senderId].alias) || "Collaborator";
  if (sig.active) {
    if (!state.screenStream && !state.remoteScreen) {
      setScreenPill("PEER LIVE", PILL_LIVE);
      $("screen-presenter-label").textContent = `${alias} started a screen session. Loading stream...`;
      $("screen-live-badge").classList.remove("hidden");
    }
    showToast(`${alias} started sharing their screen`);
  } else if (state.remoteScreen && state.remoteScreen.peerId === senderId) {
    clearRemoteScreen();
  } else if (!state.screenStream && !state.remoteScreen) {
    setScreenPill("STANDBY", PILL_IDLE);
    $("screen-presenter-label").textContent = "Screen session ended";
    $("screen-live-badge").classList.add("hidden");
  }
}

/* ======================= Code Studio and documents ====================== */

function isNewer(incoming, local) {
  const r = Number(incoming.rev) || 0;
  if (r !== local.rev) return r > local.rev;
  return String(incoming.author || "") > String(local.author || "");
}

function bumpVersion(kind) {
  state[kind] = { rev: state[kind].rev + 1, author: state.userId };
}

function updateLineNumbers() {
  const lines = $("code-editor").value.split("\n").length;
  let html = "";
  for (let i = 1; i <= lines; i++) html += i + "<br>";
  $("code-lines").innerHTML = html;
}

function updateFilenameForLang(lang) {
  const map = { javascript: "main.js", html: "index.html", python: "script.py", json: "payload.json" };
  $("code-filename").textContent = map[lang] || "code.txt";
}

function flashSyncStatus(label) {
  const el = $("code-sync-status");
  el.innerHTML = `<i data-lucide="refresh-cw" class="w-3 h-3 text-vault-emerald animate-spin"></i> ${escapeHtml(label)}`;
  refreshIcons();
  clearTimeout(window._syncTimer);
  window._syncTimer = setTimeout(() => {
    el.innerHTML = `<i data-lucide="check-circle-2" class="w-3 h-3 text-vault-emerald"></i> Encrypted Sync`;
    refreshIcons();
  }, 1500);
}

function applyRemoteCode(data, senderId, silent) {
  if (!data || typeof data.code !== "string") return;
  if (!isNewer(data, state.code)) return;
  state.code = { rev: Number(data.rev) || 0, author: String(data.author || "") };
  const editor = $("code-editor");
  if (editor.value !== data.code) {
    const pos = editor.selectionStart;
    editor.value = data.code;
    editor.selectionStart = editor.selectionEnd = Math.min(pos, data.code.length);
    updateLineNumbers();
  }
  if (typeof data.lang === "string" && ["javascript", "html", "python", "json"].includes(data.lang)) {
    $("code-lang").value = data.lang;
    updateFilenameForLang(data.lang);
  }
  if (!silent) {
    const alias = (state.peers[senderId] && state.peers[senderId].alias) || "Peer";
    flashSyncStatus(`Synced from ${alias}`);
  }
}

function applyRemoteDoc(data, silent) {
  if (!data || typeof data.text !== "string") return;
  if (!isNewer(data, state.doc)) return;
  state.doc = { rev: Number(data.rev) || 0, author: String(data.author || "") };
  const ta = $("doc-editor");
  if (ta.value !== data.text) {
    const pos = ta.selectionStart;
    ta.value = data.text;
    ta.selectionStart = ta.selectionEnd = Math.min(pos, data.text.length);
    renderMarkdown();
  }
}

function renderMarkdown() {
  const raw = $("doc-editor").value;
  const preview = $("doc-preview");
  if (window.marked && window.DOMPurify) {
    const html = window.marked.parse(raw || "");
    preview.innerHTML = window.DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
    preview.querySelectorAll("a").forEach((a) => {
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
    });
  } else {
    preview.textContent = raw;
  }
  const words = raw.trim() ? raw.trim().split(/\s+/).length : 0;
  $("doc-word-count").textContent = `${words} words`;
}

function appendConsole(type, text) {
  const div = document.createElement("div");
  div.className = type === "error" ? "text-vault-crimson whitespace-pre-wrap"
    : type === "warn" ? "text-vault-amber whitespace-pre-wrap"
    : type === "muted" ? "text-zinc-500 italic"
    : "text-vault-emerald whitespace-pre-wrap";
  div.textContent = text;
  const consoleEl = $("code-console");
  consoleEl.appendChild(div);
  consoleEl.scrollTop = consoleEl.scrollHeight;
}

function runJavaScript(code) {
  const frame = $("js-sandbox");
  const runId = randomId(12);
  let produced = 0;

  if (state.runListener) window.removeEventListener("message", state.runListener);
  clearTimeout(state.runTimer);

  state.runListener = (ev) => {
    if (ev.source !== frame.contentWindow) return;
    const d = ev.data;
    if (!d || d.bbx !== runId || typeof d.type !== "string") return;
    if (d.type === "done") return;
    produced++;
    appendConsole(d.type, String(d.text));
  };
  window.addEventListener("message", state.runListener);

  const safeCode = JSON.stringify(code).replace(/</g, "\\u003c");
  frame.srcdoc = "<!doctype html><html><body><script>" +
    "(function(){" +
    "var RID=" + JSON.stringify(runId) + ";" +
    "function fmt(v){try{return typeof v==='object'?JSON.stringify(v,null,2):String(v);}catch(e){return String(v);}}" +
    "function send(t,a){parent.postMessage({bbx:RID,type:t,text:Array.prototype.map.call(a,fmt).join(' ')},'*');}" +
    "console.log=function(){send('log',arguments);};" +
    "console.warn=function(){send('warn',arguments);};" +
    "console.error=function(){send('error',arguments);};" +
    "window.addEventListener('error',function(e){send('error',['Runtime Error: '+e.message]);});" +
    "window.addEventListener('unhandledrejection',function(e){send('error',['Unhandled rejection: '+e.reason]);});" +
    "try{(new Function(" + safeCode + "))();}catch(e){send('error',['Runtime Error: '+e.message]);}" +
    "send('done',[]);" +
    "})();" +
    "<\/script></body></html>";

  setTimeout(() => {
    if (produced === 0) appendConsole("muted", "Executed with no console output.");
  }, 1500);
  state.runTimer = setTimeout(() => {
    window.removeEventListener("message", state.runListener);
    state.runListener = null;
  }, 8000);
}

/* ================================= Chat ================================= */

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function downscaleImage(file) {
  const url = await readFileAsDataUrl(file);
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = reject;
    i.src = url;
  });
  const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.8);
}

function clearPendingMedia() {
  state.pendingMedia = null;
  $("media-file-input").value = "";
  $("media-drop-zone").classList.add("hidden");
}

function renderMessage(msg, isSelf) {
  if (!msg || typeof msg !== "object") return;
  const container = $("feed-messages");
  const card = document.createElement("div");
  card.className = `rounded-2xl p-3 border ${isSelf
    ? "bg-indigo-500/10 border-indigo-400/30 ml-4"
    : "bg-white/[0.03] border-white/[0.08] mr-4"}`;

  const header = document.createElement("div");
  header.className = "flex items-center justify-between text-[11px] font-mono mb-1.5";
  header.innerHTML = `
    <span class="${isSelf ? "text-indigo-300 font-semibold" : "text-vault-emerald font-semibold"}">${escapeHtml(msg.sender || "Peer")}</span>
    <span class="text-zinc-500">${escapeHtml(msg.time || "")}</span>`;
  card.appendChild(header);

  const media = msg.media;
  if (media && typeof media.dataUrl === "string" && typeof media.mime === "string" &&
      media.dataUrl.startsWith("data:")) {
    if (media.mime.startsWith("video/")) {
      const vid = document.createElement("video");
      vid.src = media.dataUrl;
      vid.controls = true;
      vid.className = "w-full max-h-48 rounded-xl bg-black border border-white/10 mb-2";
      card.appendChild(vid);
    } else if (media.mime.startsWith("image/")) {
      const img = document.createElement("img");
      img.src = media.dataUrl;
      img.alt = String(media.name || "Encrypted image");
      img.className = "w-full max-h-48 object-cover rounded-xl border border-white/10 mb-2 cursor-pointer hover:opacity-90 transition";
      img.onclick = () => {
        $("lightbox-img").src = media.dataUrl;
        $("lightbox-modal").classList.remove("hidden");
      };
      card.appendChild(img);
    }
  }

  if (typeof msg.text === "string" && msg.text) {
    const body = document.createElement("p");
    body.className = "text-xs text-zinc-200 leading-relaxed whitespace-pre-wrap break-words";
    body.textContent = msg.text;
    card.appendChild(body);
  }

  container.appendChild(card);
  container.scrollTop = container.scrollHeight;

  if (!isSelf) {
    const drawerHidden = $("comms-drawer").classList.contains("hidden");
    if (drawerHidden || document.hidden) {
      state.unread++;
      const badge = $("chat-unread");
      badge.textContent = String(Math.min(state.unread, 99));
      badge.classList.remove("hidden");
    }
  }
}

function resetUnread() {
  state.unread = 0;
  $("chat-unread").classList.add("hidden");
}

/* ============================== Entry / UI =============================== */

$("btn-gen-room").addEventListener("click", () => {
  const words = ["blackbox", "obsidian", "cipher", "orbit", "delta", "vertex", "krypton", "zenith"];
  const w1 = words[Math.floor(Math.random() * words.length)];
  $("input-room").value = `${w1}-${randomId(4)}`;
});

$("btn-gen-key").addEventListener("click", async () => {
  const bytes = window.crypto.getRandomValues(new Uint8Array(18));
  const keyStr = "BBX-" + Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  const keyInput = $("input-key");
  keyInput.type = "text";
  keyInput.value = keyStr;
  schedulePreviewFingerprint();
  showToast("Generated a random 144-bit key");
});

$("btn-toggle-key").addEventListener("click", () => {
  const inp = $("input-key");
  inp.type = inp.type === "password" ? "text" : "password";
});

let previewTimer = null;
function schedulePreviewFingerprint() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    const pass = $("input-key").value;
    const room = $("input-room").value || "default";
    if (pass.length >= 4) {
      const { fp } = await CryptoVault.deriveKey(pass, room);
      $("preview-fingerprint").textContent = `FP: ${fp}`;
    } else {
      $("preview-fingerprint").textContent = "FP: ----";
    }
  }, 450);
}
$("input-key").addEventListener("input", schedulePreviewFingerprint);
$("input-room").addEventListener("input", schedulePreviewFingerprint);

$("join-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  state.alias = $("input-alias").value.trim();
  state.roomId = $("input-room").value.trim().toLowerCase();
  state.passphrase = $("input-key").value;

  const btn = $("btn-unlock");
  btn.disabled = true;
  btn.innerHTML = `<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i><span>Deriving key...</span>`;
  refreshIcons();

  try {
    const { key, fp } = await CryptoVault.deriveKey(state.passphrase, state.roomId);
    state.cryptoKey = key;
    state.fingerprint = fp;
  } catch (_) {
    showToast("Key derivation failed in this browser");
    btn.disabled = false;
    return;
  }

  $("display-room-id").textContent = state.roomId;
  $("display-fingerprint").textContent = state.fingerprint;
  $("local-av-name").textContent = `${state.alias} (You)`;
  $("local-tile-label").textContent = `${state.alias} (You)`;
  $("local-avatar-circle").textContent = initialsOf(state.alias);

  $("auth-gateway").classList.add("hidden");
  $("workspace-app").classList.remove("hidden");

  if (window.matchMedia("(max-width: 1023px)").matches) $("comms-drawer").classList.add("hidden");

  initWorkspaceDefaults();
  renderPresence();
  refreshIcons();
  await Transport.init();
  appendSystemNote(`Unlocked room #${state.roomId} • Key FP ${state.fingerprint}`);
  appendSystemNote("Use the Invite button to share this room. Members appear in the top bar.");
});

$("btn-lock-vault").addEventListener("click", () => {
  Transport.sendBye();
  stopScreenShare();
  WebRTCAV.stopAllAV();
  setTimeout(() => location.reload(), 150);
});

function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll(".tab-btn").forEach((b) => {
    if (b.dataset.tab === tab) {
      b.classList.add("active", "bg-white/[0.09]", "text-white", "shadow-sm");
      b.classList.remove("text-zinc-400");
    } else {
      b.classList.remove("active", "bg-white/[0.09]", "text-white", "shadow-sm");
      b.classList.add("text-zinc-400");
    }
  });
  document.querySelectorAll(".workspace-view").forEach((v) => v.classList.add("hidden"));
  $(`view-${tab}`).classList.remove("hidden");
  $("members-panel").classList.add("hidden");
  WebRTCAV.updateLocalUI();
  Transport.broadcastPresence();
}

document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

$("btn-members").addEventListener("click", (e) => {
  e.stopPropagation();
  $("members-panel").classList.toggle("hidden");
});
document.addEventListener("click", (e) => {
  const panel = $("members-panel");
  if (!panel.classList.contains("hidden") && !panel.contains(e.target)) panel.classList.add("hidden");
});

$("btn-quick-mic").addEventListener("click", () => WebRTCAV.toggleAV({ wantAudio: !state.micEnabled }));
$("btn-quick-cam").addEventListener("click", () => WebRTCAV.toggleAV({ wantVideo: !state.camEnabled }));
$("btn-join-voice").addEventListener("click", () => WebRTCAV.toggleAV({ wantAudio: !state.micEnabled }));
$("btn-join-video").addEventListener("click", () => WebRTCAV.toggleAV({ wantAudio: true, wantVideo: !state.camEnabled }));
$("btn-leave-av").addEventListener("click", () => WebRTCAV.stopAllAV());
$("btn-pip-hangup").addEventListener("click", () => WebRTCAV.stopAllAV());
$("btn-pip-open-av").addEventListener("click", () => switchTab("av"));

$("btn-toggle-drawer").addEventListener("click", () => {
  const drawer = $("comms-drawer");
  drawer.classList.toggle("hidden");
  if (!drawer.classList.contains("hidden")) resetUnread();
});

function initWorkspaceDefaults() {
  const starterCode = `// BLACKBOX Collaborative Code Studio
// All edits are AES-256-GCM encrypted in your browser before sync.

function initializeBlackbox(room, fingerprint) {
  return {
    system: "BLACKBOX_ZERO_KNOWLEDGE_ENGINE",
    room,
    fingerprint,
    timestamp: new Date().toISOString()
  };
}

console.log(initializeBlackbox("${state.roomId}", "${state.fingerprint}"));`;

  const starterDoc = `# BLACKBOX // Encrypted Session Notes

Welcome to **BLACKBOX**. Every collaborator in room \`#${state.roomId}\` holding key fingerprint \`${state.fingerprint}\` can **write and read** this document in real time.

## Active Capabilities
* **Code Studio**: Write JavaScript or HTML and execute it directly in the live sandbox.
* **Live Voice & Video Chat**: Talk face-to-face via encrypted WebRTC while coding or reviewing docs.
* **Encrypted Media Feed**: Share images and short video clips in the right-hand stream.
* **Live Screen Stage**: Broadcast your display to peers in real time.

> *"What happens inside the Blackbox stays inside the Blackbox."*`;

  $("code-editor").value = starterCode;
  $("doc-editor").value = starterDoc;
  updateLineNumbers();
  renderMarkdown();
}

let codeDebounce = null;
$("code-editor").addEventListener("input", () => {
  updateLineNumbers();
  bumpVersion("code");
  clearTimeout(codeDebounce);
  codeDebounce = setTimeout(async () => {
    await Transport.send("code", JSON.stringify({
      code: $("code-editor").value, lang: $("code-lang").value,
      rev: state.code.rev, author: state.code.author
    }));
    flashSyncStatus("Encrypted & Sent");
  }, 180);
});

$("code-editor").addEventListener("scroll", () => {
  $("code-lines").scrollTop = $("code-editor").scrollTop;
});

$("code-editor").addEventListener("keydown", (e) => {
  if (e.key === "Tab") {
    e.preventDefault();
    const el = e.target;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    el.value = el.value.substring(0, start) + "  " + el.value.substring(end);
    el.selectionStart = el.selectionEnd = start + 2;
    el.dispatchEvent(new Event("input"));
  }
});

$("code-lang").addEventListener("change", async (e) => {
  updateFilenameForLang(e.target.value);
  bumpVersion("code");
  await Transport.send("code", JSON.stringify({
    code: $("code-editor").value, lang: e.target.value,
    rev: state.code.rev, author: state.code.author
  }));
});

$("btn-copy-code").addEventListener("click", () => {
  navigator.clipboard.writeText($("code-editor").value).then(
    () => showToast("Code copied"),
    () => showToast("Copy failed: clipboard unavailable")
  );
});

$("btn-clear-console").addEventListener("click", () => {
  $("code-console").innerHTML = "";
});

$("btn-run-code").addEventListener("click", () => {
  const lang = $("code-lang").value;
  const code = $("code-editor").value;
  const consoleEl = $("code-console");
  const htmlFrame = $("html-sandbox");

  if (lang === "html") {
    consoleEl.classList.add("hidden");
    htmlFrame.classList.remove("hidden");
    htmlFrame.srcdoc = code;
    return;
  }
  htmlFrame.classList.add("hidden");
  consoleEl.classList.remove("hidden");

  if (lang === "python") {
    appendConsole("warn", `[Python] ${code.split("\n").length} lines. The browser runs JavaScript and HTML only; Python is co-edited but not executed.`);
    return;
  }
  if (lang === "json") {
    try {
      JSON.parse(code);
      appendConsole("log", "Valid JSON.");
    } catch (err) {
      appendConsole("error", "Invalid JSON: " + err.message);
    }
    return;
  }
  runJavaScript(code);
});

let docDebounce = null;
$("doc-editor").addEventListener("input", () => {
  renderMarkdown();
  bumpVersion("doc");
  clearTimeout(docDebounce);
  docDebounce = setTimeout(() => {
    Transport.send("doc", JSON.stringify({
      text: $("doc-editor").value, rev: state.doc.rev, author: state.doc.author
    }));
  }, 200);
});

document.querySelectorAll(".md-fmt").forEach((btn) => {
  btn.addEventListener("click", () => {
    const ta = $("doc-editor");
    const snippet = btn.dataset.md;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const selected = ta.value.slice(start, end) || snippet;
    ta.value = ta.value.slice(0, start) + selected + ta.value.slice(end);
    ta.focus();
    ta.dispatchEvent(new Event("input"));
  });
});

$("doc-mode-split").addEventListener("click", () => {
  $("doc-editor-pane").classList.remove("hidden");
  $("doc-preview-pane").classList.remove("hidden");
});
$("doc-mode-write").addEventListener("click", () => {
  $("doc-editor-pane").classList.remove("hidden");
  $("doc-preview-pane").classList.add("hidden");
});
$("doc-mode-read").addEventListener("click", () => {
  $("doc-editor-pane").classList.add("hidden");
  $("doc-preview-pane").classList.remove("hidden");
});

$("btn-export-md").addEventListener("click", () => {
  const blob = new Blob([$("doc-editor").value], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${state.roomId}-blackbox.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

$("btn-share-screen").addEventListener("click", startScreenShare);
$("btn-placeholder-share").addEventListener("click", startScreenShare);
$("btn-fullscreen-screen").addEventListener("click", () => {
  const stage = $("screen-stage");
  if (!document.fullscreenElement) stage.requestFullscreen?.().catch(() => {});
  else document.exitFullscreen?.().catch(() => {});
});

$("btn-attach-media").addEventListener("click", () => $("media-file-input").click());

$("media-file-input").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    let mime = file.type;
    let dataUrl;
    if (mime.startsWith("image/") && mime !== "image/gif" && mime !== "image/svg+xml") {
      dataUrl = await downscaleImage(file);
      mime = "image/jpeg";
    } else if (mime.startsWith("image/")) {
      if (file.size > MAX_GIF_SVG_BYTES) {
        showToast("GIF and SVG files are limited to 300 KB");
        clearPendingMedia();
        return;
      }
      dataUrl = await readFileAsDataUrl(file);
    } else if (mime.startsWith("video/")) {
      if (file.size > MAX_VIDEO_BYTES) {
        showToast("Video clips are limited to 700 KB over the free relay");
        clearPendingMedia();
        return;
      }
      dataUrl = await readFileAsDataUrl(file);
    } else {
      showToast("Only images and short video clips are supported");
      clearPendingMedia();
      return;
    }
    state.pendingMedia = { name: file.name, mime, dataUrl };
    $("media-preview-name").textContent = `${file.name} (${Math.round(dataUrl.length * 0.75 / 1024)} KB)`;
    $("media-drop-zone").classList.remove("hidden");
  } catch (_) {
    showToast("Could not read the selected file");
    clearPendingMedia();
  }
});

$("btn-clear-media").addEventListener("click", clearPendingMedia);

$("chat-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    $("chat-form").requestSubmit();
  }
});

$("chat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("chat-input").value.trim();
  const media = state.pendingMedia;
  if (!text && !media) return;

  const msgObj = { sender: state.alias, text, media, time: nowTime() };
  renderMessage(msgObj, true);
  $("chat-input").value = "";
  clearPendingMedia();
  await Transport.send("chat", JSON.stringify(msgObj));
});

$("btn-sim-peer").addEventListener("click", () => {
  const peerId = "peer_sim_01";
  state.peers[peerId] = { alias: "Maya (Peer)", tab: "av", mic: true, cam: false, screen: false, lastSeen: Date.now(), isSim: true };
  renderPresence();

  if (!document.getElementById("remote-tile-sim")) {
    const simTile = document.createElement("div");
    simTile.id = "remote-tile-sim";
    simTile.className = "remote-av-tile relative rounded-2xl glass-panel border-vault-emerald/40 overflow-hidden flex flex-col items-center justify-center min-h-[230px] speaking-ring";
    simTile.innerHTML = `
      <div class="flex flex-col items-center gap-3 p-6 text-center">
        <div class="w-20 h-20 rounded-full bg-vault-emerald/20 border-2 border-vault-emerald flex items-center justify-center text-2xl font-bold text-white">MA</div>
        <div>
          <div class="text-sm font-semibold text-white">Maya (Simulated Peer)</div>
          <div class="text-[11px] font-mono text-vault-emerald mt-0.5">Local demo only • FP ${escapeHtml(state.fingerprint)}</div>
        </div>
      </div>`;
    $("av-grid").appendChild(simTile);
    $("remote-av-empty").classList.add("hidden");
  }

  renderMessage({
    sender: "Maya (Peer)",
    text: "Simulated participant for UI demonstration. This peer exists only in this browser.",
    time: nowTime()
  }, false);

  $("screen-placeholder").classList.add("hidden");
  $("screen-sim-stream").classList.remove("hidden");
  setScreenPill("PEER STREAM", "bg-vault-amber/20 text-vault-amber border border-vault-amber/40");
  $("screen-presenter-label").textContent = "Maya (Peer) is presenting a simulated display";

  clearInterval(state.simInterval);
  state.simInterval = setInterval(() => {
    $("sim-clock").textContent = new Date().toTimeString().split(" ")[0];
    $("sim-telemetry-line").textContent = `[crypto] Verified key ${state.fingerprint} • ${Object.keys(state.peers).length + 1} active members`;
  }, 1000);

  showToast("Simulated peer added (local demo only)");
});

refreshIcons();
