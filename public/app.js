// public/app.js – overlay “bandeau” de traduction temps réel

const qs = new URLSearchParams(location.search);
const showControls = qs.get("controls") !== "0";

const controls = document.getElementById("controls");
const btnStart = document.getElementById("btnStart");
const btnStop = document.getElementById("btnStop");
const btnClear = document.getElementById("btnClear");
const btnConsole = document.getElementById("btnConsole");
const btnOverlay = document.getElementById("btnOverlay");
const connState = document.getElementById("connState");
const micState = document.getElementById("micState");
const metaLine = document.getElementById("metaLine");
const statusBadge = document.getElementById("statusBadge");
const micSelect = document.getElementById("micSelect");
const sampleInfo = document.getElementById("sampleInfo");
const logList = document.getElementById("logList");
const pauseMsInput = document.getElementById("pauseMsInput");
const typingSpeedInput = document.getElementById("typingSpeedInput");
const blurPxInput = document.getElementById("blurPxInput");
const consoleList = document.getElementById("consoleList");
const canLogConsole = Boolean(consoleList);

// UI bandeau transcription
const transcriptEl = document.getElementById("transcript");
if (transcriptEl) {
  transcriptEl.dataset.text = transcriptEl.textContent || "";
}

function setControlsVisible(isVisible) {
  if (!controls) return;
  controls.classList.toggle("hidden", !isVisible);
}

setControlsVisible(showControls);

const hasControlUi = Boolean(
  btnStart || btnStop || btnClear || btnConsole || btnOverlay || micSelect
);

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
let typingMode = "typing";
let eraseCarry = 0;
let lastTargetText = "";
let pendingFinal = "";
let pendingBase = "";
let pendingSep = "";
let retypeStopLen = null;

const MAX_CHARS = 520;
let pauseMs = 2800;
let typingCps = 48;
let typingCarry = 0;
let lastTickAt = performance.now();
let blurPx = 12;
// Initialiser la variable CSS du floutage dès le début
document.documentElement.style.setProperty("--blur-top", `${blurPx}px`);
const ENABLE_LINE_BREAKS = true;
let lastActivityAt = Date.now();
let lastBreakAt = 0;

const LOG_LIMIT = 6;
const logBuffer = [];

const CONSOLE_LIMIT = 160;
const CONSOLE_STORAGE_KEY = "overlay:consoleLogs";
const consoleBuffer = [];
const consoleChannel = "BroadcastChannel" in window
  ? new BroadcastChannel("overlay-console")
  : null;
const SETTINGS_STORAGE_KEY = "overlay:settings";
const settingsChannel = "BroadcastChannel" in window
  ? new BroadcastChannel("overlay-settings")
  : null;
const transcriptChannel = "BroadcastChannel" in window
  ? new BroadcastChannel("overlay-transcript")
  : null;
const pageId = Math.random().toString(36).slice(2);

function loadConsoleBuffer() {
  try {
    const raw = localStorage.getItem(CONSOLE_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      consoleBuffer.splice(0, consoleBuffer.length, ...parsed.slice(0, CONSOLE_LIMIT));
    }
  } catch {
    // ignore storage issues
  }
}

function persistConsoleBuffer() {
  try {
    localStorage.setItem(CONSOLE_STORAGE_KEY, JSON.stringify(consoleBuffer));
  } catch {
    // ignore storage issues
  }
}

function renderConsoleList() {
  if (!consoleList) return;
  consoleList.innerHTML = "";
  for (const entry of consoleBuffer) {
    const row = document.createElement("div");
    row.className = `console-line ${entry.kind || "info"}`;
    const time = new Date(entry.ts || Date.now()).toLocaleTimeString("fr-FR", { hour12: false });
    const detail = entry.detail ? ` — ${entry.detail}` : "";
    row.textContent = `[${time}] ${entry.message}${detail}`;
    consoleList.appendChild(row);
  }
}

function clearConsoleBuffer() {
  consoleBuffer.length = 0;
  persistConsoleBuffer();
  renderConsoleList();
}

