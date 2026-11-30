import { getDashboardSnapshot, resetDemoState } from "./support-tools.js";
import {
  DirectGeminiSession,
  FALLBACK_LIVE_MODELS,
  discoverLiveModelsDirect,
} from "./gemini-direct.js";

const VOICES = ["Aoede", "Puck", "Kore", "Fenrir", "Charon"];
const DEFAULT_VOICE = "Aoede";
const STORAGE_KEY = "voice_demo_key";

const el = {
  modelSelect: document.getElementById("modelSelect"),
  voiceSelect: document.getElementById("voiceSelect"),
  keySetupBtn: document.getElementById("keySetupBtn"),
  keyDot: document.getElementById("keyDot"),
  keyBtnLabel: document.getElementById("keyBtnLabel"),
  resetDemoBtn: document.getElementById("resetDemoBtn"),
  voiceOrb: document.getElementById("voiceOrb"),
  voiceStateLabel: document.getElementById("voiceStateLabel"),
  callTimer: document.getElementById("callTimer"),
  startCallBtn: document.getElementById("startCallBtn"),
  muteBtn: document.getElementById("muteBtn"),
  endCallBtn: document.getElementById("endCallBtn"),
  transcriptFeed: document.getElementById("transcriptFeed"),
  textChatForm: document.getElementById("textChatForm"),
  textChatInput: document.getElementById("textChatInput"),
  sendTextBtn: document.getElementById("sendTextBtn"),
  customerTabs: document.getElementById("customerTabs"),
  workspaceCard: document.getElementById("workspaceCard"),
  toolStream: document.getElementById("toolStream"),
  ticketList: document.getElementById("ticketList"),
  ticketCount: document.getElementById("ticketCount"),
  keyModal: document.getElementById("keyModal"),
  closeModalBtn: document.getElementById("closeModalBtn"),
  cancelModalBtn: document.getElementById("cancelModalBtn"),
  apiKeyInput: document.getElementById("apiKeyInput"),
  saveEnvCheckbox: document.getElementById("saveEnvCheckbox"),
  copyInviteBtn: document.getElementById("copyInviteBtn"),
  saveKeyBtn: document.getElementById("saveKeyBtn"),
  keyErrorMsg: document.getElementById("keyErrorMsg"),
  keySuccessMsg: document.getElementById("keySuccessMsg"),
};

const state = {
  mode: "static", // "backend" when FastAPI API is present, "static" on GitHub Pages
  configured: false,
  inviteLocked: false,
  staticKey: "",
  ws: null,
  directSession: null,
  audioCtx: null,
  micStream: null,
  micNode: null,
  silentGain: null,
  playbackNode: null,
  muted: false,
  callActive: false,
  sessionReady: false,
  callStartMs: 0,
  timerHandle: null,
  activeTurnBubble: null,
  activeTurnRole: null,
  dashboard: null,
  selectedWorkspaceId: null,
  toolEntries: [],
};

// Extract #key=... boss invite hash before anything else and scrub it from URL bar
(function extractInviteHashKey() {
  if (!window.location.hash) return;
  const hashParams = new URLSearchParams(window.location.hash.slice(1));
  const hashKey = (hashParams.get("key") || "").trim();
  if (hashKey) {
    state.staticKey = hashKey;
    state.inviteLocked = true;
    try {
      sessionStorage.setItem(STORAGE_KEY, hashKey);
    } catch {
      // ignore storage errors
    }
    history.replaceState(null, "", window.location.pathname + window.location.search);
  }
})();

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function statusTagClass(status) {
  const s = String(status || "").toUpperCase();
  if (s === "HEALTHY") return "tag-healthy";
  if (s === "CRITICAL" || s === "HIGH") return "tag-critical";
  return "tag-warn";
}

function setOrbState(mode, label) {
  el.voiceOrb.className = `voice-orb state-${mode}`;
  el.voiceStateLabel.textContent = label;
}

function setOrbEnergy(rms) {
  const scale = 1 + Math.min(0.24, rms * 1.9);
  el.voiceOrb.style.setProperty("--orb-scale", scale.toFixed(3));
}

function clearTranscriptEmptyState() {
  const empty = el.transcriptFeed.querySelector(".empty-state");
  if (empty) empty.remove();
}

function appendSystemBubble(text) {
  clearTranscriptEmptyState();
  state.activeTurnBubble = null;
  state.activeTurnRole = null;
  const div = document.createElement("div");
  div.className = "msg-bubble msg-system";
  div.textContent = text;
  el.transcriptFeed.appendChild(div);
  el.transcriptFeed.scrollTop = el.transcriptFeed.scrollHeight;
}

