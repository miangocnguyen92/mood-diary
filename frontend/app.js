/* Mood Diary – frontend logic */
const $ = (id) => document.getElementById(id);
// display order: validated so neighbouring colours stay distinct for colour-blind readers, in light and dark
const EMOTIONS = ["happy", "surprised", "sad", "angry", "fearful", "disgusted", "neutral"];
const NEGATIVE = ["sad", "angry", "fearful", "disgusted"];
const LIGHT = { happy: "#f2a600", surprised: "#ee7fac", sad: "#257de0", angry: "#ec4647",
                fearful: "#6a4ce2", disgusted: "#008a17", neutral: "#8a919c" };
const DARK = { happy: "#d28e05", surprised: "#e24d8b", sad: "#338ced", angry: "#eb6263",
               fearful: "#9887ef", disgusted: "#0aac23", neutral: "#7d8590" };
// COLORS[e] always gives the colour for the current theme
const COLORS = new Proxy({}, { get: (_, e) => (document.documentElement.dataset.theme === "dark" ? DARK : LIGHT)[e] });
const PERSONALITY_HINT = { warm: "Gentle, asks how you feel", cheerful: "Upbeat, helps you see the bright side",
                           calm: "Steady, offers perspective and small next steps", direct: "Honest and clear, kind but to the point" };
const PERSONALITY_NAME = { warm: "Warm listener", cheerful: "Cheerful", calm: "Calm & wise", direct: "Straight talker" };
const VOICE_WEIGHT = 0.6;     // voice mode: 60% tone of voice, 40% words
const VOICE_WAIT_MS = 2500;   // the reply never waits longer than this for the tone-of-voice model
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const isDark = () => document.documentElement.dataset.theme === "dark";
const emoText = () => "var(--ink)";     // text always wears ink; colour lives on dots, bars and the aura

const S = {
  chats: [], chat: null, msgEmotions: [], mode: "speaking", muted: false, busy: false, view: "chat",
  setup: { gender: "female", personality: "warm", start: "speaking" }, dashDays: 7, charts: {},
};