function pushConsoleEntry(kind, message, detail) {
  const entry = {
    ts: Date.now(),
    kind: kind || "info",
    message: message || "Info",
    detail: detail ? String(detail) : "",
    source: pageId
  };
  consoleBuffer.unshift(entry);
  if (consoleBuffer.length > CONSOLE_LIMIT) consoleBuffer.length = CONSOLE_LIMIT;
  persistConsoleBuffer();
  renderConsoleList();
  if (consoleChannel) {
    consoleChannel.postMessage(entry);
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

loadConsoleBuffer();
renderConsoleList();

if (consoleChannel) {
  consoleChannel.addEventListener("message", (ev) => {
    const entry = ev?.data;
    if (!entry || entry.source === pageId) return;
    consoleBuffer.unshift(entry);
    if (consoleBuffer.length > CONSOLE_LIMIT) consoleBuffer.length = CONSOLE_LIMIT;
    persistConsoleBuffer();
    renderConsoleList();
  });
}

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
  if (!ENABLE_LINE_BREAKS) return;
  if (!transcriptBase || transcriptBase === "En attente…") return;
  if (transcriptBase.endsWith("\n")) return;
  transcriptBase = `${transcriptBase}\n`;
  transcriptBase = trimTranscript(transcriptBase);
  lastBreakAt = Date.now();
  refreshTranscriptTarget();
}

function tickTyping(now) {
  if (!transcriptEl) return;
  const currentTime = typeof now === "number" ? now : performance.now();
  const delta = Math.max(0, (currentTime - lastTickAt) / 1000);
  lastTickAt = currentTime;
  const live = (frBuf || "").trim();
  const base = transcriptBase === "En attente…" ? "" : transcriptBase;
  const liveSep = base && live && !base.endsWith("\n") ? " " : "";
  let basePrefixLen = (base + liveSep).length;
  if (pendingFinal && Number.isFinite(retypeStopLen)) {
    basePrefixLen = retypeStopLen;
  }

  if (lastTargetText !== targetText) {
    if (displayText.length > basePrefixLen) {
      if (!targetText.startsWith(displayText) || displayText.length > targetText.length) {
        typingMode = "erasing";
      }
    } else if (displayText !== targetText && displayText.length === targetText.length) {
      displayText = targetText;
      typingCarry = 0;
      eraseCarry = 0;
    }
  }
  lastTargetText = targetText;

  if (typingMode === "erasing") {
    eraseCarry += typingCps * delta * 1.6;
    const step = Math.max(1, Math.floor(eraseCarry));
    if (step > 0) {
      const nextLen = Math.max(basePrefixLen, displayText.length - step);
      displayText = displayText.slice(0, nextLen);
      eraseCarry -= step;
    }
    if (displayText.length <= basePrefixLen) {
      eraseCarry = 0;
      if (pendingFinal) {
        transcriptBase = pendingBase
          ? `${pendingBase}${pendingSep}${pendingFinal}`
          : pendingFinal;
        pendingFinal = "";
        pendingBase = "";
        pendingSep = "";
        retypeStopLen = null;
        refreshTranscriptTarget();
      }
      typingMode = "typing";
      typingCarry = 0;
    }
  } else if (typingMode === "typing") {
    typingCarry += typingCps * delta;
    const step = Math.max(1, Math.floor(typingCarry));
    if (step > 0) {
      displayText += targetText.slice(displayText.length, displayText.length + step);
      typingCarry -= step;
    }
    if (displayText.length >= targetText.length) {
      typingMode = "typing";
    }
  } else if (displayText.length > targetText.length) {
    displayText = targetText;
    typingCarry = 0;
  }

  const isUpdating = displayText.length !== targetText.length;
  transcriptEl.classList.toggle("updating", isUpdating);

  if (transcriptEl.textContent !== displayText) {
    transcriptEl.textContent = displayText || " ";
    transcriptEl.dataset.text = displayText || " ";
  }

  requestAnimationFrame(tickTyping);
}

requestAnimationFrame(tickTyping);
refreshTranscriptTarget();
setInterval(() => {
  const now = Date.now();
  if (!ENABLE_LINE_BREAKS) return;
  if (frBuf.trim()) return;
  if (now - lastActivityAt < pauseMs) return;
  if (now - lastBreakAt < pauseMs) return;
  insertLineBreak();
}, 500);

function setConn(text) {
  if (connState) connState.textContent = text;
}

function setMicState(text) {
  if (micState) micState.textContent = text;
}

function updatePauseMs(value) {
  const next = Number(value);
  if (Number.isFinite(next)) {
    pauseMs = Math.min(10_000, Math.max(500, Math.round(next)));
  }
  if (pauseMsInput) {
    pauseMsInput.value = String(pauseMs);
  }
}

function updateTypingSpeed(value) {
  const next = Number(value);
  if (Number.isFinite(next)) {
    typingCps = Math.min(320, Math.max(5, Math.round(next)));
  }
  if (typingSpeedInput) {
    typingSpeedInput.value = String(typingCps);
  }
}

function updateBlurPx(value) {
  const next = Number(value);
  if (Number.isFinite(next)) {
    blurPx = Math.min(60, Math.max(0, Math.round(next)));
  }
  if (blurPxInput) {
    blurPxInput.value = String(blurPx);
  }
  document.documentElement.style.setProperty("--blur-top", `${blurPx}px`);
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
    // ignore
  }
  return {};
}

function persistSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore
  }
}

function applySettings(settings) {
  if (!settings || typeof settings !== "object") return;
  if (typeof settings.pauseMs === "number") updatePauseMs(settings.pauseMs);
  if (typeof settings.typingCps === "number") updateTypingSpeed(settings.typingCps);
  if (typeof settings.blurPx === "number") updateBlurPx(settings.blurPx);
}

function broadcastSettings(settings) {
  if (settingsChannel) settingsChannel.postMessage(settings);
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

function animatePushFinal(finalFr, liveBefore) {
  const text = (finalFr || "").trim();
  if (!text) return;

  // Si on est encore en "En attente…", on remplace complètement
  if (transcriptBase === "En attente…") {
    transcriptBase = text;
    transcriptBase = trimTranscript(transcriptBase);
    refreshTranscriptTarget();
    markActivity();
    return;
  }

  // Sinon, logique normale d'ajout
  const baseBefore = transcriptBase;
  const sep = baseBefore && !baseBefore.endsWith("\n") ? " " : "";

  if (liveBefore && !text.startsWith(liveBefore)) {
    pendingFinal = trimTranscript(text);
    pendingBase = baseBefore;
    pendingSep = sep;
    retypeStopLen = baseBefore.length + sep.length;
    typingMode = "erasing";
    return;
  }

  const sep2 = transcriptBase.endsWith("\n") ? "" : " ";
  transcriptBase = `${transcriptBase}${sep2}${text}`;
  transcriptBase = trimTranscript(transcriptBase);
  refreshTranscriptTarget();
  markActivity();
}

function handleRealtimeMessage(msg) {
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
        animatePushFinal(finalText, frBuf);
        if (canLogConsole) {
          pushConsoleEntry("phrase", "Phrase reçue", finalText);
        }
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
    if (canLogConsole) {
      pushConsoleEntry("error", "Erreur API", e?.message || e?.type || "");
    }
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
    if (transcriptEl) {
      transcriptEl.textContent = transcriptBase;
      transcriptEl.dataset.text = transcriptBase;
    }
    pendingFinal = "";
    pendingBase = "";
    pendingSep = "";
    retypeStopLen = null;
    typingMode = "typing";
    typingCarry = 0;
    lastActivityAt = Date.now();
    lastBreakAt = 0;
  }
}

