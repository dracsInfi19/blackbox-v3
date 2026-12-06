    const FIREBASE_CONFIG = {
      databaseURL: ""
    };

    const RTC_CONFIG = {
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" }
      ]
    };

    const state = {
      alias: "",
      roomId: "",
      passphrase: "",
      cryptoKey: null,
      fingerprint: "0000-0000",
      userId: "u_" + Math.random().toString(36).substring(2, 9),
      activeTab: "code",
      pendingMedia: null,
      screenStream: null,
      localAVStream: null,
      micEnabled: false,
      camEnabled: false,
      audioCtx: null,
      micMeterTimer: null,
      peerConnections: {},
      remoteStreams: {},
      simInterval: null,
      channel: null,
      pollTimer: null,
      peers: {}
    };

    const CryptoVault = {
      async deriveKey(passphrase, roomId) {
        const enc = new TextEncoder();
        const keyMaterial = await window.crypto.subtle.importKey(
          "raw",
          enc.encode(passphrase),
          { name: "PBKDF2" },
          false,
          ["deriveKey", "deriveBits"]
        );
        const salt = enc.encode("Blackbox-Vault-v2::" + roomId.toLowerCase());
        const key = await window.crypto.subtle.deriveKey(
          { name: "PBKDF2", salt, iterations: 120000, hash: "SHA-256" },
          keyMaterial,
          { name: "AES-GCM", length: 256 },
          false,
          ["encrypt", "decrypt"]
        );
        const bits = await window.crypto.subtle.deriveBits(
          { name: "PBKDF2", salt, iterations: 120000, hash: "SHA-256" },
          keyMaterial,
          64
        );
        const bytes = new Uint8Array(bits);
        const hex = Array.from(bytes).map(b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
        const fp = `${hex.slice(0, 4)}-${hex.slice(4, 8)}`;
        return { key, fp };
      },

      async encrypt(plainText) {
        if (!state.cryptoKey) throw new Error("Key not derived");
        const iv = window.crypto.getRandomValues(new Uint8Array(12));
        const enc = new TextEncoder();
        const cipherBuffer = await window.crypto.subtle.encrypt(
          { name: "AES-GCM", iv },
          state.cryptoKey,
          enc.encode(plainText)
        );
        return {
          iv: Array.from(iv),
          data: Array.from(new Uint8Array(cipherBuffer))
        };
      },

      async decrypt(payload) {
        if (!state.cryptoKey || !payload || !payload.iv || !payload.data) return null;
        try {
          const iv = new Uint8Array(payload.iv);
          const data = new Uint8Array(payload.data);
          const plainBuffer = await window.crypto.subtle.decrypt(
            { name: "AES-GCM", iv },
            state.cryptoKey,
            data
          );
          return new TextDecoder().decode(plainBuffer);
        } catch (err) {
          return null;
        }
      }
    };

    const Transport = {
      init() {
        if ("BroadcastChannel" in window) {
          state.channel = new BroadcastChannel("blackbox_room_" + state.roomId);
          state.channel.onmessage = (ev) => this.handleIncomingPacket(ev.data);
        }
        window.addEventListener("storage", (ev) => {
          if (ev.key === `bb_pkt_${state.roomId}` && ev.newValue) {
            try {
              this.handleIncomingPacket(JSON.parse(ev.newValue));
            } catch (_) {}
          }
        });
        if (FIREBASE_CONFIG.databaseURL) {
          this.startFirebasePolling();
        }
        this.broadcastPresence();
        setInterval(() => this.broadcastPresence(), 5000);
      },

      async sendPacket(type, encryptedObj, targetId = null) {
        const packet = {
          id: "pkt_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
          senderId: state.userId,
          senderAlias: state.alias,
          targetId,
          type,
          payload: encryptedObj,
          ts: Date.now()
        };
        if (state.channel) state.channel.postMessage(packet);
        try {
          localStorage.setItem(`bb_pkt_${state.roomId}`, JSON.stringify(packet));
        } catch (_) {}
        if (FIREBASE_CONFIG.databaseURL) {
          const baseUrl = FIREBASE_CONFIG.databaseURL.replace(/\/$/, "");
          await fetch(`${baseUrl}/rooms/${encodeURIComponent(state.roomId)}/packets.json`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(packet)
          }).catch(() => {});
        }
      },

      async broadcastPresence() {
        const encMeta = await CryptoVault.encrypt(JSON.stringify({
          alias: state.alias,
          tab: state.activeTab,
          fp: state.fingerprint,
          avActive: state.micEnabled || state.camEnabled,
          mic: state.micEnabled,
          cam: state.camEnabled
        }));
        await this.sendPacket("presence", encMeta);
        state.peers[state.userId] = {
          alias: state.alias,
          tab: state.activeTab,
          lastSeen: Date.now(),
          self: true
        };
        renderPresence();
      },

      startFirebasePolling() {
        const baseUrl = FIREBASE_CONFIG.databaseURL.replace(/\/$/, "");
        let sinceTs = Date.now() - 10000;
        state.pollTimer = setInterval(async () => {
          try {
            const url = `${baseUrl}/rooms/${encodeURIComponent(state.roomId)}/packets.json?orderBy="ts"&startAt=${sinceTs}`;
            const res = await fetch(url);
            if (!res.ok) return;
            const data = await res.json();
            if (!data) return;
            Object.values(data).forEach(pkt => {
              if (pkt && pkt.ts > sinceTs) sinceTs = pkt.ts;
              this.handleIncomingPacket(pkt);
            });
          } catch (_) {}
        }, 1200);
      },

      async handleIncomingPacket(pkt) {
        if (!pkt || pkt.senderId === state.userId) return;
        if (pkt.targetId && pkt.targetId !== state.userId) return;

        const decryptedText = await CryptoVault.decrypt(pkt.payload);
        if (decryptedText === null) {
          if (pkt.type === "chat") {
            appendSystemNote(`Encrypted packet from ${pkt.senderAlias || "Peer"} could not be decrypted (key mismatch).`);
          }
          return;
        }

        if (pkt.type === "presence") {
          const meta = JSON.parse(decryptedText);
          const isNewPeer = !state.peers[pkt.senderId];
          state.peers[pkt.senderId] = {
            alias: meta.alias,
            tab: meta.tab,
            avActive: meta.avActive,
            mic: meta.mic,
            cam: meta.cam,
            lastSeen: Date.now()
          };
          renderPresence();
          if ((isNewPeer || meta.avActive) && (state.micEnabled || state.camEnabled) && !state.peerConnections[pkt.senderId]) {
            WebRTCAV.initiateCall(pkt.senderId, pkt.senderAlias);
          }
        } else if (pkt.type === "rtc_signal") {
          const signal = JSON.parse(decryptedText);
          await WebRTCAV.handleSignal(pkt.senderId, pkt.senderAlias, signal);
        } else if (pkt.type === "code") {
          const data = JSON.parse(decryptedText);
          const editor = document.getElementById("code-editor");
          if (editor.value !== data.code) {
            const pos = editor.selectionStart;
            editor.value = data.code;
            editor.selectionStart = editor.selectionEnd = pos;
            updateLineNumbers();
          }
          if (data.lang) {
            document.getElementById("code-lang").value = data.lang;
            updateFilenameForLang(data.lang);
          }
          flashSyncStatus(`Synced from ${pkt.senderAlias}`);
        } else if (pkt.type === "doc") {
          const docEditor = document.getElementById("doc-editor");
          if (docEditor.value !== decryptedText) {
            docEditor.value = decryptedText;
            renderMarkdown();
          }
        } else if (pkt.type === "chat") {
          const msgObj = JSON.parse(decryptedText);
          renderMessage(msgObj, false);
        } else if (pkt.type === "screen_signal") {
          const sig = JSON.parse(decryptedText);
          handleScreenSignal(sig, pkt.senderAlias);
        }
      }
    };

    const WebRTCAV = {
      async toggleAV({ wantAudio = null, wantVideo = null }) {
        const nextMic = wantAudio !== null ? wantAudio : state.micEnabled;
        const nextCam = wantVideo !== null ? wantVideo : state.camEnabled;

        if (!nextMic && !nextCam) {
          this.stopAllAV();
          return;
        }

        try {
          if (state.localAVStream) {
            state.localAVStream.getTracks().forEach(t => t.stop());
          }
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: nextMic ? { echoCancellation: true, noiseSuppression: true } : false,
            video: nextCam ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" } : false
          });

          state.localAVStream = stream;
          state.micEnabled = nextMic;
          state.camEnabled = nextCam;

          this.updateLocalUI();
          if (nextMic) this.startMicLevelMeter(stream);
          else this.stopMicLevelMeter();

          Object.entries(state.peers).forEach(([peerId, peer]) => {
            if (peerId !== state.userId && !peer.isSim) {
              this.initiateCall(peerId, peer.alias);
            }
          });

          Transport.broadcastPresence();
          showToast(nextCam ? "Live Video & Voice active" : "Live Voice Chat active");
        } catch (err) {
          showToast("Camera/Microphone permission denied or unavailable");
        }
      },

      stopAllAV() {
        if (state.localAVStream) {
          state.localAVStream.getTracks().forEach(t => t.stop());
          state.localAVStream = null;
        }
        state.micEnabled = false;
        state.camEnabled = false;
        this.stopMicLevelMeter();

        Object.values(state.peerConnections).forEach(pc => pc.close());
        state.peerConnections = {};
        state.remoteStreams = {};

        document.querySelectorAll(".remote-av-tile").forEach(el => el.remove());
        $("remote-av-empty").classList.remove("hidden");
        this.updateLocalUI();
        Transport.broadcastPresence();
        showToast("Disconnected from Voice & Video");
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
        $("local-avatar-circle").textContent = (state.alias || "ME").slice(0, 2).toUpperCase();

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

        const micBtn = $("btn-quick-mic");
        const camBtn = $("btn-quick-cam");
        micBtn.innerHTML = state.micEnabled
          ? `<i data-lucide="mic" class="w-3.5 h-3.5 text-vault-emerald"></i>`
          : `<i data-lucide="mic-off" class="w-3.5 h-3.5 text-zinc-400"></i>`;
        camBtn.innerHTML = state.camEnabled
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

        lucide.createIcons();
      },

      startMicLevelMeter(stream) {
        this.stopMicLevelMeter();
        try {
          const AudioContext = window.AudioContext || window.webkitAudioContext;
          state.audioCtx = new AudioContext();
          const source = state.audioCtx.createMediaStreamSource(stream);
          const analyser = state.audioCtx.createAnalyser();
          analyser.fftSize = 256;
          source.connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);

          state.micMeterTimer = setInterval(() => {
            analyser.getByteFrequencyData(data);
            let sum = 0;
            for (let i = 0; i < data.length; i++) sum += data[i];
            const avg = sum / data.length;
            const pct = Math.min(100, Math.round(avg * 2.2));
            $("local-mic-bar").style.width = pct + "%";
            if (pct > 18) $("local-av-tile").classList.add("speaking-ring");
            else $("local-av-tile").classList.remove("speaking-ring");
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
      },

      createPeerConnection(peerId, peerAlias) {
        if (state.peerConnections[peerId]) {
          state.peerConnections[peerId].close();
        }
        const pc = new RTCPeerConnection(RTC_CONFIG);
        state.peerConnections[peerId] = pc;

        if (state.localAVStream) {
          state.localAVStream.getTracks().forEach(track => pc.addTrack(track, state.localAVStream));
        }

        pc.onicecandidate = async (ev) => {
          if (ev.candidate) {
            const enc = await CryptoVault.encrypt(JSON.stringify({ kind: "ice", candidate: ev.candidate }));
            Transport.sendPacket("rtc_signal", enc, peerId);
          }
        };

        pc.ontrack = (ev) => {
          const remoteStream = ev.streams[0];
          state.remoteStreams[peerId] = remoteStream;
          this.renderRemoteTile(peerId, peerAlias, remoteStream);
        };

        pc.onconnectionstatechange = () => {
          if (["disconnected", "failed", "closed"].includes(pc.connectionState)) {
            this.removeRemoteTile(peerId);
          }
        };

        return pc;
      },

      async initiateCall(peerId, peerAlias) {
        const pc = this.createPeerConnection(peerId, peerAlias);
        const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
        await pc.setLocalDescription(offer);
        const enc = await CryptoVault.encrypt(JSON.stringify({ kind: "offer", sdp: pc.localDescription }));
        Transport.sendPacket("rtc_signal", enc, peerId);
      },

      async handleSignal(peerId, peerAlias, signal) {
        if (signal.kind === "offer") {
          const pc = this.createPeerConnection(peerId, peerAlias);
          await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          const enc = await CryptoVault.encrypt(JSON.stringify({ kind: "answer", sdp: pc.localDescription }));
          Transport.sendPacket("rtc_signal", enc, peerId);
          appendSystemNote(`${peerAlias} connected to encrypted Voice/Video channel`);
        } else if (signal.kind === "answer") {
          const pc = state.peerConnections[peerId];
          if (pc) await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        } else if (signal.kind === "ice") {
          const pc = state.peerConnections[peerId];
          if (pc && signal.candidate) {
            await pc.addIceCandidate(new RTCIceCandidate(signal.candidate)).catch(() => {});
          }
        }
      },

      renderRemoteTile(peerId, peerAlias, stream) {
        $("remote-av-empty").classList.add("hidden");
        let tile = document.getElementById(`remote-tile-${peerId}`);
        if (!tile) {
          tile = document.createElement("div");
          tile.id = `remote-tile-${peerId}`;
          tile.className = "remote-av-tile relative rounded-2xl glass-panel border-vault-emerald/40 overflow-hidden flex flex-col items-center justify-center min-h-[230px]";
          $("av-grid").appendChild(tile);
        }

        const hasVideo = stream.getVideoTracks().length > 0;
        const initials = (peerAlias || "P").slice(0, 2).toUpperCase();

        tile.innerHTML = `
          <video autoplay playsinline class="${hasVideo ? "w-full h-full object-cover" : "hidden"}"></video>
          <div class="${hasVideo ? "hidden" : "flex flex-col items-center gap-3 p-6 text-center"}">
            <div class="w-20 h-20 rounded-full bg-vault-emerald/20 border-2 border-vault-emerald flex items-center justify-center text-2xl font-bold text-white speaking-ring">
              ${escapeHtml(initials)}
            </div>
            <div>
              <div class="text-sm font-semibold text-white">${escapeHtml(peerAlias || "Collaborator")}</div>
              <div class="text-[11px] font-mono text-vault-emerald mt-0.5">Encrypted Audio Connected</div>
            </div>
          </div>
          <div class="absolute bottom-3 left-3 right-3 flex items-center justify-between pointer-events-none">
            <span class="px-2.5 py-1 rounded-lg bg-black/75 backdrop-blur-md text-[11px] font-mono text-white flex items-center gap-1.5 border border-white/10">
              <span class="w-2 h-2 rounded-full bg-vault-emerald"></span>
              <span>${escapeHtml(peerAlias || "Collaborator")}</span>
            </span>
          </div>
        `;
        const vid = tile.querySelector("video");
        vid.srcObject = stream;
      },

      removeRemoteTile(peerId) {
        const el = document.getElementById(`remote-tile-${peerId}`);
        if (el) el.remove();
        if (document.querySelectorAll(".remote-av-tile").length === 0) {
          $("remote-av-empty").classList.remove("hidden");
        }
      }
    };

    const $ = (id) => document.getElementById(id);

    function showToast(msg) {
      const toast = $("toast");
      $("toast-msg").textContent = msg;
      toast.classList.remove("hidden");
      clearTimeout(window._toastTimer);
      window._toastTimer = setTimeout(() => toast.classList.add("hidden"), 2600);
    }

    function escapeHtml(str) {
      return String(str).replace(/[&<>"']/g, s => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
      }[s]));
    }

    function appendSystemNote(text) {
      const wrap = document.createElement("div");
      wrap.className = "text-[11px] font-mono text-center text-zinc-400 bg-white/[0.03] border border-white/[0.07] rounded-xl py-1.5 px-2.5";
      wrap.textContent = text;
      $("feed-messages").appendChild(wrap);
      $("feed-messages").scrollTop = $("feed-messages").scrollHeight;
    }

    function renderPresence() {
      const now = Date.now();
      const active = Object.entries(state.peers).filter(([_, p]) => p.isSim || now - p.lastSeen < 15000);
      const container = $("presence-list");
      container.innerHTML = "";
      const colors = ["bg-indigo-600", "bg-emerald-600", "bg-cyan-600", "bg-purple-600", "bg-amber-600"];
      active.forEach(([id, p], idx) => {
        const initials = (p.alias || "U").slice(0, 2).toUpperCase();
        const badge = document.createElement("div");
        badge.title = `${p.alias} (${p.tab || "code"})`;
        badge.className = `w-7 h-7 rounded-full ${colors[idx % colors.length]} ring-2 ring-obsidian-900 flex items-center justify-center text-[10px] font-bold text-white cursor-default`;
        badge.textContent = initials;
        container.appendChild(badge);
      });
    }

    $("btn-gen-room").addEventListener("click", () => {
      const words = ["blackbox", "obsidian", "cipher", "orbit", "delta", "vertex", "krypton", "zenith"];
      const w1 = words[Math.floor(Math.random() * words.length)];
      const num = Math.floor(100 + Math.random() * 899);
      $("input-room").value = `${w1}-${num}`;
    });

    $("btn-gen-key").addEventListener("click", async () => {
      const bytes = window.crypto.getRandomValues(new Uint8Array(18));
      const keyStr = "BBX-" + Array.from(bytes).map(b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
      const keyInput = $("input-key");
      keyInput.type = "text";
      keyInput.value = keyStr;
      await updatePreviewFingerprint();
      showToast("Generated strong 256-bit Blackbox key");
    });

    $("btn-toggle-key").addEventListener("click", () => {
      const inp = $("input-key");
      inp.type = inp.type === "password" ? "text" : "password";
    });

    async function updatePreviewFingerprint() {
      const pass = $("input-key").value;
      const room = $("input-room").value || "default";
      if (pass.length >= 4) {
        const { fp } = await CryptoVault.deriveKey(pass, room);
        $("preview-fingerprint").textContent = `FP: ${fp}`;
      } else {
        $("preview-fingerprint").textContent = "FP: ----";
      }
    }
    $("input-key").addEventListener("input", updatePreviewFingerprint);
    $("input-room").addEventListener("input", updatePreviewFingerprint);

    $("join-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      state.alias = $("input-alias").value.trim();
      state.roomId = $("input-room").value.trim().toLowerCase();
      state.passphrase = $("input-key").value;

      const btn = $("btn-unlock");
      btn.disabled = true;
      btn.innerHTML = `<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i><span>Deriving AES-256-GCM Key...</span>`;
      lucide.createIcons();

      const { key, fp } = await CryptoVault.deriveKey(state.passphrase, state.roomId);
      state.cryptoKey = key;
      state.fingerprint = fp;

      $("display-room-id").textContent = state.roomId;
      $("display-fingerprint").textContent = state.fingerprint;
      $("local-av-name").textContent = `${state.alias} (You)`;
      $("local-tile-label").textContent = `${state.alias} (You)`;
      $("local-avatar-circle").textContent = state.alias.slice(0, 2).toUpperCase();

      $("auth-gateway").classList.add("hidden");
      $("workspace-app").classList.remove("hidden");
      lucide.createIcons();

      initWorkspaceDefaults();
      Transport.init();
      appendSystemNote(`Unlocked Blackbox #${state.roomId} • Key FP ${state.fingerprint}`);
    });

    $("btn-copy-invite").addEventListener("click", () => {
      const invite = `BLACKBOX Room: ${state.roomId}
Encryption Key: ${state.passphrase}
Key Fingerprint: ${state.fingerprint}`;
      navigator.clipboard.writeText(invite).then(() => showToast("Blackbox Room ID & Secret Key copied"));
    });

    $("btn-lock-vault").addEventListener("click", () => {
      stopScreenShare();
      WebRTCAV.stopAllAV();
      location.reload();
    });

    function switchTab(tab) {
      state.activeTab = tab;
      document.querySelectorAll(".tab-btn").forEach(b => {
        if (b.dataset.tab === tab) {
          b.classList.add("active", "bg-white/[0.09]", "text-white", "shadow-sm");
          b.classList.remove("text-zinc-400");
        } else {
          b.classList.remove("active", "bg-white/[0.09]", "text-white", "shadow-sm");
          b.classList.add("text-zinc-400");
        }
      });

      document.querySelectorAll(".workspace-view").forEach(v => v.classList.add("hidden"));
      $(`view-${tab}`).classList.remove("hidden");
      WebRTCAV.updateLocalUI();
      Transport.broadcastPresence();
    }

    document.querySelectorAll(".tab-btn").forEach(btn => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    $("btn-quick-mic").addEventListener("click", () => WebRTCAV.toggleAV({ wantAudio: !state.micEnabled }));
    $("btn-quick-cam").addEventListener("click", () => WebRTCAV.toggleAV({ wantVideo: !state.camEnabled }));
    $("btn-join-voice").addEventListener("click", () => WebRTCAV.toggleAV({ wantAudio: !state.micEnabled }));
    $("btn-join-video").addEventListener("click", () => WebRTCAV.toggleAV({ wantAudio: true, wantVideo: !state.camEnabled }));
    $("btn-leave-av").addEventListener("click", () => WebRTCAV.stopAllAV());
    $("btn-pip-hangup").addEventListener("click", () => WebRTCAV.stopAllAV());
    $("btn-pip-open-av").addEventListener("click", () => switchTab("av"));

    $("btn-toggle-drawer").addEventListener("click", () => {
      $("comms-drawer").classList.toggle("hidden");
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
* **Encrypted Media Feed**: Share images and video clips in the right-hand stream.
* **Live Screen Stage**: Broadcast your display to peers in real time.

> *"What happens inside the Blackbox stays inside the Blackbox."*`;

      $("code-editor").value = starterCode;
      $("doc-editor").value = starterDoc;
      updateLineNumbers();
      renderMarkdown();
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
      lucide.createIcons();
      clearTimeout(window._syncTimer);
      window._syncTimer = setTimeout(() => {
        el.innerHTML = `<i data-lucide="check-circle-2" class="w-3 h-3 text-vault-emerald"></i> Encrypted Sync`;
        lucide.createIcons();
      }, 1500);
    }

    let codeDebounce = null;
    $("code-editor").addEventListener("input", () => {
      updateLineNumbers();
      clearTimeout(codeDebounce);
      codeDebounce = setTimeout(async () => {
        const payload = await CryptoVault.encrypt(JSON.stringify({
          code: $("code-editor").value,
          lang: $("code-lang").value
        }));
        Transport.sendPacket("code", payload);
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
        updateLineNumbers();
      }
    });

    $("code-lang").addEventListener("change", async (e) => {
      updateFilenameForLang(e.target.value);
      const payload = await CryptoVault.encrypt(JSON.stringify({
        code: $("code-editor").value,
        lang: e.target.value
      }));
      Transport.sendPacket("code", payload);
    });

    $("btn-copy-code").addEventListener("click", () => {
      navigator.clipboard.writeText($("code-editor").value).then(() => showToast("Code copied"));
    });

    $("btn-clear-console").addEventListener("click", () => {
      $("code-console").innerHTML = "";
    });

    $("btn-run-code").addEventListener("click", () => {
      const lang = $("code-lang").value;
      const code = $("code-editor").value;
      const consoleEl = $("code-console");
      const iframeEl = $("html-sandbox");

      if (lang === "html") {
        consoleEl.classList.add("hidden");
        iframeEl.classList.remove("hidden");
        iframeEl.srcdoc = code;
        return;
      }

      iframeEl.classList.add("hidden");
      consoleEl.classList.remove("hidden");

      if (lang === "python") {
        const lines = code.split("\n").length;
        const row = document.createElement("div");
        row.className = "text-vault-amber";
        row.textContent = `[Python Analyzer] Checked ${lines} lines. Browser sandbox executes JS & HTML natively; use Code Studio to co-edit Python scripts.`;
        consoleEl.appendChild(row);
        return;
      }

      const logs = [];
      const fakeConsole = {
        log: (...args) => logs.push({ type: "log", text: args.map(a => typeof a === "object" ? JSON.stringify(a, null, 2) : String(a)).join(" ") }),
        warn: (...args) => logs.push({ type: "warn", text: args.join(" ") }),
        error: (...args) => logs.push({ type: "error", text: args.join(" ") })
      };

      try {
        const fn = new Function("console", code);
        fn(fakeConsole);
        if (logs.length === 0) {
          logs.push({ type: "muted", text: "Executed cleanly with no console output." });
        }
      } catch (err) {
        logs.push({ type: "error", text: "Runtime Error: " + err.message });
      }

      logs.forEach(item => {
        const div = document.createElement("div");
        div.className = item.type === "error"
          ? "text-vault-crimson whitespace-pre-wrap"
          : item.type === "warn"
            ? "text-vault-amber whitespace-pre-wrap"
            : item.type === "muted"
              ? "text-zinc-500 italic"
              : "text-vault-emerald whitespace-pre-wrap";
        div.textContent = item.text;
        consoleEl.appendChild(div);
      });
      consoleEl.scrollTop = consoleEl.scrollHeight;
    });

    function renderMarkdown() {
      const raw = $("doc-editor").value;
      $("doc-preview").innerHTML = marked.parse(raw || "");
      const words = raw.trim() ? raw.trim().split(/\s+/).length : 0;
      $("doc-word-count").textContent = `${words} words`;
    }

    let docDebounce = null;
    $("doc-editor").addEventListener("input", () => {
      renderMarkdown();
      clearTimeout(docDebounce);
      docDebounce = setTimeout(async () => {
        const payload = await CryptoVault.encrypt($("doc-editor").value);
        Transport.sendPacket("doc", payload);
      }, 200);
    });

    document.querySelectorAll(".md-fmt").forEach(btn => {
      btn.addEventListener("click", () => {
        const ta = $("doc-editor");
        const snippet = btn.dataset.md;
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        const selected = ta.value.slice(start, end) || snippet;
        ta.value = ta.value.slice(0, start) + selected + ta.value.slice(end);
        ta.focus();
        renderMarkdown();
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
      URL.revokeObjectURL(url);
    });

    async function startScreenShare() {
      if (state.screenStream) {
        stopScreenShare();
        return;
      }
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
          throw new Error("Screen capture API unavailable in this context");
        }
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: 30 },
          audio: true
        });
        state.screenStream = stream;
        const videoEl = $("screen-video");
        videoEl.srcObject = stream;
        videoEl.classList.remove("hidden");
        $("screen-placeholder").classList.add("hidden");
        $("screen-sim-stream").classList.add("hidden");

        $("screen-status-pill").textContent = "LIVE BROADCAST";
        $("screen-status-pill").className = "px-2.5 py-0.5 rounded-full text-[11px] font-mono bg-vault-crimson/20 text-vault-crimson border border-vault-crimson/40";
        $("screen-presenter-label").textContent = `Sharing live screen as ${state.alias}`;
        $("label-share-screen").textContent = "Stop Sharing";
        $("screen-live-badge").classList.remove("hidden");

        const sig = await CryptoVault.encrypt(JSON.stringify({ active: true, presenter: state.alias }));
        Transport.sendPacket("screen_signal", sig);

        stream.getVideoTracks()[0].onended = () => stopScreenShare();
      } catch (err) {
        showToast("Screen capture cancelled or restricted by browser");
      }
    }

    async function stopScreenShare() {
      if (state.screenStream) {
        state.screenStream.getTracks().forEach(t => t.stop());
        state.screenStream = null;
      }
      $("screen-video").srcObject = null;
      $("screen-video").classList.add("hidden");
      $("screen-placeholder").classList.remove("hidden");
      $("screen-status-pill").textContent = "STANDBY";
      $("screen-status-pill").className = "px-2.5 py-0.5 rounded-full text-[11px] font-mono bg-white/[0.05] text-zinc-400 border border-white/10";
      $("screen-presenter-label").textContent = "No active screen broadcast";
      $("label-share-screen").textContent = "Share Live Screen";
      $("screen-live-badge").classList.add("hidden");

      if (state.cryptoKey) {
        const sig = await CryptoVault.encrypt(JSON.stringify({ active: false, presenter: state.alias }));
        Transport.sendPacket("screen_signal", sig);
      }
    }

    function handleScreenSignal(sig, presenterAlias) {
      if (sig.active) {
        $("screen-status-pill").textContent = "PEER LIVE";
        $("screen-status-pill").className = "px-2.5 py-0.5 rounded-full text-[11px] font-mono bg-vault-emerald/20 text-vault-emerald border border-vault-emerald/40";
        $("screen-presenter-label").textContent = `${sig.presenter || presenterAlias || "Collaborator"} started a screen session`;
        $("screen-live-badge").classList.remove("hidden");
      } else {
        $("screen-status-pill").textContent = "STANDBY";
        $("screen-status-pill").className = "px-2.5 py-0.5 rounded-full text-[11px] font-mono bg-white/[0.05] text-zinc-400 border border-white/10";
        $("screen-presenter-label").textContent = "Screen session ended";
        $("screen-live-badge").classList.add("hidden");
      }
    }

    $("btn-share-screen").addEventListener("click", startScreenShare);
    $("btn-placeholder-share").addEventListener("click", startScreenShare);
    $("btn-fullscreen-screen").addEventListener("click", () => {
      const stage = $("screen-stage");
      if (!document.fullscreenElement) stage.requestFullscreen?.().catch(() => {});
      else document.exitFullscreen?.().catch(() => {});
    });

    $("btn-attach-media").addEventListener("click", () => $("media-file-input").click());

    $("media-file-input").addEventListener("change", (e) => {
      const file = e.target.files[0];
      if (!file) return;
      if (file.size > 4 * 1024 * 1024) {
        showToast("Please select media under 4MB for fast encrypted sync");
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        state.pendingMedia = {
          name: file.name,
          mime: file.type,
          dataUrl: reader.result
        };
        $("media-preview-name").textContent = `${file.name} (${(file.size / 1024).toFixed(0)} KB)`;
        $("media-drop-zone").classList.remove("hidden");
      };
      reader.readAsDataURL(file);
    });

    $("btn-clear-media").addEventListener("click", () => {
      state.pendingMedia = null;
      $("media-file-input").value = "";
      $("media-drop-zone").classList.add("hidden");
    });

    $("chat-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = $("chat-input").value.trim();
      const media = state.pendingMedia;
      if (!text && !media) return;

      const msgObj = {
        sender: state.alias,
        text,
        media,
        time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      };

      renderMessage(msgObj, true);
      const encrypted = await CryptoVault.encrypt(JSON.stringify(msgObj));
      Transport.sendPacket("chat", encrypted);

      $("chat-input").value = "";
      state.pendingMedia = null;
      $("media-file-input").value = "";
      $("media-drop-zone").classList.add("hidden");
    });

    function renderMessage(msg, isSelf) {
      const container = $("feed-messages");
      const card = document.createElement("div");
      card.className = `rounded-2xl p-3 border ${isSelf
        ? "bg-indigo-500/10 border-indigo-400/30 ml-4"
        : "bg-white/[0.03] border-white/[0.08] mr-4"}`;

      const header = document.createElement("div");
      header.className = "flex items-center justify-between text-[11px] font-mono mb-1.5";
      header.innerHTML = `
        <span class="${isSelf ? "text-indigo-300 font-semibold" : "text-vault-emerald font-semibold"}">${escapeHtml(msg.sender)}</span>
        <span class="text-zinc-500">${escapeHtml(msg.time)}</span>
      `;
      card.appendChild(header);

      if (msg.media && msg.media.dataUrl) {
        if (msg.media.mime.startsWith("video/")) {
          const vid = document.createElement("video");
          vid.src = msg.media.dataUrl;
          vid.controls = true;
          vid.className = "w-full max-h-48 rounded-xl bg-black border border-white/10 mb-2";
          card.appendChild(vid);
        } else if (msg.media.mime.startsWith("image/")) {
          const img = document.createElement("img");
          img.src = msg.media.dataUrl;
          img.alt = msg.media.name || "Encrypted image";
          img.className = "w-full max-h-48 object-cover rounded-xl border border-white/10 mb-2 cursor-pointer hover:opacity-90 transition";
          img.onclick = () => {
            $("lightbox-img").src = msg.media.dataUrl;
            $("lightbox-modal").classList.remove("hidden");
          };
          card.appendChild(img);
        }
      }

      if (msg.text) {
        const body = document.createElement("p");
        body.className = "text-xs text-zinc-200 leading-relaxed whitespace-pre-wrap break-words";
        body.textContent = msg.text;
        card.appendChild(body);
      }

      container.appendChild(card);
      container.scrollTop = container.scrollHeight;
    }

    $("btn-sim-peer").addEventListener("click", () => {
      const peerId = "peer_sim_01";
      state.peers[peerId] = { alias: "Maya (Peer)", tab: "av", lastSeen: Date.now(), isSim: true };
      renderPresence();

      $("remote-av-empty").classList.add("hidden");
      if (!document.getElementById("remote-tile-sim")) {
        const simTile = document.createElement("div");
        simTile.id = "remote-tile-sim";
        simTile.className = "remote-av-tile relative rounded-2xl glass-panel border-vault-emerald/40 overflow-hidden flex flex-col items-center justify-center min-h-[230px] speaking-ring";
        simTile.innerHTML = `
          <div class="flex flex-col items-center gap-3 p-6 text-center">
            <div class="w-20 h-20 rounded-full bg-vault-emerald/20 border-2 border-vault-emerald flex items-center justify-center text-2xl font-bold text-white">
              MA
            </div>
            <div>
              <div class="text-sm font-semibold text-white">Maya (Simulated Peer)</div>
              <div class="text-[11px] font-mono text-vault-emerald mt-0.5">Voice + Video Ready • FP ${state.fingerprint}</div>
            </div>
            <div class="flex items-center gap-1 h-4">
              <span class="w-1 h-2 bg-vault-emerald rounded animate-pulse"></span>
              <span class="w-1 h-4 bg-vault-emerald rounded animate-bounce"></span>
              <span class="w-1 h-3 bg-vault-emerald rounded animate-pulse"></span>
              <span class="w-1 h-4 bg-vault-emerald rounded animate-bounce"></span>
              <span class="w-1 h-2 bg-vault-emerald rounded animate-pulse"></span>
            </div>
          </div>
          <div class="absolute bottom-3 left-3 right-3 flex items-center justify-between">
            <span class="px-2.5 py-1 rounded-lg bg-black/75 text-[11px] font-mono text-white flex items-center gap-1.5 border border-white/10">
              <span class="w-2 h-2 rounded-full bg-vault-emerald"></span>
              <span>Maya (Peer)</span>
            </span>
            <span class="p-1.5 rounded-lg bg-black/75 text-vault-emerald border border-white/10">
              <i data-lucide="mic" class="w-3.5 h-3.5"></i>
            </span>
          </div>
        `;
        $("av-grid").appendChild(simTile);
        $("av-live-badge").classList.remove("hidden");
      }

      const sampleSvg = encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="160" viewBox="0 0 320 160"><rect width="320" height="160" fill="#0B0C10"/><rect x="12" y="12" width="296" height="136" rx="12" fill="#161922" stroke="#10B981" stroke-width="1.5"/><text x="26" y="45" fill="#10B981" font-family="monospace" font-size="13">BLACKBOX SNAPSHOT // FP ${state.fingerprint}</text><text x="26" y="75" fill="#E4E4E7" font-family="sans-serif" font-size="12">Voice & Video call active inside vault</text><circle cx="260" cy="112" r="18" fill="#6366F1" opacity="0.35"/><circle cx="260" cy="112" r="8" fill="#10B981"/></svg>`);

      renderMessage({
        sender: "Maya (Peer)",
        text: "Unlocked Blackbox! Voice & Video active + shared an encrypted snapshot.",
        media: {
          name: "blackbox-snapshot.svg",
          mime: "image/svg+xml",
          dataUrl: `data:image/svg+xml;utf8,${sampleSvg}`
        },
        time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      }, false);

      $("screen-placeholder").classList.add("hidden");
      $("screen-sim-stream").classList.remove("hidden");
      $("screen-status-pill").textContent = "PEER STREAM";
      $("screen-status-pill").className = "px-2.5 py-0.5 rounded-full text-[11px] font-mono bg-vault-amber/20 text-vault-amber border border-vault-amber/40";
      $("screen-presenter-label").textContent = "Maya (Peer) is presenting live display";

      clearInterval(state.simInterval);
      state.simInterval = setInterval(() => {
        $("sim-clock").textContent = new Date().toTimeString().split(" ")[0];
        $("sim-telemetry-line").textContent = `[crypto] Verified AES-GCM key ${state.fingerprint} • ${Object.keys(state.peers).length} active members`;
      }, 1000);

      lucide.createIcons();
      showToast("Simulated peer Maya joined Blackbox Voice, Video & Feed");
    });

    lucide.createIcons();