/* ======================= helpers ======================= */
async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: opts.body ? { "Content-Type": "application/json" } : {},
    ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Server error " + res.status);
  return res.json();
}
let toastTimer = null;
function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 3500);
}
function confirmDialog(text) {
  return new Promise((resolve) => {
    const dlg = $("confirmDlg");
    $("dlgText").textContent = text;
    const done = (ok) => { dlg.close(); resolve(ok); };
    $("dlgOk").onclick = () => done(true);
    $("dlgCancel").onclick = () => done(false);
    dlg.oncancel = (e) => { e.preventDefault(); done(false); };
    dlg.showModal(); $("dlgCancel").focus();
  });
}
function esc(s) { const d = document.createElement("div"); d.textContent = s; return d.innerHTML; }
function topEmotion(p) { return EMOTIONS.reduce((a, b) => ((p[b] || 0) > (p[a] || 0) ? b : a)); }
function mmss(sec) { sec = Math.round(sec || 0); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`; }
function dayDiff(iso) {
  const d = new Date(iso), today = new Date();
  return Math.floor((new Date(today.toDateString()) - new Date(d.toDateString())) / 864e5);
}
function fmtTime(iso) { return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); }
function fmtWhen(iso) {
  const days = dayDiff(iso), d = new Date(iso);
  if (days === 0) return fmtTime(iso);
  if (days === 1) return "Yesterday";
  if (days < 7) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}
function groupOf(iso) {
  const days = dayDiff(iso);
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : days < 7 ? "This week" : "Earlier";
}
const initialOf = (name) => (name || "?").trim().charAt(0).toUpperCase();

function avatarSVG(gender) {
  // simple faceless figure: hair, face shape and shoulders, no eyes or mouth
  if (gender === "male") return `
  <svg viewBox="0 0 200 200" width="100%" height="100%" role="img" aria-label="Male companion">
    <circle cx="100" cy="100" r="100" fill="#E0E7FF"/>
    <path d="M40 212 Q46 158 100 154 Q154 158 160 212 Z" fill="#6D8EDB"/>
    <rect x="88" y="134" width="24" height="26" rx="6" fill="#E9B997"/>
    <ellipse cx="100" cy="102" rx="38" ry="43" fill="#F3C9A8"/>
    <path d="M60 100 Q56 50 100 48 Q144 50 140 100 Q136 72 112 68 Q98 74 84 68 Q64 72 60 100 Z" fill="#2B211B"/>
  </svg>`;
  return `
  <svg viewBox="0 0 200 200" width="100%" height="100%" role="img" aria-label="Female companion">
    <circle cx="100" cy="100" r="100" fill="#FCE7F3"/>
    <path d="M52 118 Q46 40 100 38 Q154 40 148 118 L154 172 Q100 184 46 172 Z" fill="#4A2C2A"/>
    <path d="M42 212 Q48 160 100 156 Q152 160 158 212 Z" fill="#6CC9B5"/>
    <rect x="89" y="136" width="22" height="24" rx="6" fill="#E9B997"/>
    <ellipse cx="100" cy="104" rx="37" ry="42" fill="#F3C9A8"/>
    <path d="M62 104 Q60 54 100 52 Q140 54 138 104 Q132 72 100 68 Q68 72 62 104 Z" fill="#4A2C2A"/>
  </svg>`;
}

/* ======================= theme ======================= */
function renderThemeButtons() {
  const dark = isDark();
  document.querySelectorAll(".theme-btn").forEach((b) => {
    b.innerHTML = dark
      ? `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg><span class="lbl">Light mode</span>`
      : `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg><span class="lbl">Dark mode</span>`;
    b.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
  });
}
document.querySelectorAll(".theme-btn").forEach((b) => b.onclick = () => {
  document.documentElement.dataset.theme = isDark() ? "light" : "dark";
  try { localStorage.setItem("mood-theme", document.documentElement.dataset.theme); } catch (e) {}
  renderThemeButtons(); closeMenu(); renderHistory();
  if (S.chat) { refreshEmotionCards(); }
  if (S.view === "dashboard") loadDashboard();
});

/* ======================= views ======================= */
function show(view) {
  S.view = view;
  ["chat", "setup", "dashboard"].forEach((v) => $("view-" + v).hidden = v !== view);
  document.querySelectorAll(".nav button").forEach((b) =>
    b.classList.toggle("active", b.dataset.view === view || (view === "setup" && b.dataset.view === "chat")));
  if (view === "dashboard") loadDashboard();
  if (view === "setup") renderPreview();
}
document.querySelectorAll("[data-view]").forEach((b) => b.onclick = () => {
  if (b.dataset.view === "chat" && !S.chat) return show("setup");
  show(b.dataset.view);
});

/* ======================= sidebar: new chat + search + history ======================= */
async function loadChats() {
  S.chats = await api("/api/chats");
  renderHistory();
}
function renderHistory() {
  const q = $("search").value.trim().toLowerCase();
  const list = S.chats.filter((c) => !q || c.title.toLowerCase().includes(q) || c.agent_name.toLowerCase().includes(q));
  const box = $("history");
  box.innerHTML = "";
  if (!list.length) { box.innerHTML = `<div class="empty">${q ? `No chats match “${esc(q)}”.` : "Your chats will be listed here. Start one with New chat."}</div>`; return; }
  let group = "";
  for (const c of list) {
    const g = groupOf(c.updated_at);
    if (g !== group) { group = g; box.insertAdjacentHTML("beforeend", `<div class="group">${g}</div>`); }
    const btn = document.createElement("button");
    btn.className = S.chat && S.chat.id === c.id && S.view === "chat" ? "active" : "";
    btn.innerHTML = `<span class="dot" style="background:${COLORS[c.top_emotion] || "var(--line-strong)"}"></span>
      <span class="t"></span><span class="w"></span><span class="s"></span>`;
    btn.querySelector(".t").textContent = c.title;
    btn.querySelector(".w").textContent = fmtWhen(c.updated_at);
    btn.querySelector(".s").textContent = `with ${c.agent_name}`;
    btn.onclick = () => !S.busy && openChat(c.id);
    box.appendChild(btn);
  }
}
$("search").oninput = renderHistory;
$("newChatBtn").onclick = () => { if (!S.busy) { show("setup"); renderHistory(); } };
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
$("searchKbd").textContent = isMac ? "⌘K" : "Ctrl K";
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("search").focus(); }
});

/* ======================= open a chat ======================= */
async function openChat(id) {
  const { chat, messages } = await api(`/api/chats/${id}`);
  S.chat = chat;
  speechSynthesis.cancel();
  $("chatTitle").textContent = chat.title;
  $("agentName").textContent = chat.agent_name;
  $("avatar").innerHTML = avatarSVG(chat.gender);
  setStatus(false);
  $("messages").innerHTML = "";
  $("messages").insertAdjacentHTML("beforeend",
    `<div class="day-pill">${new Date(chat.created_at).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}, ${fmtTime(chat.created_at)}</div>`);
  S.msgEmotions = []; S.lastParts = null;
  for (const m of messages) {
    if (m.role === "assistant") addBot(m.content);
    else { addUser(m.content, m.source, m.emotions, m.duration); if (m.emotions) S.msgEmotions.push(m.emotions); }
  }
  S.userCount = messages.filter((m) => m.role === "user").length;
  updateSub();
  S.lastSpoken = messages.some((m) => m.source === "spoken");
  refreshEmotionCards();
  show("chat");
  renderHistory();
}
function updateSub() {
  const c = S.chat;
  const date = new Date(c.created_at).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  $("chatSub").textContent = `${S.userCount} message${S.userCount === 1 ? "" : "s"} with ${c.agent_name}, started ${date}`;
  $("micHint").textContent = S.recording ? "Listening… tap to stop" : `Tap the mic and talk to ${c.agent_name}`;
}

/* ======================= chat messages ======================= */
function scrollDown() { $("messages").scrollTop = $("messages").scrollHeight; }
function addBot(text, typing = false) {
  const el = document.createElement("div");
  el.className = "msg-bot" + (typing ? " typing" : "");
  el.innerHTML = `<span class="mini-av" aria-hidden="true">${avatarSVG(S.chat.gender)}</span><span class="text"></span>`;
  if (typing) el.querySelector(".text").innerHTML = `<i></i><i></i><i></i><span class="sr-only">${esc(text)}</span>`;
  else el.querySelector(".text").textContent = text;
  $("messages").appendChild(el); scrollDown();
  return { el, text: el.querySelector(".text") };
}
function pillHTML(emo) {
  const t = topEmotion(emo);
  return `<span class="pill"><span class="dot" style="background:${COLORS[t]}"></span>${cap(t)} ${Math.round(emo[t] * 100)}%</span>`;
}
function addUser(text, source, emotions, duration) {
  const wrap = document.createElement("div");
  wrap.className = "msg-user";
  wrap.innerHTML = `<div class="bubble"></div><div class="meta"></div>`;
  const bubble = wrap.querySelector(".bubble"), meta = wrap.querySelector(".meta");
  bubble.textContent = text;
  const setMeta = (emo) => {
    const mic = source === "spoken"
      ? `<span class="spoken"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/></svg>${duration ? mmss(duration) : "spoken"}</span>`
      : "";
    meta.innerHTML = mic + (emo ? pillHTML(emo) : emo === undefined ? `<span class="pill analysing"><span class="spin"></span>Reading your mood…</span>` : "");
  };
  setMeta(emotions);
  wrap.dataset.emotions = emotions ? JSON.stringify(emotions) : "";
  $("messages").appendChild(wrap); scrollDown();
  return { wrap, bubble, setMeta: (emo) => { wrap.dataset.emotions = emo ? JSON.stringify(emo) : ""; setMeta(emo); } };
}

/* ======================= right panel: emotion now + this chat so far ======================= */
function refreshEmotionCards() {
  setEmotionPanel(S.msgEmotions[S.msgEmotions.length - 1] || null, S.lastSpoken, S.lastParts);
  renderSoFar();
  // re-colour pills for the current theme
  document.querySelectorAll(".msg-user").forEach((w) => {
    if (!w.dataset.emotions) return;
    const pill = w.querySelector(".pill");
    if (pill) pill.outerHTML = pillHTML(JSON.parse(w.dataset.emotions));
  });
}
function partRow(label, icon, p) {
  if (!p) return "";
  const t = topEmotion(p);
  return `<div class="part"><span class="part-label">${icon}${label}</span>
    <span class="part-val"><span class="dot" style="background:${COLORS[t]}"></span><b style="color:${emoText(t)}">${cap(t)}</b> ${Math.round(p[t] * 100)}%</span></div>`;
}
function setEmotionPanel(p, spoken, parts) {
  $("emoEmpty").hidden = !!p; $("emoBody").hidden = !p;
  const micI = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>`;
  const txtI = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10"/></svg>`;
  $("emoParts").innerHTML = parts && (parts.voice || parts.text)
    ? `<span class="parts-head">What each model heard</span>` + partRow("Tone of voice", micI, parts.voice) + partRow("Your words", txtI, parts.text)
    : "";
  $("emoParts").hidden = !$("emoParts").innerHTML;
  $("aura").style.setProperty("--aura", p ? COLORS[topEmotion(p)] : "");
  if (!p) return;
  const t = topEmotion(p);
  $("emoTop").textContent = cap(t);
  $("emoMeta").textContent = `${Math.round(p[t] * 100)}%, ${spoken ? "from voice and words" : "from your words"}`;
  const sorted = [...EMOTIONS].sort((a, b) => (p[b] || 0) - (p[a] || 0));
  $("emoStack").innerHTML = sorted.filter((e) => p[e] >= 0.01)
    .map((e) => `<span style="width:${p[e] * 100}%;background:${COLORS[e]}" title="${cap(e)} ${Math.round(p[e] * 100)}%"></span>`).join("");
  const top3 = sorted.slice(0, 3), others = sorted.slice(3).reduce((s, e) => s + (p[e] || 0), 0);
  $("emoLegend").innerHTML = top3.map((e) =>
    `<span class="item"><span class="sw" style="background:${COLORS[e]}"></span>${cap(e)}<b>${Math.round(p[e] * 100)}%</b></span>`).join("")
    + `<span class="item"><span class="sw" style="background:var(--line-strong)"></span>Others<b>${Math.round(others * 100)}%</b></span>`;
}
function renderSoFar() {
  const list = S.msgEmotions;
  // one dot per message (last 10): colour = main feeling, size = how strong it was
  $("miniBars").innerHTML = list.slice(-10).map((p, i, arr) => {
    const t = topEmotion(p), n = list.length - arr.length + i + 1;
    return `<span class="mdot" style="--c:${COLORS[t]};--s:${Math.round(10 + p[t] * 14)}" title="Message ${n}: ${cap(t)} ${Math.round(p[t] * 100)}%" role="img" aria-label="Message ${n}: ${cap(t)}"></span>`;
  }).join("");
  $("soFarSummary").innerHTML = soFarSummary(list);
}
function soFarSummary(list) {
  if (!list.length) return "Your feelings will appear here as you talk.";
  const tops = list.map(topEmotion);
  const b = (e, end) => `<b style="color:${emoText(e)}">${end && e === "neutral" ? "calm" : e}</b>`;
  if (list.length === 1) return `So far you sound ${b(tops[0])}.`;
  const parts = [`Started ${b(tops[0])}`];
  const mid = tops.slice(1, -1);
  const up = mid.find((e) => e === "happy" || e === "surprised");
  const down = mid.find((e) => NEGATIVE.includes(e));
  if (up) parts.push(`peaked ${b(up)}`);
  if (down) parts.push(`dipped ${b(down)}`);
  parts.push(`ended ${b(tops[tops.length - 1], true)}`);
  return parts.join(", ") + ".";
}