function appendTranscriptChunk(role, textChunk) {
  if (!textChunk) return;
  clearTranscriptEmptyState();

  if (state.activeTurnRole !== role || !state.activeTurnBubble) {
    const bubble = document.createElement("div");
    bubble.className = `msg-bubble ${role === "user" ? "msg-user" : "msg-agent"}`;
    const roleSpan = document.createElement("span");
    roleSpan.className = "msg-role";
    roleSpan.textContent = role === "user" ? "Caller (You)" : "Aria • Technical Support";
    const textSpan = document.createElement("span");
    textSpan.className = "msg-text";
    textSpan.textContent = textChunk;
    bubble.appendChild(roleSpan);
    bubble.appendChild(textSpan);
    el.transcriptFeed.appendChild(bubble);
    state.activeTurnBubble = textSpan;
    state.activeTurnRole = role;
  } else {
    state.activeTurnBubble.textContent += textChunk;
  }

  el.transcriptFeed.scrollTop = el.transcriptFeed.scrollHeight;
}

function finalizeTurn() {
  state.activeTurnBubble = null;
  state.activeTurnRole = null;
}

function renderDashboard(snapshot) {
  if (!snapshot) return;
  state.dashboard = snapshot;
  const customers = snapshot.customers || {};
  const customerIds = Object.keys(customers);

  if (!state.selectedWorkspaceId || !customers[state.selectedWorkspaceId]) {
    state.selectedWorkspaceId = snapshot.active_workspace_id || customerIds[0];
  }

  el.customerTabs.innerHTML = customerIds
    .map((id) => {
      const c = customers[id];
      const activeClass = id === state.selectedWorkspaceId ? "active" : "";
      return `<button class="tab-btn ${activeClass}" data-ws="${escapeHtml(id)}">${escapeHtml(c.company)}</button>`;
    })
    .join("");

  el.customerTabs.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedWorkspaceId = btn.dataset.ws;
      renderDashboard(state.dashboard);
    });
  });

  const ws = customers[state.selectedWorkspaceId];
  if (ws) {
    const subsHtml = Object.entries(ws.subsystems || {})
      .map(([, sub]) => {
        const sLower = String(sub.status || "healthy").toLowerCase();
        const tagCls = statusTagClass(sub.status);
        return `
          <div class="sub-card status-${escapeHtml(sLower)}">
            <div class="sub-top">
              <span class="sub-name">${escapeHtml(sub.name)}</span>
              <span class="tag ${tagCls}">${escapeHtml(sub.status)}</span>
            </div>
            <p class="sub-desc">${escapeHtml(sub.summary)}</p>
          </div>
        `;
      })
      .join("");

    el.workspaceCard.innerHTML = `
      <div class="ws-meta">
        <div>
          <h3>${escapeHtml(ws.company)} <span class="hint-sm">(${escapeHtml(ws.workspace_id)})</span></h3>
          <p class="ws-sub">${escapeHtml(ws.contact_name)} • ${escapeHtml(ws.role)} • ${escapeHtml(ws.email)}</p>
        </div>
        <span class="pill pill-subtle">${escapeHtml(ws.plan)} • ${escapeHtml(ws.region)}</span>
      </div>
      <div class="subsystem-grid">${subsHtml}</div>
    `;
  }

  const tickets = snapshot.tickets || [];
  el.ticketCount.textContent = String(tickets.length);
  el.ticketList.innerHTML = tickets.length
    ? tickets
        .map(
          (t) => `
          <div class="ticket-item">
            <div class="ticket-top">
              <strong>${escapeHtml(t.ticket_id)} • ${escapeHtml(t.company)}</strong>
              <span class="tag ${statusTagClass(t.priority)}">${escapeHtml(t.priority)}</span>
            </div>
            <div class="ticket-summary"><strong>${escapeHtml(t.subject)}</strong></div>
            <p class="ticket-summary">${escapeHtml(t.summary)}</p>
          </div>
        `
        )
        .join("")
    : '<div class="empty-state">No open tickets.</div>';
}