function connectWS() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}`);

  ws.addEventListener("open", () => {
    setConn("WS: connecté ✅");
    if (statusBadge) statusBadge.textContent = "LIVE";
    pushLog("WS connecté");
    pushConsoleEntry("info", "WS connecté");
  });

  ws.addEventListener("close", () => {
    setConn("WS: fermé");
    if (statusBadge) statusBadge.textContent = "OFF";
    pushLog("WS fermé");
    pushConsoleEntry("info", "WS fermé");
  });

  ws.addEventListener("error", () => {
    setConn("WS: erreur");
    if (statusBadge) statusBadge.textContent = "ERR";
    pushLog("WS erreur");
    pushConsoleEntry("error", "WS erreur");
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
    handleRealtimeMessage(msg);
    if (transcriptChannel) {
      transcriptChannel.postMessage({ source: pageId, msg });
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
    pushConsoleEntry("error", "Erreur micro", err?.message || "");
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
      pushConsoleEntry("error", "WS send error", e?.message || "");
      console.error("WS send error", e);
    }
  };

  // On connecte au destination pour que le graphe reste “vivant”, mais le worklet ne sort pas de son.
  src.connect(workletNode);
  workletNode.connect(audioCtx.destination);
  setMicState("MIC: actif ✅");
  pushLog("Micro actif");
  pushConsoleEntry("info", "Micro actif");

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
  pushConsoleEntry("info", "Micro arrêté");
}

function clearAll() {
  frBuf = "";
  transcriptBase = "En attente…";
  displayText = transcriptBase;
  setTargetText(transcriptBase);
  if (transcriptEl) {
    transcriptEl.textContent = transcriptBase;
    transcriptEl.dataset.text = transcriptBase;
  }
  pendingFinal = "";
  pendingBase = "";
  pendingSep = "";
  retypeStopLen = null;
  typingMode = "typing";
  typingCarry = 0;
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
      pushConsoleEntry("error", "startAudio failed", err?.message || "");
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
    if (consoleList) {
      clearConsoleBuffer();
    }
    clearAll();
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: "clear" }));
      } catch {
        // ignore
      }
    }
    pushConsoleEntry("info", "Banderole effacée");
  });
}

if (btnConsole) {
  btnConsole.addEventListener("click", () => {
    window.open("/console.html", "_blank", "noopener");
  });
}

if (btnOverlay) {
  btnOverlay.addEventListener("click", () => {
    window.open("/", "_blank", "noopener");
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

if (pauseMsInput) {
  pauseMsInput.addEventListener("input", (ev) => {
    const next = Number(ev.target?.value);
    updatePauseMs(next);
    const settings = {
      pauseMs,
      typingCps,
      blurPx
    };
    persistSettings(settings);
    broadcastSettings(settings);
  });
  updatePauseMs(pauseMsInput.value);
}

if (typingSpeedInput) {
  typingSpeedInput.addEventListener("input", (ev) => {
    const next = Number(ev.target?.value);
    updateTypingSpeed(next);
    const settings = {
      pauseMs,
      typingCps,
      blurPx
    };
    persistSettings(settings);
    broadcastSettings(settings);
  });
  updateTypingSpeed(typingSpeedInput.value);
}

if (blurPxInput) {
  blurPxInput.addEventListener("input", (ev) => {
    const next = Number(ev.target?.value);
    updateBlurPx(next);
    const settings = {
      pauseMs,
      typingCps,
      blurPx
    };
    persistSettings(settings);
    broadcastSettings(settings);
  });
  updateBlurPx(blurPxInput.value);
}

if (settingsChannel) {
  settingsChannel.addEventListener("message", (ev) => {
    const settings = ev?.data;
    applySettings(settings);
  });
}

window.addEventListener("storage", (ev) => {
  if (ev.key !== SETTINGS_STORAGE_KEY) return;
  if (!ev.newValue) return;
  try {
    const settings = JSON.parse(ev.newValue);
    applySettings(settings);
  } catch {
    // ignore
  }
});

if (transcriptChannel) {
  transcriptChannel.addEventListener("message", (ev) => {
    const payload = ev?.data;
    if (!payload || payload.source === pageId) return;
    handleRealtimeMessage(payload.msg);
  });
}

// Prépare le menu (labels micro visibles après permission)
setMicState("MIC: stop");
setSampleInfoText();
pushLog("Interface prête");
pushConsoleEntry("info", "Interface prête");
applySettings(loadSettings());
// Toujours initialiser la variable CSS du floutage, même sans input de contrôle
updateBlurPx(blurPx);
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
  pushConsoleEntry("error", "Erreur JS", message);
  // eslint-disable-next-line no-console
  console.error("JS error", ev?.error || message);
});

window.addEventListener("unhandledrejection", (ev) => {
  const reason = ev?.reason?.message || ev?.reason || "Promise rejetee";
  pushConsoleEntry("error", "Promise rejetee", reason);
  // eslint-disable-next-line no-console
  console.error("Unhandled rejection", ev?.reason || reason);
});

// Pour le mode "kiosque" / incrustation: on connecte le WS seulement si on a l'UI de controle
if (hasControlUi) {
  connectWS();
}