/* ======================= emotion models ======================= */
async function textEmotion(text) {
  try { return (await api("/api/emotion", { method: "POST", body: { text } })).emotions; }
  catch (e) { console.warn("text emotion:", e); return null; }
}
async function voiceEmotion(blob) {
  try {
    const form = new FormData(); form.append("audio", blob, "speech.webm");
    return (await (await fetch("/api/voice-emotion", { method: "POST", body: form })).json()).emotions;
  } catch (e) { console.warn("voice emotion:", e); return null; }
}
/* runs both emotion models at the same time; returns the combined result plus each model's own */
async function analyse(text, voicePromise) {
  const LATE = Symbol("late");
  const timer = new Promise((r) => setTimeout(() => r(LATE), VOICE_WAIT_MS));
  const [voice, words] = await Promise.all([
    voicePromise ? Promise.race([voicePromise, timer]) : null, textEmotion(text)]);
  if (voice === LATE)   // tone of voice still running: show the words now, add the voice when it's done
    return { p: words, voice: null, text: words, late: voicePromise };
  return { p: fuse(voice, words), voice, text: words };
}
function fuse(voice, text) {
  if (voice && text) {
    const out = {};
    EMOTIONS.forEach((e) => out[e] = VOICE_WEIGHT * (voice[e] || 0) + (1 - VOICE_WEIGHT) * (text[e] || 0));
    return out;
  }
  return voice || text;
}
async function checkModels() {
  let st;
  try { st = await api("/api/status"); } catch { return; }
  const name = { text_emotion: "Emotion from words", voice_emotion: "Emotion from voice", whisper: "Speech-to-text", llm: "Companion (AI)" };
  const problems = [];
  for (const [k, v] of Object.entries(st)) {
    if (v.startsWith("error")) problems.push(`<b>${name[k]}</b> failed: <code>${esc(v.slice(7))}</code>`);
    else if (v !== "ready") problems.push(`<b>${name[k]}</b> is still loading…`);
  }
  $("modelWarn").hidden = !problems.length;
  $("modelWarn").innerHTML = problems.join("<br>") + (problems.some((p) => p.includes("failed")) ? "<br>Full error in the terminal." : "");
  if (Object.values(st).some((v) => v === "loading" || v === "waiting")) setTimeout(checkModels, 4000);
}