function renderToolStream() {
  if (state.toolEntries.length === 0) {
    el.toolStream.innerHTML = '<div class="empty-state">Tool calls (CRM lookup, diagnostics, fixes) will appear here live.</div>';
    return;
  }

  el.toolStream.innerHTML = state.toolEntries
    .map((entry) => {
      const badge = entry.pending
        ? '<span class="tag tag-warn">RUNNING</span>'
        : `<span class="tag tag-healthy">${escapeHtml(entry.durationMs)} ms</span>`;
      const body = entry.pending
        ? `Args: ${escapeHtml(JSON.stringify(entry.args))}`
        : `${escapeHtml(JSON.stringify(entry.args))} -> ${escapeHtml(entry.summary)}`;
      return `
        <div class="tool-item">
          <div class="tool-top">
            <span class="tool-name">${escapeHtml(entry.name)}()</span>
            ${badge}
          </div>
          <p class="tool-body">${body}</p>
        </div>
      `;
    })
    .join("");
}

function summarizeToolResult(name, result) {
  if (!result) return "Done";
  if (result.error) return result.error;
  if (name === "lookup_customer" && result.found) {
    return `Matched ${result.contact_name} @ ${result.company} (${result.workspace_id})`;
  }
  if (name === "run_workspace_diagnostics") {
    return `${result.company}: ${result.issue_count} issue(s) found (${result.overall_status})`;
  }
  if (name === "search_knowledge_base") {
    const titles = (result.articles || []).map((a) => a.id).join(", ");
    return `Matched runbooks: ${titles || "none"}`;
  }
  if (name === "execute_remediation") {
    return result.message || `Updated ${result.subsystem} -> ${result.new_status}`;
  }
  if (name === "create_support_ticket" && result.ticket) {
    return `Opened ${result.ticket.ticket_id} (${result.ticket.priority})`;
  }
  return "Completed";
}

function applyStatusPayload(status) {
  state.configured = Boolean(status.configured);
  el.keyDot.className = `status-dot ${state.configured ? "dot-ok" : "dot-warn"}`;
  el.keyBtnLabel.textContent = state.configured ? "API Ready" : "API Key Setup";

  if ((status.public_mode || state.inviteLocked) && state.configured) {
    el.keySetupBtn.classList.add("hidden");
  } else {
    el.keySetupBtn.classList.remove("hidden");
  }

  el.modelSelect.innerHTML = (status.models || [])
    .map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`)
    .join("");
  if (status.default_model) {
    el.modelSelect.value = status.default_model;
  }

  el.voiceSelect.innerHTML = (status.voices || [])
    .map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`)
    .join("");
  if (status.default_voice) {
    el.voiceSelect.value = status.default_voice;
  }
}

function getStoredStaticKey() {
  if (state.staticKey) return state.staticKey;
  try {
    return (sessionStorage.getItem(STORAGE_KEY) || localStorage.getItem(STORAGE_KEY) || "").trim();
  } catch {
    return "";
  }
}

async function loadStaticMode() {
  state.mode = "static";
  const key = getStoredStaticKey();
  state.staticKey = key;
  const models = key ? await discoverLiveModelsDirect(key) : [...FALLBACK_LIVE_MODELS];
  applyStatusPayload({
    configured: Boolean(key),
    models,
    default_model: models[0] || FALLBACK_LIVE_MODELS[0],
    voices: VOICES,
    default_voice: DEFAULT_VOICE,
  });
  renderDashboard(getDashboardSnapshot());
}

async function fetchInitialData() {
  try {
    const statusRes = await fetch("./api/status");
    const contentType = statusRes.headers.get("content-type") || "";
    if (statusRes.ok && contentType.includes("application/json")) {
      state.mode = "backend";
      const [statusData, stateRes] = await Promise.all([statusRes.json(), fetch("./api/state")]);
      applyStatusPayload(statusData);
      renderDashboard(await stateRes.json());
      return;
    }
  } catch {
    // Fall back to static browser-direct mode
  }
  await loadStaticMode();
}

function updateTimer() {
  const elapsedSec = Math.floor((Date.now() - state.callStartMs) / 1000);
  const mm = String(Math.floor(elapsedSec / 60)).padStart(2, "0");
  const ss = String(elapsedSec % 60).padStart(2, "0");
  el.callTimer.textContent = `${mm}:${ss}`;
}

function setCallUiActive(active) {
  state.callActive = active;
  el.startCallBtn.disabled = active;
  el.muteBtn.disabled = !active;
  el.endCallBtn.disabled = !active;
  el.textChatInput.disabled = !active;
  el.sendTextBtn.disabled = !active;
  el.modelSelect.disabled = active;
  el.voiceSelect.disabled = active;

  if (active) {
    state.callStartMs = Date.now();
    updateTimer();
    state.timerHandle = setInterval(updateTimer, 1000);
  } else {
    clearInterval(state.timerHandle);
    state.timerHandle = null;
    state.muted = false;
    el.muteBtn.textContent = "Mute Mic";
    setOrbEnergy(0);
    setOrbState("idle", "Ready to connect");
  }
}

