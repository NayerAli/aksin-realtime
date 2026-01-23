// public/errors.js

const list = document.getElementById("errorList");
const emptyState = document.getElementById("emptyState");
const btnClear = document.getElementById("btnClearErrors");

const STORAGE_KEY = "overlay:errorLogs";
const LIMIT = 120;

let entries = [];

function loadEntries() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    entries = Array.isArray(parsed) ? parsed.slice(0, LIMIT) : [];
  } catch {
    entries = [];
  }
}

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString("fr-FR", { hour12: false });
}

function render() {
  if (!list || !emptyState) return;
  list.innerHTML = "";

  if (!entries.length) {
    emptyState.classList.remove("hidden");
    return;
  }

  emptyState.classList.add("hidden");
  for (const entry of entries) {
    const card = document.createElement("div");
    card.className = "rounded-xl border border-black/10 bg-white px-4 py-3 shadow-sm";

    const header = document.createElement("div");
    header.className = "flex items-center justify-between text-xs text-slate-500";

    const time = document.createElement("div");
    time.textContent = formatTime(entry.ts || Date.now());

    const title = document.createElement("div");
    title.textContent = entry.message || "Erreur";

    header.appendChild(time);
    header.appendChild(title);

    const detail = document.createElement("div");
    detail.className = "mt-1 text-sm text-slate-700 break-words";
    detail.textContent = entry.detail || "";
    if (!entry.detail) {
      detail.classList.add("hidden");
    }

    card.appendChild(header);
    card.appendChild(detail);
    list.appendChild(card);
  }
}

function addEntry(entry) {
  if (!entry) return;
  entries.unshift(entry);
  if (entries.length > LIMIT) entries.length = LIMIT;
  render();
}

loadEntries();
render();

const channel = "BroadcastChannel" in window
  ? new BroadcastChannel("overlay-errors")
  : null;

if (channel) {
  channel.addEventListener("message", (ev) => {
    addEntry(ev.data);
  });
}

window.addEventListener("storage", (ev) => {
  if (ev.key !== STORAGE_KEY) return;
  loadEntries();
  render();
});

if (btnClear) {
  btnClear.addEventListener("click", () => {
    entries = [];
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    render();
  });
}