/* ======================= companion voice (browser speech) ======================= */
/* phones only allow speech that starts from a tap, so "unlock" it on the first touch */
let speechUnlocked = false;
function unlockSpeech() {
  if (speechUnlocked || !("speechSynthesis" in window)) return;
  speechUnlocked = true;
  const u = new SpeechSynthesisUtterance(" ");
  u.volume = 0;
  speechSynthesis.speak(u);
  speechSynthesis.resume();
}
["pointerdown", "touchend", "keydown"].forEach((ev) => document.addEventListener(ev, unlockSpeech, { capture: true }));
let VOICES = [];
const loadVoices = () => { VOICES = speechSynthesis.getVoices(); };
if ("speechSynthesis" in window) { loadVoices(); speechSynthesis.addEventListener?.("voiceschanged", loadVoices); }

function pickVoice(gender) {
  if (!VOICES.length) loadVoices();
  const voices = VOICES.filter((v) => /^en[-_]/i.test(v.lang) || v.lang === "en");
  const hint = gender === "male" ? /david|guy|mark|daniel|male|ryan|christopher|eric/i : /zira|aria|jenny|samantha|female|ava|emma|michelle/i;
  return voices.find((v) => hint.test(v.name)) || voices[0];
}
function setStatus(speaking, label) {
  $("avatar").classList.toggle("talking", speaking);
  $("agentStatus").classList.toggle("speaking", speaking);
  $("agentStatus").lastChild.textContent = label || (speaking ? "Speaking" : "Listening");
}
/* speak one sentence; onProgress(n) = the first n characters have been said */
function speakSentence(text, gender, onProgress) {
  return new Promise((resolve) => {
    if (S.muted || !text.trim()) { onProgress(text.length); return resolve(); }
    if (!("speechSynthesis" in window)) { onProgress(text.length); return resolve(); }
    const u = new SpeechSynthesisUtterance(text);
    const v = pickVoice(gender);
    if (v) u.voice = v;
    u.lang = v ? v.lang : "en-US";
    let pos = 0, timer = null;
    const reveal = (n) => { pos = Math.max(pos, Math.min(n, text.length)); onProgress(pos); };
    u.onstart = () => { timer = setInterval(() => reveal(pos + 1), 70); };
    u.onboundary = (e) => {
      clearInterval(timer);
      const end = text.slice(e.charIndex).search(/\s|$/);
      reveal(e.charIndex + (e.charLength || end));
    };
    let finished = false;
    const done = () => { if (finished) return; finished = true; clearInterval(timer); clearTimeout(guard); reveal(text.length); resolve(); };
    u.onend = u.onerror = done;
    // some phones never fire "end": don't let the chat wait forever
    const guard = setTimeout(done, 4000 + text.length * 120);
    speechSynthesis.resume();
    speechSynthesis.speak(u);
  });
}
$("muteBtn").onclick = () => { S.muted = !S.muted; if (S.muted) speechSynthesis.cancel(); renderMute(); };
function renderMute() {
  $("muteBtn").setAttribute("aria-label", S.muted ? "Unmute voice" : "Mute voice");
  $("muteBtn").classList.toggle("on", S.muted); $("muteBtn").title = S.muted ? "Voice is muted" : "Mute voice";
  $("muteBtn").innerHTML = S.muted
    ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5z"/><path d="m17 9 5 5M22 9l-5 5"/></svg>`
    : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5z"/><path d="M16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12"/></svg>`;
}