function handleToolStart(id, name, args) {
  setOrbState("tool", `Running ${name}...`);
  state.toolEntries.unshift({ id, name, args, pending: true });
  renderToolStream();
}

function handleToolEnd(id, name, args, result, durationMs, dashboard) {
  const item = state.toolEntries.find((t) => t.id === id && t.pending);
  const summary = summarizeToolResult(name, result);
  if (item) {
    item.pending = false;
    item.durationMs = durationMs;
    item.summary = summary;
  } else {
    state.toolEntries.unshift({ id, name, args, pending: false, durationMs, summary });
  }
  renderToolStream();
  if (dashboard) {
    state.selectedWorkspaceId = dashboard.active_workspace_id;
    renderDashboard(dashboard);
  }
}

async function startVoiceCall() {
  if (!state.configured) {
    openKeyModal();
    return;
  }

  try {
    state.sessionReady = false;
    setOrbState("tool", "Connecting audio & Gemini Live...");
    el.startCallBtn.disabled = true;

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false,
      },
    });
    state.micStream = stream;

    const audioCtx = new (window.AudioContext || window.webkitAudioContext)({
      latencyHint: "interactive",
    });
    state.audioCtx = audioCtx;
    if (audioCtx.state === "suspended") {
      await audioCtx.resume();
    }

    const workletUrl = new URL("./audio-worklet.js?v=3", import.meta.url).href;
    await audioCtx.audioWorklet.addModule(workletUrl);

    const micSource = audioCtx.createMediaStreamSource(stream);
    const micNode = new AudioWorkletNode(audioCtx, "mic-capture-processor");
    const silentGain = audioCtx.createGain();
    silentGain.gain.value = 0;
    const playbackNode = new AudioWorkletNode(audioCtx, "pcm-playback-processor");
    playbackNode.connect(audioCtx.destination);
    micSource.connect(micNode);
    micNode.connect(silentGain);
    silentGain.connect(audioCtx.destination);

    state.micNode = micNode;
    state.silentGain = silentGain;
    state.playbackNode = playbackNode;

    playbackNode.port.onmessage = (event) => {
      const { rms, bufferedSamples } = event.data || {};
      if (bufferedSamples > 0) {
        setOrbState("speaking", "Aria Speaking (Interrupt anytime)");
        setOrbEnergy(rms || 0);
      } else if (state.callActive && el.voiceOrb.classList.contains("state-speaking")) {
        setOrbState("listening", state.muted ? "Mic Muted" : "Listening — Speak Naturally");
      }
    };

    const selectedModel = el.modelSelect.value;
    const selectedVoice = el.voiceSelect.value;

    if (state.mode === "static") {
      const session = new DirectGeminiSession({
        apiKey: state.staticKey,
        model: selectedModel,
        voice: selectedVoice,
        callbacks: {
          onReady: () => {
            state.sessionReady = true;
            setCallUiActive(true);
            setOrbState("listening", "Listening — Speak Naturally");
            appendSystemBubble(`Connected (${selectedModel} • ${selectedVoice})`);
          },
          onAudio: (pcmBuffer) => {
            state.playbackNode?.port.postMessage({ type: "push", buffer: pcmBuffer }, [pcmBuffer]);
          },
          onInterrupted: () => {
            state.playbackNode?.port.postMessage({ type: "clear" });
            finalizeTurn();
            setOrbState("listening", "Interrupted — Listening");
          },
          onTranscript: (role, text) => appendTranscriptChunk(role, text),
          onTurnComplete: () => finalizeTurn(),
          onToolStart: (id, name, args) => handleToolStart(id, name, args),
          onToolEnd: (id, name, args, result, durationMs, dashboard) =>
            handleToolEnd(id, name, args, result, durationMs, dashboard),
          onError: (message) => {
            appendSystemBubble(`Error: ${message}`);
            stopVoiceCall();
          },
          onClose: () => {
            if (state.callActive) {
              appendSystemBubble("Call ended.");
            }
            cleanupAudioAndSocket();
            setCallUiActive(false);
          },
        },
      });
      state.directSession = session;
      session.connect();

      micNode.port.onmessage = (event) => {
        if (!state.callActive || !state.sessionReady || state.muted || !state.directSession) return;
        const { pcmBuffer, rms } = event.data;
        state.directSession.sendPcm(pcmBuffer);
        if (!el.voiceOrb.classList.contains("state-speaking")) {
          setOrbEnergy(rms || 0);
        }
      };
      return;
    }

    // Backend WebSocket mode
    const wsUrl = new URL("./ws/voice", window.location.href);
    wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
    wsUrl.searchParams.set("model", selectedModel);
    wsUrl.searchParams.set("voice", selectedVoice);
    const ws = new WebSocket(wsUrl.toString());
    ws.binaryType = "arraybuffer";
    state.ws = ws;

    ws.onopen = () => {
      setCallUiActive(true);
      setOrbState("listening", "Session connected...");
      appendSystemBubble(`Connected (${selectedModel} • ${selectedVoice})`);
    };

    micNode.port.onmessage = (event) => {
      if (
        !state.callActive ||
        !state.sessionReady ||
        state.muted ||
        !state.ws ||
        state.ws.readyState !== WebSocket.OPEN ||
        state.ws.bufferedAmount >= 16384
      ) {
        return;
      }
      const { pcmBuffer, rms } = event.data;
      state.ws.send(pcmBuffer);
      if (!el.voiceOrb.classList.contains("state-speaking")) {
        setOrbEnergy(rms || 0);
      }
    };

    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        state.playbackNode?.port.postMessage({ type: "push", buffer: event.data }, [event.data]);
        return;
      }

      const msg = JSON.parse(event.data);
      if (msg.type === "session_ready") {
        state.sessionReady = true;
        setOrbState("listening", "Listening — Speak Naturally");
      } else if (msg.type === "interrupted") {
        state.playbackNode?.port.postMessage({ type: "clear" });
        finalizeTurn();
        setOrbState("listening", "Interrupted — Listening");
      } else if (msg.type === "transcript") {
        appendTranscriptChunk(msg.role, msg.text);
      } else if (msg.type === "turn_complete") {
        finalizeTurn();
      } else if (msg.type === "tool_start") {
        handleToolStart(msg.id, msg.name, msg.args);
      } else if (msg.type === "tool_end") {
        handleToolEnd(msg.id, msg.name, msg.args, msg.result, msg.duration_ms, msg.dashboard);
      } else if (msg.type === "error") {
        appendSystemBubble(`Error: ${msg.message}`);
        stopVoiceCall();
      }
    };

    ws.onclose = () => {
      if (state.callActive) {
        appendSystemBubble("Call ended.");
      }
      cleanupAudioAndSocket();
      setCallUiActive(false);
    };

    ws.onerror = () => {
      appendSystemBubble("WebSocket connection error.");
    };
  } catch (err) {
    appendSystemBubble(`Could not start audio call: ${err.message || err}`);
    cleanupAudioAndSocket();
    setCallUiActive(false);
  }
}

