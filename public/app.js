// public/app.js – overlay “bandeau” de traduction temps réel

const qs = new URLSearchParams(location.search);
const showControls = qs.get("controls") !== "0";

const controls = document.getElementById("controls");
const btnStart = document.getElementById("btnStart");
const btnStop = document.getElementById("btnStop");
const btnClear = document.getElementById("btnClear");
const btnErrors = document.getElementById("btnErrors");
const connState = document.getElementById("connState");
const micState = document.getElementById("micState");
const metaLine = document.getElementById("metaLine");
const statusBadge = document.getElementById("statusBadge");
const micSelect = document.getElementById("micSelect");
const sampleInfo = document.getElementById("sampleInfo");
const logList = document.getElementById("logList");

// UI bandeau transcription
const transcriptEl = document.getElementById("transcript");

function setControlsVisible(isVisible) {
  if (!controls) return;
  controls.classList.toggle("hidden", !isVisible);
}

setControlsVisible(showControls);

let ws;
let audioCtx;
let workletNode;
let micStream;
let started = false;
let selectedMicDeviceId = "";

let frBuf = "";

let transcriptBase = "En attente…";
let targetText = transcriptBase;
let displayText = transcriptBase;

const MAX_CHARS = 520;
const PAUSE_MS = 2800;
let lastActivityAt = Date.now();
let lastBreakAt = 0;

const LOG_LIMIT = 6;
const logBuffer = [];

const ERROR_LIMIT = 120;
const ERROR_STORAGE_KEY = "overlay:errorLogs";
const errorBuffer = [];
const errorChannel = "BroadcastChannel" in window
  ? new BroadcastChannel("overlay-errors")
  : null;

function loadErrorBuffer() {
  try {
    const raw = localStorage.getItem(ERROR_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      errorBuffer.splice(0, errorBuffer.length, ...parsed.slice(0, ERROR_LIMIT));
    }
  } catch {
    // ignore storage issues
  }
}

function persistErrorBuffer() {
  try {
    localStorage.setItem(ERROR_STORAGE_KEY, JSON.stringify(errorBuffer));
  } catch {
    // ignore storage issues
  }
}

function pushErrorLog(message, detail) {
  const entry = {
    ts: Date.now(),
    message: message || "Erreur",
    detail: detail ? String(detail) : ""
  };
  errorBuffer.unshift(entry);
  if (errorBuffer.length > ERROR_LIMIT) errorBuffer.length = ERROR_LIMIT;
  persistErrorBuffer();
  if (errorChannel) {
    errorChannel.postMessage(entry);
  }
}

function pushLog(text) {
  if (!logList) return;
  const time = new Date().toLocaleTimeString("fr-FR", { hour12: false });
  logBuffer.unshift(`[${time}] ${text}`);
  if (logBuffer.length > LOG_LIMIT) logBuffer.length = LOG_LIMIT;
  logList.innerHTML = "";
  for (const line of logBuffer) {
    const item = document.createElement("div");
    item.textContent = line;
    logList.appendChild(item);
  }
}

loadErrorBuffer();

function setTargetText(nextText) {
  targetText = trimTranscript(nextText || "");
}

function refreshTranscriptTarget() {
  const live = (frBuf || "").trim();
  const base = transcriptBase === "En attente…" ? "" : transcriptBase;
  if (!base && !live) {
    setTargetText(transcriptBase);
    return;
  }
  if (!live) {
    setTargetText(base);
    return;
  }
  const sep = base && !base.endsWith("\n") ? " " : "";
  setTargetText(`${base}${sep}${live}`);
}

function trimTranscript(text) {
  if (text.length <= MAX_CHARS) return text;
  let trimmed = text.slice(text.length - MAX_CHARS);
  const firstNonSpace = trimmed.search(/\S/);
  if (firstNonSpace > 0) trimmed = trimmed.slice(firstNonSpace);
  return trimmed;
}

function markActivity() {
  lastActivityAt = Date.now();
}

function insertLineBreak() {
  if (!transcriptBase || transcriptBase === "En attente…") return;
  if (transcriptBase.endsWith("\n")) return;
  transcriptBase = `${transcriptBase}\n`;
  transcriptBase = trimTranscript(transcriptBase);
  lastBreakAt = Date.now();
  refreshTranscriptTarget();
}

function tickTyping() {
  if (!transcriptEl) return;
  if (displayText.length < targetText.length) {
    const remaining = targetText.length - displayText.length;
    const step = Math.max(1, Math.min(8, Math.ceil(remaining / 14)));
    displayText += targetText.slice(displayText.length, displayText.length + step);
  } else if (displayText.length > targetText.length) {
    displayText = targetText;
  }

  const isUpdating = displayText.length !== targetText.length;
  transcriptEl.classList.toggle("updating", isUpdating);

  if (transcriptEl.textContent !== displayText) {
    transcriptEl.textContent = displayText || " ";
  }

  requestAnimationFrame(tickTyping);
}