/* ======================= menu: rename / delete ======================= */
function closeMenu() { $("moreMenu").hidden = true; $("moreBtn").setAttribute("aria-expanded", "false"); }
$("moreBtn").onclick = (e) => {
  e.stopPropagation();
  const open = $("moreMenu").hidden;
  $("moreMenu").hidden = !open; $("moreBtn").setAttribute("aria-expanded", String(open));
};
document.addEventListener("click", (e) => { if (!e.target.closest(".menu-wrap")) closeMenu(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });

function startRename() {
  closeMenu();
  if (!S.chat || S.busy) return;
  $("titleInput").value = $("chatTitle").textContent;
  $("chatTitle").hidden = true; $("titleInput").hidden = false;
  $("titleInput").focus(); $("titleInput").select();
}
async function finishRename(save) {
  if ($("titleInput").hidden) return;
  const title = $("titleInput").value.trim();
  $("titleInput").hidden = true; $("chatTitle").hidden = false;
  if (!save || !title || title === $("chatTitle").textContent) return;
  $("chatTitle").textContent = title;
  try {
    await api(`/api/chats/${S.chat.id}`, { method: "PATCH", body: { title } });
    S.chat.title = title;
    await loadChats();
  } catch (err) { toast("Could not rename: " + err.message); }
}
$("renameBtn").onclick = startRename;
$("chatTitle").ondblclick = startRename;
$("titleInput").onkeydown = (e) => { if (e.key === "Enter") finishRename(true); if (e.key === "Escape") finishRename(false); };
$("titleInput").onblur = () => finishRename(true);

$("deleteBtn").onclick = async () => {
  closeMenu();
  if (!S.chat || S.busy) return;
  if (!(await confirmDialog(`“${S.chat.title}” and its emotions will be removed from your diary. This can't be undone.`))) return;
  await api(`/api/chats/${S.chat.id}`, { method: "DELETE" });
  S.chat = null;
  await loadChats();
  S.chats.length ? openChat(S.chats[0].id) : show("setup");
  toast("Chat deleted");
};

/* tone-of-voice result that arrived after the reply started: update the message, the panel and the diary */
async function lateVoice(emo, user, chatId, msgId) {
  const voice = await emo.late;
  if (!voice) return;
  const p = fuse(voice, emo.text);
  const parts = { p, voice, text: emo.text };
  if (S.chat && S.chat.id === chatId) {
    user.setMeta(p);
    const i = S.msgEmotions.lastIndexOf(emo.p);
    if (i >= 0) S.msgEmotions[i] = p; else S.msgEmotions.push(p);
    S.lastSpoken = true; S.lastParts = parts;
    setEmotionPanel(p, true, parts); renderSoFar();
  }
  await api(`/api/messages/${msgId}/emotions`, { method: "PATCH", body: { emotions: p } }).catch(() => {});
  loadChats();
}

/* ======================= sending a message ======================= */
function setBusy(b) { S.busy = b; $("sendBtn").disabled = b; $("micBtn").disabled = b; }

async function send(text, source, duration, analysis) {
  const chat = S.chat;
  setBusy(true);
  const user = addUser(text, source, undefined, duration);     // undefined = "Reading your mood…"
  S.userCount += 1; updateSub();
  setStatus(false, "Listening closely");

  // 1) show the emotion result right away, before the companion answers
  const emo = await analysis;
  if (emo.p) {
    user.setMeta(emo.p);
    S.msgEmotions.push(emo.p); S.lastSpoken = !!emo.voice;
    S.lastParts = emo; setEmotionPanel(emo.p, !!emo.voice, emo); renderSoFar();
  } else { user.setMeta(null); checkModels(); }

  // 2) the companion replies, knowing how you sound
  setStatus(false);
  const typing = addBot(`${chat.agent_name} is thinking...`, true);
  try {
    const res = await fetch(`/api/chats/${chat.id}/messages`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, source, duration: duration || null,
                             emotions: emo.p || null, voice_emotions: emo.voice || null, text_emotions: emo.text || null }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw Object.assign(new Error(err.error || "Server error " + res.status), { friendly: !!err.error });
    }
    const msgId = res.headers.get("X-User-Message-Id");
    if (emo.late) lateVoice(emo, user, chat.id, msgId);

    // stream the reply; the text appears in step with the voice
    const reader = res.body.getReader(), decoder = new TextDecoder();
    let reply = "", queued = 0, shown = 0, bot = null;
    const speeches = [];
    const render = () => { if (S.muted) shown = reply.length; bot.text.textContent = reply.slice(0, shown); scrollDown(); };
    const queue = (sentence) => {
      const start = queued; queued += sentence.length;
      speeches.push(speakSentence(sentence, chat.gender, (n) => { shown = Math.max(shown, start + n); render(); }));
    };
    speechSynthesis.cancel();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!bot) { typing.el.remove(); bot = addBot(""); setStatus(true); }
      reply += decoder.decode(value, { stream: true });
      render();
      let m;
      while ((m = reply.slice(queued).match(/^[\s\S]*?[.!?]\s+/))) queue(m[0]);
    }
    if (reply.slice(queued).trim()) queue(reply.slice(queued));
    if (!bot) { typing.el.remove(); bot = addBot("..."); }

    await Promise.all(speeches);
    shown = reply.length; render();
  } catch (err) {
    typing.el.remove();
    if (err.friendly) { toast(err.message); user.bubble.classList.add("pending"); }   // e.g. the demo's fair-use limit
    else addBot("Sorry, something went wrong: " + err.message);
  }
  setStatus(false);
  setBusy(false);
  await loadChats();
  const fresh = S.chats.find((c) => c.id === chat.id);
  if (fresh && S.chat && S.chat.id === chat.id) { $("chatTitle").textContent = fresh.title; S.chat.title = fresh.title; }
  if (S.mode === "writing") $("input").focus();
}