function cleanupAudioAndSocket() {
  state.sessionReady = false;
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.close();
  }
  state.ws = null;

  if (state.directSession) {
    state.directSession.close();
    state.directSession = null;
  }

  if (state.micNode) {
    state.micNode.disconnect();
    state.micNode = null;
  }
  if (state.silentGain) {
    state.silentGain.disconnect();
    state.silentGain = null;
  }
  if (state.playbackNode) {
    state.playbackNode.port.postMessage({ type: "clear" });
    state.playbackNode.disconnect();
    state.playbackNode = null;
  }
  if (state.micStream) {
    state.micStream.getTracks().forEach((track) => track.stop());
    state.micStream = null;
  }
  if (state.audioCtx) {
    state.audioCtx.close().catch(() => {});
    state.audioCtx = null;
  }
  finalizeTurn();
}

function stopVoiceCall() {
  cleanupAudioAndSocket();
  setCallUiActive(false);
}

function openKeyModal() {
  el.keyErrorMsg.classList.add("hidden");
  el.keySuccessMsg.classList.add("hidden");
  el.keyModal.classList.remove("hidden");
  el.apiKeyInput.focus();
}

function closeKeyModal() {
  el.keyModal.classList.add("hidden");
}

el.startCallBtn.addEventListener("click", startVoiceCall);
el.endCallBtn.addEventListener("click", () => {
  appendSystemBubble("Call ended by user.");
  stopVoiceCall();
});

