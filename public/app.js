// public/app.js – overlay “bandeau” de traduction temps réel

const qs = new URLSearchParams(location.search);
const showControls = qs.get("controls") === "1";

const controls = document.getElementById("controls");
const btnStart = document.getElementById("btnStart");
const btnStop = document.getElementById("btnStop");
const btnClear = document.getElementById("btnClear");
const connState = document.getElementById("connState");
const micState = document.getElementById("micState");
const metaLine = document.getElementById("metaLine");
const statusBadge = document.getElementById("statusBadge");
const micSelect = document.getElementById("micSelect");
const sampleInfo = document.getElementById("sampleInfo");

// UI bandeau vertical (3 lignes)
const vstack = document.getElementById("vstack");
const linePrev2 = document.getElementById("linePrev2");
const linePrev1 = document.getElementById("linePrev1");
const lineCurrent = document.getElementById("lineCurrent");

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

let frFinal = "";
let holdUntil = 0;

const history = ["En attente…", "", ""]; // [prev2, prev1, current]
let lastFinalText = "";

// Render doux (évite de “secouer” l’UI à chaque delta)
const RENDER_MS = 60;
setInterval(() => {
  if (!linePrev2 || !linePrev1 || !lineCurrent) return;

  const now = Date.now();

  const frLive = frBuf.trim();

  // Live: on met à jour uniquement la ligne “current”, sans écraser le contexte
  const liveToShow = frLive || (now < holdUntil ? frFinal : "");

  linePrev2.textContent = history[0] || "";
  linePrev1.textContent = history[1] || "";
  lineCurrent.textContent = liveToShow || history[2] || "";
}, RENDER_MS);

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
  if (text === lastFinalText) return;
  lastFinalText = text;

  // Si on était en “live”, la phrase finale prend la place du current, puis on pousse l'historique.
  history[0] = history[1] || history[0] || "";
  history[1] = history[2] || history[1] || "";
  history[2] = text;

  if (!vstack || !linePrev2 || !linePrev1 || !lineCurrent) {
    frFinal = text;
    holdUntil = Date.now() + 10_000;
    return;
  }

  // Snapshot “avant”
  linePrev2.textContent = history[0] || "";
  linePrev1.textContent = history[1] || "";
  lineCurrent.textContent = history[2] || "";

  // Animation: petit shift vers le haut, puis reset
  requestAnimationFrame(() => {
    const currentHeight = lineCurrent.offsetHeight || 32;
    vstack.style.setProperty("--vshift", `-${Math.min(56, currentHeight + 6)}px`);
    vstack.classList.remove("vshift");
    // force reflow
    // eslint-disable-next-line no-unused-expressions
    vstack.offsetWidth;
    vstack.classList.add("vshift");

    window.setTimeout(() => {
      vstack.classList.remove("vshift");
      vstack.style.setProperty("--vshift", `0px`);
    }, 460);
  });

  frFinal = text;
  holdUntil = Date.now() + 10_000;
}

function connectWS() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}`);

  ws.addEventListener("open", () => {
    setConn("WS: connecté ✅");
    if (statusBadge) statusBadge.textContent = "LIVE";
  });

  ws.addEventListener("close", () => {
    setConn("WS: fermé");
    if (statusBadge) statusBadge.textContent = "OFF";
  });

  ws.addEventListener("error", () => {
    setConn("WS: erreur");
    if (statusBadge) statusBadge.textContent = "ERR";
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
      return;
    }
    if (t === "response.output_text.done") {
      const finalText = (msg.text || frBuf).trim();
      if (finalText) {
        animatePushFinal(finalText);
      }
      frBuf = "";
      return;
    }

    if (t === "error") {
      const e = msg.error || {};
      if (statusBadge) statusBadge.textContent = "ERR";
      // On journalise l'erreur en console, mais on évite les messages techniques dans la banderole.
      // eslint-disable-next-line no-console
      console.error("OpenAI error event", e);
      return;
    }

    if (t === "cleared") {
      frBuf = "";
      frFinal = "";
      holdUntil = 0;
      history[0] = "En attente…";
      history[1] = "";
      history[2] = "";
      lastFinalText = "";
      if (linePrev2) linePrev2.textContent = history[0];
      if (linePrev1) linePrev1.textContent = history[1];
      if (lineCurrent) lineCurrent.textContent = history[2];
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
      console.error("WS send error", e);
    }
  };

  // On connecte au destination pour que le graphe reste “vivant”, mais le worklet ne sort pas de son.
  src.connect(workletNode);
  workletNode.connect(audioCtx.destination);
  setMicState("MIC: actif ✅");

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
}

function clearAll() {
  frBuf = "";
  frFinal = "";
  holdUntil = 0;
  history[0] = "En attente…";
  history[1] = "";
  history[2] = "";
  lastFinalText = "";
  if (linePrev2) linePrev2.textContent = history[0];
  if (linePrev1) linePrev1.textContent = history[1];
  if (lineCurrent) lineCurrent.textContent = history[2];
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

// Pour le mode “kiosque” / incrustation: on connecte le WS tout de suite
connectWS();