function autogrow() { const t = $("input"); t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 160) + "px"; }
$("input").addEventListener("input", autogrow);
$("input").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
  e.preventDefault();
  if (e.isComposing || e.keyCode === 229) return;      // Vietnamese/CJK input: Enter confirms the word, not send
  if (!e.repeat) $("form").requestSubmit();
});
$("form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("input").value.trim();
  if (!text || S.busy || !S.chat) return;
  $("input").value = ""; autogrow();
  send(text, "typed", null, analyse(text));
});

/* ======================= voice mode ======================= */
let recorder = null, chunks = [], recStart = 0, recTimer = null;
$("micBtn").onclick = async () => {
  if (recorder && recorder.state === "recording") { recorder.stop(); return; }
  try {
    speechSynthesis.cancel();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    chunks = [];
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (e) => chunks.push(e.data);
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      const duration = (Date.now() - recStart) / 1000;
      const blob = new Blob(chunks, { type: recorder.mimeType });
      setRecording(false);
      if (duration < 0.7 || blob.size < 1500) {        // stopped too quickly: nothing to send
        $("micHint").textContent = "That was too short. Tap, speak, then tap again to stop.";
        return;
      }
      handleRecording(blob, duration);
    };
    recorder.start(250);                                // save audio every 250 ms
    recStart = Date.now();
    setRecording(true);
  } catch (err) {
    $("micHint").textContent = "Microphone not available: " + err.message;
  }
};
function setRecording(on) {
  S.recording = on;
  $("micBtn").classList.toggle("recording", on);
  $("micBtn").setAttribute("aria-label", on ? "Stop recording" : "Tap to talk");
  $("wave").classList.toggle("live", on);
  $("recTime").hidden = !on;
  clearInterval(recTimer);
  if (on) recTimer = setInterval(() => $("recTime").textContent = mmss((Date.now() - recStart) / 1000), 250);
  $("recTime").textContent = "0:00";
  updateSub();
}
async function handleRecording(blob, duration) {
  setBusy(true);
  const placeholder = addUser("Transcribing...", "spoken", null, duration);
  placeholder.bubble.classList.add("pending");
  const voiceP = voiceEmotion(blob);          // tone of voice runs at the same time as speech-to-text
  try {
    const form = new FormData(); form.append("audio", blob, "speech.webm");
    const res = await fetch("/api/transcribe", { method: "POST", body: form });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Server error " + res.status);
    placeholder.wrap.remove();
    if (!data.text) { $("micHint").textContent = "I didn't catch that, try again."; setBusy(false); return; }
    await send(data.text, "spoken", duration, analyse(data.text, voiceP));
  } catch (err) {
    placeholder.wrap.remove();
    addBot("Sorry, transcription failed: " + err.message);
    setBusy(false);
  }
}
function setMode(m) {
  S.mode = m;
  document.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("active", b.dataset.mode === m));
  $("form").hidden = m !== "writing";
  $("micRow").hidden = m !== "speaking";
  $("hintLine").hidden = m !== "writing";
}
document.querySelectorAll("[data-mode]").forEach((b) => b.onclick = () => !S.busy && setMode(b.dataset.mode));