el.muteBtn.addEventListener("click", () => {
  state.muted = !state.muted;
  el.muteBtn.textContent = state.muted ? "Unmute Mic" : "Mute Mic";
  if (state.muted) {
    if (state.mode === "static" && state.directSession) {
      state.directSession.sendAudioStreamEnd();
    } else if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({ type: "audio_stream_end" }));
    }
    setOrbState("listening", "Mic Muted");
  } else {
    setOrbState("listening", "Listening — Speak Naturally");
  }
});

el.textChatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = el.textChatInput.value.trim();
  if (!text) return;
  if (state.mode === "static") {
    if (!state.directSession?.ready) return;
    finalizeTurn();
    appendTranscriptChunk("user", text);
    finalizeTurn();
    state.directSession.sendText(text);
    el.textChatInput.value = "";
    return;
  }
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return;
  finalizeTurn();
  appendTranscriptChunk("user", text);
  finalizeTurn();
  state.ws.send(JSON.stringify({ type: "text", text }));
  el.textChatInput.value = "";
});

el.resetDemoBtn.addEventListener("click", async () => {
  let snapshot;
  if (state.mode === "backend") {
    const res = await fetch("./api/reset", { method: "POST" });
    snapshot = await res.json();
  } else {
    snapshot = resetDemoState();
  }
  state.selectedWorkspaceId = snapshot.active_workspace_id;
  state.toolEntries = [];
  renderToolStream();
  renderDashboard(snapshot);
  appendSystemBubble("Demo workspaces & tickets reset to initial issues.");
});

el.keySetupBtn.addEventListener("click", openKeyModal);
el.closeModalBtn.addEventListener("click", closeKeyModal);
el.cancelModalBtn.addEventListener("click", closeKeyModal);

el.copyInviteBtn.addEventListener("click", async () => {
  el.keyErrorMsg.classList.add("hidden");
  el.keySuccessMsg.classList.add("hidden");
  const key = (el.apiKeyInput.value.trim() || state.staticKey || getStoredStaticKey()).trim();
  if (!key) {
    el.keyErrorMsg.textContent = "Paste your free Google AI Studio key first to generate an invite link.";
    el.keyErrorMsg.classList.remove("hidden");
    return;
  }
  const inviteUrl = `${window.location.origin}${window.location.pathname}#key=${encodeURIComponent(key)}`;
  try {
    await navigator.clipboard.writeText(inviteUrl);
    el.keySuccessMsg.textContent = "Boss invite link copied to clipboard! (The #key fragment never hits GitHub servers.)";
    el.keySuccessMsg.classList.remove("hidden");
  } catch {
    el.keyErrorMsg.textContent = `Copy failed — copy manually: ${inviteUrl}`;
    el.keyErrorMsg.classList.remove("hidden");
  }
});

el.saveKeyBtn.addEventListener("click", async () => {
  el.keyErrorMsg.classList.add("hidden");
  el.keySuccessMsg.classList.add("hidden");
  const apiKey = el.apiKeyInput.value.trim();
  if (!apiKey) {
    el.keyErrorMsg.textContent = "Please paste your Google AI Studio API key.";
    el.keyErrorMsg.classList.remove("hidden");
    return;
  }

  el.saveKeyBtn.disabled = true;
  try {
    if (state.mode === "backend") {
      const res = await fetch("./api/set-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: apiKey,
          save_to_env: el.saveEnvCheckbox.checked,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Failed to save key");
      }
      applyStatusPayload(data);
    } else {
      state.staticKey = apiKey;
      try {
        sessionStorage.setItem(STORAGE_KEY, apiKey);
        if (el.saveEnvCheckbox.checked) {
          localStorage.setItem(STORAGE_KEY, apiKey);
        } else {
          localStorage.removeItem(STORAGE_KEY);
        }
      } catch {
        // ignore storage errors
      }
      const models = await discoverLiveModelsDirect(apiKey);
      applyStatusPayload({
        configured: true,
        models,
        default_model: models[0] || FALLBACK_LIVE_MODELS[0],
        voices: VOICES,
        default_voice: DEFAULT_VOICE,
      });
    }
    el.apiKeyInput.value = "";
    closeKeyModal();
  } catch (err) {
    el.keyErrorMsg.textContent = err.message || String(err);
    el.keyErrorMsg.classList.remove("hidden");
  } finally {
    el.saveKeyBtn.disabled = false;
  }
});

fetchInitialData().catch((err) => {
  appendSystemBubble(`Initialization warning: ${err.message}`);
});