requestAnimationFrame(tickTyping);
refreshTranscriptTarget();
setInterval(() => {
  const now = Date.now();
  if (frBuf.trim()) return;
  if (now - lastActivityAt < PAUSE_MS) return;
  if (now - lastBreakAt < PAUSE_MS) return;
  insertLineBreak();
}, 500);

function setConn(text) {
  if (connState) connState.textContent = text;
}

function setMicState(text) {
  if (micState) micState.textContent = text;
}

function setSampleInfoText() {
  if (!sampleInfo) return;
  const inRate = audioCtx?.sampleRate;
  const outRate = 24000;
  sampleInfo.textContent = inRate
    ? `Entrée: ${inRate} Hz • Sortie: ${outRate} Hz (PCM16 mono)`
    : `Sortie: ${outRate} Hz (PCM16 mono)`;
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function animatePushFinal(finalFr) {
  const text = (finalFr || "").trim();
  if (!text) return;
  if (transcriptBase === "En attente…") {
    transcriptBase = text;
  } else {
    const sep = transcriptBase.endsWith("\n") ? "" : " ";
    transcriptBase = `${transcriptBase}${sep}${text}`;
  }
  transcriptBase = trimTranscript(transcriptBase);
  refreshTranscriptTarget();
  markActivity();
}

function connectWS() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}`);

  ws.addEventListener("open", () => {
    setConn("WS: connecté ✅");
    if (statusBadge) statusBadge.textContent = "LIVE";
    pushLog("WS connecté");
  });

  ws.addEventListener("close", () => {
    setConn("WS: fermé");
    if (statusBadge) statusBadge.textContent = "OFF";
    pushLog("WS fermé");
  });

  ws.addEventListener("error", () => {
    setConn("WS: erreur");
    if (statusBadge) statusBadge.textContent = "ERR";
    pushLog("WS erreur");
    pushErrorLog("WS erreur");
    // eslint-disable-next-line no-console
    console.error("WS error event");
  });

  ws.addEventListener("message", (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    const t = msg?.type;

    if (t === "meta") {
      if (metaLine) {
        metaLine.textContent = `Machine: ${msg.hostname} • Modèle: ${msg.model}`;
      }
      return;
    }

    // Traduction FR (live + final)
    if (t === "response.output_text.delta") {
      frBuf += msg.delta || "";
      markActivity();
      refreshTranscriptTarget();
      return;
    }
    if (t === "response.output_text.done") {
      const finalText = (msg.text || frBuf).trim();
      if (finalText) {
        animatePushFinal(finalText);
      }
      frBuf = "";
      markActivity();
      refreshTranscriptTarget();
      return;
    }

    if (t === "error") {
      const e = msg.error || {};
      if (statusBadge) statusBadge.textContent = "ERR";
      pushLog("Erreur API reçue");
      pushErrorLog("Erreur API", e?.message || e?.type || "");
      // On journalise l'erreur en console, mais on évite les messages techniques dans la banderole.
      // eslint-disable-next-line no-console
      console.error("OpenAI error event", e);
      return;
    }

    if (t === "cleared") {
      frBuf = "";
      transcriptBase = "En attente…";
      displayText = transcriptBase;
      setTargetText(transcriptBase);
      if (transcriptEl) transcriptEl.textContent = transcriptBase;
      lastActivityAt = Date.now();
      lastBreakAt = 0;
    }
  });
}

async function startAudio() {
  if (audioCtx || micStream) return;

  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: selectedMicDeviceId ? { exact: selectedMicDeviceId } : undefined,
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("getUserMedia error", err);
    if (statusBadge) statusBadge.textContent = "ERR";
    setMicState("MIC: erreur");
    pushLog("Erreur micro (permissions)");
    pushErrorLog("Erreur micro", err?.message || "");
    // Message utilisateur très court et générique
    animatePushFinal("Le micro est indisponible (permissions ou périphérique).");
    return;
  }

  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  await audioCtx.audioWorklet.addModule("/audio-worklet.js");
  setSampleInfoText();

  const src = audioCtx.createMediaStreamSource(micStream);
  workletNode = new AudioWorkletNode(audioCtx, "pcm16-downsampler");

  workletNode.port.onmessage = (ev) => {
    const buf = ev.data;
    if (!buf || !ws || ws.readyState !== WebSocket.OPEN) return;
    const b64 = arrayBufferToBase64(buf);
    try {
      ws.send(JSON.stringify({ type: "audio", audio: b64 }));
    } catch (e) {
      pushErrorLog("WS send error", e?.message || "");
      console.error("WS send error", e);
    }
  };

  // On connecte au destination pour que le graphe reste “vivant”, mais le worklet ne sort pas de son.
  src.connect(workletNode);
  workletNode.connect(audioCtx.destination);
  setMicState("MIC: actif ✅");
  pushLog("Micro actif");

  // Après permission, les labels des devices deviennent disponibles
  refreshMicList().catch(() => {});
}

async function stopAudio() {
  started = false;
  if (statusBadge) statusBadge.textContent = "OFF";

  try {
    if (workletNode) {
      try { workletNode.disconnect(); } catch {}
      try { workletNode.port?.close?.(); } catch {}
    }
  } finally {
    workletNode = undefined;
  }

  try {
    if (micStream) {
      for (const track of micStream.getTracks()) track.stop();
    }
  } finally {
    micStream = undefined;
  }

  try {
    if (audioCtx) {
      try { await audioCtx.close(); } catch {}
    }
  } finally {
    audioCtx = undefined;
  }

  setMicState("MIC: stop");
  setSampleInfoText();
  pushLog("Micro arrêté");
}

function clearAll() {
  frBuf = "";
  transcriptBase = "En attente…";
  displayText = transcriptBase;
  setTargetText(transcriptBase);
  if (transcriptEl) transcriptEl.textContent = transcriptBase;
  lastActivityAt = Date.now();
  lastBreakAt = 0;
  pushLog("Banderole effacée");
}

async function refreshMicList() {
  if (!micSelect) return;

  const devices = await navigator.mediaDevices.enumerateDevices();
  const mics = devices.filter((d) => d.kind === "audioinput");

  const prev = selectedMicDeviceId;
  micSelect.innerHTML = "";

  const optAuto = document.createElement("option");
  optAuto.value = "";
  optAuto.textContent = "Auto (par défaut)";
  micSelect.appendChild(optAuto);

  for (const d of mics) {
    const opt = document.createElement("option");
    opt.value = d.deviceId;
    opt.textContent = d.label || `Micro (${d.deviceId.slice(0, 8)}…)`;
    micSelect.appendChild(opt);
  }

  micSelect.value = prev && mics.some((m) => m.deviceId === prev) ? prev : "";
}

// Wiring des boutons (contrôles cachés par défaut sur l’overlay final)
if (btnStart) {
  btnStart.addEventListener("click", async () => {
    if (started) return;
    started = true;

    if (!ws || ws.readyState !== WebSocket.OPEN) {
      connectWS();
    }

    try {
      await startAudio();
      if (statusBadge) statusBadge.textContent = "LIVE";
    } catch (err) {
      console.error("startAudio failed", err);
      pushErrorLog("startAudio failed", err?.message || "");
      if (statusBadge) statusBadge.textContent = "ERR";
      started = false;
    }
  });
}

if (btnStop) {
  btnStop.addEventListener("click", async () => {
    await stopAudio();
  });
}

if (btnClear) {
  btnClear.addEventListener("click", () => {
    clearAll();
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: "clear" }));
      } catch {
        // ignore
      }
    }
  });
}

if (btnErrors) {
  btnErrors.addEventListener("click", () => {
    window.open("/errors.html", "_blank", "noopener");
  });
}

if (micSelect) {
  micSelect.addEventListener("change", async () => {
    selectedMicDeviceId = micSelect.value || "";
    if (!started) return;
    await stopAudio();
    started = true;
    await startAudio();
  });
}

// Prépare le menu (labels micro visibles après permission)
setMicState("MIC: stop");
setSampleInfoText();
pushLog("Interface prête");
if (navigator.mediaDevices?.addEventListener) {
  navigator.mediaDevices.addEventListener("devicechange", () => {
    refreshMicList().catch(() => {});
  });
}
refreshMicList().catch(() => {});

// Toggle menu via touche Control (pratique en démo)
window.addEventListener("keydown", (ev) => {
  if (ev.key !== "Control") return;
  if (!controls) return;
  const isHidden = controls.classList.contains("hidden");
  setControlsVisible(isHidden);
});

window.addEventListener("error", (ev) => {
  const message = ev?.message || ev?.error?.message || "Erreur JS";
  pushErrorLog("Erreur JS", message);
  // eslint-disable-next-line no-console
  console.error("JS error", ev?.error || message);
});

window.addEventListener("unhandledrejection", (ev) => {
  const reason = ev?.reason?.message || ev?.reason || "Promise rejetee";
  pushErrorLog("Promise rejetee", reason);
  // eslint-disable-next-line no-console
  console.error("Unhandled rejection", ev?.reason || reason);
});

// Pour le mode “kiosque” / incrustation: on connecte le WS tout de suite
connectWS();

