import "dotenv/config";
import express from "express";
import http from "http";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import WebSocket, { WebSocketServer } from "ws";

const PORT = Number(process.env.PORT || 3000);
const MODEL = process.env.MODEL || "gpt-realtime";
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;

if (!OPENAI_API_KEY) throw new Error("OPENAI_API_KEY manquant dans .env");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ✅ Chemin absolu vers /public (évite le “Cannot GET /” si tu lances depuis ailleurs)
const PUBLIC_DIR = path.join(__dirname, "public");

const app = express();
app.use(express.static(PUBLIC_DIR)); // sert index.html, styles.css, app.js, audio-worklet.js :contentReference[oaicite:1]{index=1}

// ✅ Fallback explicite sur / (encore plus sûr)
app.get("/", (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

function sendJSON(ws, obj) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

function makeSessionUpdate() {
  const instructions =
    "Tu es un interprète en temps réel.\n" +
    "Le imam parle en Urdu/Gujrati et de temps en temps en Arabe .\n" +
    "Tâche: traduire aussi fidèlement que possible la langue parlée en français.\n" +
    "Attention : Si l'utilisateur parle en arabe, laisse en arabe et ne traduis pas en français, fais en une translittération.\n" +
    "- Traduis UNIQUEMENT en français.\n" +
    "- Ne répète jamais la phrase en ourdou.\n" +
    "- Pas d'explications, pas de commentaires ou tout autre réponse, UNIQUEMENT la traduction.\n";

  return {
    type: "session.update",
    session: {
      type: "realtime",
      instructions,
      output_modalities: ["text"],
      audio: {
        input: {
          format: { type: "audio/pcm", rate: 24000 },
          noise_reduction: { type: "near_field" },
          transcription: { model: "whisper-1", language: "ur" },
          turn_detection: {
            type: "server_vad",
            threshold: 0.2,
            prefix_padding_ms: 300,
            silence_duration_ms: 200,
            create_response: true,
            interrupt_response: false
          }
        }
      }
    }
  };
}

wss.on("connection", (clientWs) => {
  const url = `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(MODEL)}`;
  const openaiWs = new WebSocket(url, {
    headers: { Authorization: `Bearer ${OPENAI_API_KEY}` }
  });

  const audioQueue = [];
  let openaiReady = false;

  sendJSON(clientWs, {
    type: "meta",
    hostname: os.hostname(),
    model: MODEL,
    transport: "WebSocket",
    audio: "PCM16 24kHz mono + server_vad"
  });

  openaiWs.on("open", () => {
    openaiReady = true;
    sendJSON(openaiWs, makeSessionUpdate());

    while (audioQueue.length) {
      const b64 = audioQueue.shift();
      sendJSON(openaiWs, { type: "input_audio_buffer.append", audio: b64 });
    }
  });

  openaiWs.on("message", (raw) => {
    let evt;
    try { evt = JSON.parse(raw.toString()); } catch { return; }

    const t = evt?.type;
    if (
      t === "conversation.item.input_audio_transcription.delta" ||
      t === "conversation.item.input_audio_transcription.completed" ||
      t === "response.output_text.delta" ||
      t === "response.output_text.done" ||
      t === "error"
    ) {
      sendJSON(clientWs, evt);
    }
  });

  clientWs.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg?.type === "audio" && typeof msg.audio === "string") {
      if (!openaiReady) {
        if (audioQueue.length < 50) audioQueue.push(msg.audio);
        return;
      }
      sendJSON(openaiWs, { type: "input_audio_buffer.append", audio: msg.audio });
      return;
    }

    if (msg?.type === "clear") {
      sendJSON(openaiWs, { type: "input_audio_buffer.clear" });
      sendJSON(clientWs, { type: "cleared" });
    }
  });

  clientWs.on("close", () => {
    try { openaiWs.close(); } catch {}
  });
});

server.listen(PORT, () => {
  console.log(`✅ Kiosk prêt: http://localhost:${PORT}`);
  console.log(`📁 Static: ${PUBLIC_DIR}`);
});