/* ======================= new chat setup ======================= */
document.querySelectorAll("[data-avatar]").forEach((el) => el.innerHTML = avatarSVG(el.dataset.avatar));
const setupName = () => $("agentNameInput").value.trim() || $("agentNameInput").placeholder;
function renderPreview() {
  const name = setupName();
  $("previewInitial").innerHTML = avatarSVG(S.setup.gender);
  $("previewName").textContent = name;
  $("startName").textContent = name;
  $("previewDesc").textContent = `${PERSONALITY_NAME[S.setup.personality]}, ${S.setup.gender === "male" ? "calm voice" : "warm voice"}`;
  $("previewGreeting").textContent = `Hi, I'm ${name}. Take your time. How are you feeling today?`;
  $("personalityHint").textContent = PERSONALITY_HINT[S.setup.personality];
}
document.querySelectorAll(".gender-card").forEach((card) => card.onclick = () => {
  S.setup.gender = card.dataset.gender;
  document.querySelectorAll(".gender-card").forEach((c) => {
    const on = c === card; c.classList.toggle("selected", on); c.setAttribute("aria-checked", on);
  });
  $("agentNameInput").placeholder = S.setup.gender === "male" ? "Leo" : "Luna";
  renderPreview();
});
document.querySelectorAll("#personality button").forEach((b) => b.onclick = () => {
  S.setup.personality = b.dataset.p;
  document.querySelectorAll("#personality button").forEach((x) => x.classList.toggle("selected", x === b));
  renderPreview();
});
document.querySelectorAll("[data-start]").forEach((b) => b.onclick = () => {
  S.setup.start = b.dataset.start;
  document.querySelectorAll("[data-start]").forEach((x) => x.classList.toggle("active", x === b));
});
$("agentNameInput").oninput = renderPreview;
$("sampleBtn").onclick = () => {
  speechSynthesis.cancel();
  speakSentence(`Hi, I'm ${setupName()}. I'm here whenever you want to talk.`, S.setup.gender, () => {});
};
$("startBtn").onclick = async () => {
  $("startBtn").disabled = true;
  try {
    const { id } = await api("/api/chats", { method: "POST",
      body: { agent_name: setupName(), gender: S.setup.gender, personality: S.setup.personality } });
    $("agentNameInput").value = "";
    await loadChats();
    await openChat(id);
    setMode(S.setup.start);
    const greet = [...$("messages").querySelectorAll(".msg-bot .text")].pop();
    if (greet) {
      const text = greet.textContent;
      setStatus(true);
      await speakSentence(text, S.chat.gender, (n) => { greet.textContent = text.slice(0, n); });
      greet.textContent = text; setStatus(false);
    }
  } catch (err) { toast("Could not start the chat: " + err.message); }
  $("startBtn").disabled = false;
  renderPreview();
};

/* ======================= insights ======================= */
document.querySelectorAll("#rangeSeg button").forEach((b) => b.onclick = () => {
  S.dashDays = +b.dataset.days;
  document.querySelectorAll("#rangeSeg button").forEach((x) => x.classList.toggle("active", x === b));
  loadDashboard();
});
function rangeText() {
  if (!S.dashDays) return "How you felt across all your chats";
  const end = new Date(), start = new Date(Date.now() - (S.dashDays - 1) * 864e5);
  const f = (d, withMonth) => d.toLocaleDateString([], withMonth ? { month: "short", day: "numeric" } : { day: "numeric" });
  const sameMonth = start.getMonth() === end.getMonth();
  return `How you felt in your chats from ${f(start, true)} to ${f(end, true)}`;
}
function kpi(label, valHTML, sub) {
  return `<div class="kpi"><span class="k-label">${label}</span><span class="k-val">${valHTML}</span><span class="k-sub">${sub}</span></div>`;
}
async function loadDashboard() {
  $("rangeLabel").textContent = rangeText();
  const d = await api(`/api/dashboard?days=${S.dashDays}`);
  const k = d.kpis;
  const period = S.dashDays === 7 ? "this week" : S.dashDays === 30 ? "this month" : "all time";
  $("kpis").innerHTML =
    kpi("Diary chats", k.chats, period) +
    (k.most_felt
      ? kpi("Most felt", `<span class="k-dot" style="background:${COLORS[k.most_felt.emotion]}"></span>${cap(k.most_felt.emotion)}`, `${Math.round(k.most_felt.share * 100)}% of your messages`)
      : kpi("Most felt", "–", "no data yet")) +
    (k.brightest
      ? kpi("Brightest chat", `${Math.round(k.brightest.happy * 100)}% <small>happy</small>`, esc(k.brightest.title))
      : kpi("Brightest chat", "–", "no data yet")) +
    (k.lighter.of
      ? kpi("After talking", k.lighter.count >= k.lighter.of / 2
          ? `Lighter` : `Heavier`,
          `in ${k.lighter.count} of ${k.lighter.of} chats`)
      : kpi("After talking", "–", "needs 2+ messages in a chat"));

  const sel = $("chatSelect"), keep = sel.value;
  sel.innerHTML = d.chats.map((c) => `<option value="${c.id}">${esc(c.title)} (${fmtWhen(c.updated_at)})</option>`).join("");
  if (S.chat && d.chats.some((c) => c.id === S.chat.id)) sel.value = S.chat.id;
  else if (keep && d.chats.some((c) => String(c.id) === keep)) sel.value = keep;
  sel.onchange = () => drawLine(+sel.value);
  drawLine(d.chats.length ? +sel.value : null);

  $("mix").innerHTML = d.chats.length ? d.chats.map((c) => `
    <button class="mix-row" data-open="${c.id}">
      <span class="top"><b>${esc(c.title)}</b><span>Mostly ${c.top_emotion}</span></span>
      <span class="bar">${EMOTIONS.filter((e) => c.mix[e] >= 0.01).map((e) =>
        `<span style="width:${c.mix[e] * 100}%;background:${COLORS[e]}" title="${cap(e)} ${Math.round(c.mix[e] * 100)}%"></span>`).join("")}</span>
    </button>`).join("") : `<div class="empty-state"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>No emotions recorded in this period yet.</div>`;
  $("mixLegend").innerHTML = EMOTIONS.map((e) => `<span class="item"><span class="sw" style="background:${COLORS[e]}"></span>${cap(e)}</span>`).join("");
  $("mixLegend").className = "legend wrap mix-legend";

  $("moments").innerHTML = d.moments.length ? d.moments.map(momentHTML).join("")
    : `<div class="empty-state"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/></svg>Moments appear when your mood shifts clearly during a chat.</div>`;
  document.querySelectorAll("[data-open]").forEach((b) => b.onclick = () => openChat(+b.dataset.open));
}
function momentHTML(m) {
  const arrowUp = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"/></svg>`;
  const bubble = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>`;
  let icon = bubble, title, text;
  if (m.kind === "lifted") {
    icon = arrowUp; title = "Mood lifted";
    text = `Difficult feelings went from ${Math.round(m.from * 100)}% to ${Math.round(m.to * 100)}% in “${esc(m.title)}”.`;
  } else if (m.kind === "heavier") {
    title = `Heavier moment in “${esc(m.title)}”`;
    text = `Difficult feelings rose from ${Math.round(m.from * 100)}% to ${Math.round(m.to * 100)}%.`;
  } else {
    title = `${cap(m.emotion)} peak in “${esc(m.title)}”`;
    const end = m.ended === "neutral" ? "back to calm by the end" : m.ended === "happy" ? "ending on a happier note" : `still ${m.ended} at the end`;
    text = `${Math.round(m.value * 100)}% ${m.emotion} at message ${m.index}${m.index < m.of ? ` — then ${end}` : ""}.`;
  }
  return `<div class="moment ${m.kind}"><span class="ico">${icon}</span>
    <span><span class="m-title">${title}</span><span class="m-text">${text}</span>
    <button class="link" data-open="${m.chat_id}">Open chat</button></span></div>`;
}
function chartTheme() {
  const css = getComputedStyle(document.documentElement);
  return { grid: css.getPropertyValue("--line").trim(), tick: css.getPropertyValue("--muted").trim(),
           font: { family: "Figtree, system-ui, sans-serif", size: 12.5 } };
}
async function drawLine(chatId) {
  if (S.charts.line) S.charts.line.destroy();
  if (!chatId) { $("lineEmpty").hidden = false; return; }
  const { messages } = await api(`/api/chats/${chatId}`);
  const pts = messages.filter((m) => m.role === "user" && m.emotions);
  $("lineEmpty").hidden = pts.length > 0;
  if (!pts.length) return;
  const shown = EMOTIONS.map((e) => [e, Math.max(...pts.map((m) => m.emotions[e] || 0))])
    .filter(([, peak]) => peak >= 0.1).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([e]) => e);
  const lead = shown.find((e) => e !== "neutral");
  const th = chartTheme();
  S.charts.line = new Chart($("lineChart"), {
    type: "line",
    data: {
      labels: pts.map((m, i) => `Message ${i + 1}`),
      datasets: shown.map((e) => ({
        label: cap(e), data: pts.map((m) => Math.round((m.emotions[e] || 0) * 100)),
        borderColor: COLORS[e], borderWidth: 2, tension: .45, cubicInterpolationMode: "monotone",
        pointRadius: 0, pointHoverRadius: 5, pointBackgroundColor: COLORS[e],
        borderDash: e === "neutral" ? [5, 5] : [],
        fill: e === lead ? "origin" : false, backgroundColor: COLORS[e] + (isDark() ? "22" : "1A"),
      })),
    },
    options: {
      maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
      scales: {
        y: { min: 0, max: 100, ticks: { stepSize: 50, callback: (v) => v + "%", color: th.tick, font: th.font }, grid: { color: th.grid }, border: { display: false } },
        x: { ticks: { color: th.tick, font: th.font }, grid: { display: false }, border: { display: false } },
      },
      plugins: {
        legend: { position: "top", align: "start", labels: { usePointStyle: true, pointStyle: "line", color: th.tick, font: th.font, boxWidth: 18 } },
        tooltip: { callbacks: { title: (items) => { const t = pts[items[0].dataIndex].content; return t.length > 60 ? t.slice(0, 58) + "…" : t; },
                                label: (c) => ` ${c.dataset.label}: ${c.parsed.y}%` } },
      },
    },
  });
}

/* ======================= start ======================= */
(async function init() {
  renderThemeButtons();
  renderMute();
  setMode("speaking");
  speechSynthesis.getVoices();
  checkModels();
  await loadChats();
  if (S.chats.length) await openChat(S.chats[0].id);
  else show("setup");
})();
