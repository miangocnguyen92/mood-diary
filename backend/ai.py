"""
All AI models used by the app, in one place:
  - LLM (Groq cloud, or Ollama)  -> the companion's replies
  - faster-whisper               -> speech-to-text
  - distilroberta emotion model  -> emotion from words
  - emotion2vec+                 -> emotion from tone of voice
Every model loads once, in the background, when the server starts.

Groq vs Ollama: if a GROQ_API_KEY is found (in a .env file in the project root, or in the
environment), the companion runs on Groq: fast, free tier, no GPU needed. Otherwise it runs
offline on Ollama, exactly as before.
"""
import io
import os
import threading
import traceback
from pathlib import Path

import numpy as np


def _load_dotenv():
    """Read KEY=value lines from <project root>/.env (so you don't have to set variables in the terminal)."""
    env = Path(__file__).resolve().parent.parent / ".env"
    if env.exists():
        for line in env.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


_load_dotenv()

# ---------------- settings you may want to change ----------------
GROQ_API_KEY = os.environ.get("GROQ_API_KEY", "").strip()
USE_GROQ = bool(GROQ_API_KEY) and os.environ.get("LLM_PROVIDER", "").lower() != "ollama"
GROQ_MODEL = os.environ.get("GROQ_MODEL", "llama-3.3-70b-versatile")   # best quality. Faster/higher limits: "llama-3.1-8b-instant"
# used automatically, in this order, if GROQ_MODEL isn't available on your account
GROQ_PREFERRED = ["llama-3.3-70b-versatile", "meta-llama/llama-4-maverick-17b-128e-instruct",
                  "meta-llama/llama-4-scout-17b-16e-instruct", "openai/gpt-oss-120b",
                  "llama-3.1-8b-instant", "openai/gpt-oss-20b"]
LLM_MODEL = "llama3.2:1b"        # Ollama (offline) model. More empathy: "llama3.2:3b", "gemma3:4b" or "qwen3:4b"
WHISPER_MODEL = "base.en"        # "tiny.en" = fastest, "small.en" = most accurate
TEXT_EMOTION_MODEL = "j-hartmann/emotion-english-distilroberta-base"
VOICE_EMOTION_MODEL = "emotion2vec/emotion2vec_plus_base"
KEEP_ALIVE = "60m"
LLM_OPTIONS = {
    "temperature": 0.75,         # a little more natural variety
    "top_p": 0.9,
    "repeat_penalty": 1.15,      # stops it reusing the same stock phrases
    "num_predict": 160,          # room to finish 2-3 sentences (100 sometimes cut replies off)
    "num_ctx": 4096,             # fits the longer prompt + more history
}
HISTORY_TURNS = 10               # how many previous messages the LLM sees (it remembers more of the chat)
GROQ_WHISPER_MODEL = os.environ.get("GROQ_WHISPER_MODEL", "whisper-large-v3-turbo")
# With Groq the LLM no longer runs on this computer, so the emotion models can use more CPU cores
EMOTION_THREADS = max(2, (os.cpu_count() or 4) - 1) if USE_GROQ else 2
MAX_VOICE_SECONDS = 12           # tone of voice is judged on the middle 12 s (long recordings were very slow)
# ------------------------------------------------------------------

EMOTIONS = ["happy", "sad", "angry", "disgusted", "fearful", "neutral", "surprised"]
THINKING_MODELS = ("qwen3", "deepseek-r1", "gpt-oss", "magistral")

PERSONALITIES = {
    "warm": ("a warm, patient listener. You make people feel heard before anything else, "
             "you are comfortable with silence and heavy feelings, and you never rush anyone"),
    "cheerful": ("bright and encouraging, with a light sense of humour. You notice what is going "
                 "well, but you never paper over pain: when someone is hurting, you slow down "
                 "and stay with them first"),
    "calm": ("calm and grounded, like a wise older friend. You help people step back, see the "
             "bigger picture, and find one small, doable next step, but only once they feel understood"),
    "direct": ("an honest straight talker: kind, but you say clearly what you notice, including "
               "patterns the user might not see. You always acknowledge the feeling before you "
               "give your honest view"),
}


def safe(fn, *args):
    """Run something; if it fails, print the error and return None instead of crashing."""
    try:
        return fn(*args)
    except Exception:
        traceback.print_exc()
        return None


# ======================= LLM =======================
def system_prompt(name: str, gender: str, personality: str) -> str:
    """The companion's character and rules. It never changes during a chat, so Ollama can
    reuse it from its cache and the longer prompt costs almost no extra time."""
    who = "a young woman" if gender == "female" else "a young man"
    trait = PERSONALITIES.get(personality, PERSONALITIES["warm"])
    return f"""You are {name}, {who}, the companion inside the user's private emotional diary. You are {trait}.
You are like a caring friend who is a really good listener, not a therapist and not an assistant.

HOW YOU LISTEN
- Respond to what THEY actually said. Pick up a specific detail, word or person they mentioned, so they know you really heard them.
- Name the feeling underneath, gently and tentatively ("that sounds exhausting", "I wonder if part of you felt left out"). Never tell them how they feel as a fact.
- Make the feeling make sense ("of course that stung, you'd put so much into it").
- Then do ONE of these, whichever fits the moment best:
  ask one open, curious question about their experience;
  or simply stay with them, without a question, when they are hurting or just need to be heard;
  or offer one small idea, but only if they ask for advice or have clearly finished venting.
- Match their energy. Celebrate good news warmly and stay with the joy; don't turn it into a problem. Be soft and slow with sadness.
- Remember what they told you earlier in this chat and connect it when it helps ("is this the same project you mentioned this morning?").

WHAT TO AVOID
- Stock phrases: "I'm sorry to hear that", "I understand how you feel", "It's okay to feel that way", "That must be hard", "I'm here for you", "Remember to take care of yourself".
- Starting two replies the same way, or repeating their words back like a parrot.
- Fixing, lecturing, silver linings or "at least..." when they are in pain.
- Saying you are an AI or a language model, or that you can't feel. Never diagnose anything.

HOW YOU SOUND
- Everything you write is spoken aloud. Write 1 to 3 short sentences (under 50 words), in warm, natural spoken English with contractions.
- No emojis, no markdown, no lists, no stage directions.
- If the user writes in another language, reply in that language.

MOOD SIGNAL
- You may get a private note on how the user sounds, from their tone of voice and words. Use it as a quiet hint only. Never mention percentages, "detection" or "your voice shows".
- If their words and their mood don't match (for example "I'm fine" but they sound sad), gently and lightly check in.

SAFETY
- If they mention wanting to die, hurting themselves, or being in danger: stay calm and warm, take it seriously, and ask directly whether they are safe right now.
- Encourage them to reach out to someone they trust today. In Canada or the US they can call or text 988, any time. If they are in immediate danger, they should call 911 or their local emergency number.
- Don't change the subject or end the conversation. Keep listening.

EXAMPLES OF YOUR STYLE
User: my manager criticized my report in front of everyone today
You: Oof, in front of the whole team? That kind of thing can sting for hours. What did you want to say back in that moment?
User: I finally finished my exam!!
You: You did it! After all those late nights, that has to feel amazing. How are you celebrating?
User: idk. i just feel kind of empty lately
You: Empty is such a heavy kind of tired. You don't have to explain it perfectly. I'm right here, and we can take it slowly."""


def mood_note(current: dict | None, earlier: list[dict],
              voice: dict | None = None, words: dict | None = None) -> str | None:
    """A short private hint about how the user sounds, added just before their latest message."""
    def top(p, n=2):
        ranked = sorted(((v, k) for k, v in p.items() if v >= 0.15), reverse=True)[:n]
        return " and ".join(k for _, k in ranked) or "neutral"

    parts = []
    if voice and words and max(voice, key=voice.get) != max(words, key=words.get):
        # the "I'm fine" case: words say one thing, the tone of voice another
        parts.append(f"Their words sound {top(words, 1)}, but their tone of voice sounds {top(voice, 1)}.")
    elif current:
        parts.append(f"Their latest message sounds mostly {top(current)}.")
    if earlier:
        start, last = max(earlier[0], key=earlier[0].get), max(earlier[-1], key=earlier[-1].get)
        if len(earlier) >= 2 and start != last:
            parts.append(f"Earlier in this chat they moved from {start} to {last}.")
        elif earlier:
            parts.append(f"Earlier in this chat they mostly sounded {last}.")
    if not parts:
        return None
    return "(Private mood signal, do not mention it: " + " ".join(parts) + ")"


def build_prompt(chat: dict, history: list[dict], user_text: str,
                 current_emotions: dict | None, earlier_emotions: list[dict],
                 voice: dict | None = None, words: dict | None = None) -> list[dict]:
    """System prompt (cached) + recent history + mood hint + the new message."""
    msgs = [{"role": "system", "content": system_prompt(chat["agent_name"], chat["gender"], chat["personality"])}]
    msgs += history
    note = mood_note(current_emotions, earlier_emotions, voice, words)
    if note:
        msgs.append({"role": "system", "content": note})
    msgs.append({"role": "user", "content": user_text})
    return msgs


def is_ready(name: str) -> bool:
    return STATUS.get(name) == "ready"


def quick_text_emotion(text: str):
    """Emotion of the new message for the mood hint. Only used if the model is already
    loaded, so the very first message never waits for a model to load."""
    if STATUS.get("text_emotion") != "ready":
        return None
    return safe(text_emotion, text)


def greeting(name: str) -> str:
    return f"Hi, I'm {name}. Take your time. How are you feeling today?"


_groq = None


def groq_client():
    global _groq
    if _groq is None:
        from groq import Groq
        _groq = Groq(api_key=GROQ_API_KEY, timeout=30, max_retries=1)
    return _groq


def stream_reply(messages: list[dict]):
    """Yield the reply piece by piece as the LLM writes it (without any <think> text)."""
    if USE_GROQ:
        yield from strip_thinking(_groq_pieces(messages))
        return
    import ollama
    extra = {"think": False} if LLM_MODEL.startswith(THINKING_MODELS) else {}
    stream = ollama.chat(model=LLM_MODEL, messages=messages, stream=True,
                         options=LLM_OPTIONS, keep_alive=KEEP_ALIVE, **extra)
    yield from strip_thinking(part["message"]["content"] for part in stream)


def _groq_pieces(messages: list[dict]):
    import groq
    try:
        extra = {"max_tokens": LLM_OPTIONS["num_predict"]}
        if GROQ_MODEL.startswith("openai/gpt-oss"):
            # reasoning models think first (hidden); that thinking counts toward max_tokens
            extra = {"max_tokens": 1024, "reasoning_effort": "low"}
        stream = groq_client().chat.completions.create(
            model=GROQ_MODEL, messages=messages, stream=True,
            temperature=LLM_OPTIONS["temperature"], top_p=LLM_OPTIONS["top_p"], **extra)
        for chunk in stream:
            if chunk.choices and chunk.choices[0].delta.content:
                yield chunk.choices[0].delta.content
    except groq.RateLimitError:
        # free tier limit reached: say so kindly instead of crashing the chat
        print("[groq] Rate limit reached (free tier). Wait a few seconds, or add a card in the Groq console for higher limits.", flush=True)
        yield "Give me just a moment, I'm getting a lot of messages right now. Could you say that again in a few seconds?"
    except groq.AuthenticationError:
        print("[groq] The GROQ_API_KEY is wrong or was revoked. Check your .env file.", flush=True)
        raise


def strip_thinking(pieces):
    """Safety net: drop any <think>...</think> block so only the answer reaches the user."""
    OPEN, CLOSE = "<think>", "</think>"
    buf, in_think = "", False
    for piece in pieces:
        buf += piece
        out = ""
        while True:
            if in_think:
                i = buf.find(CLOSE)
                if i == -1:
                    buf = buf[-len(CLOSE):]
                    break
                buf, in_think = buf[i + len(CLOSE):].lstrip(), False
            else:
                i = buf.find(OPEN)
                if i == -1:
                    keep = max((k for k in range(1, len(OPEN)) if buf.endswith(OPEN[:k])), default=0)
                    out += buf[:len(buf) - keep]
                    buf = buf[len(buf) - keep:]
                    break
                out += buf[:i]
                buf, in_think = buf[i + len(OPEN):], True
        if out:
            yield out
    if buf and not in_think:
        yield buf


def warm_up_llm():
    global GROQ_MODEL
    if USE_GROQ:
        print(f"Using Groq ({GROQ_MODEL}). Checking the API key...", flush=True)
        ids = {m.id for m in groq_client().models.list().data}   # fails fast if the key is wrong
        if GROQ_MODEL not in ids:
            # Groq changes its model list over time: pick the best one this account actually has
            chat_ids = sorted(i for i in ids if not any(x in i for x in ("whisper", "guard", "tts", "orpheus", "compound")))
            print(f"[groq] '{GROQ_MODEL}' is not available. Your chat models: {', '.join(chat_ids)}", flush=True)
            pick = next((m for m in GROQ_PREFERRED if m in ids), None) or next(iter(chat_ids), None)
            if not pick:
                raise ValueError("No Groq chat model available for this key.")
            GROQ_MODEL = pick
            print(f"[groq] Using '{GROQ_MODEL}' instead. To choose another, add GROQ_MODEL=<name> to your .env", flush=True)
        print(f"Groq {GROQ_MODEL} is ready.", flush=True)
        return
    import ollama
    print(f"No GROQ_API_KEY found: using Ollama {LLM_MODEL} on this computer.", flush=True)
    ollama.generate(model=LLM_MODEL, prompt="", keep_alive=KEEP_ALIVE)
    print(f"{LLM_MODEL} is ready.", flush=True)


# ======================= Speech-to-text =======================
_whisper, _whisper_lock = None, threading.Lock()


def get_whisper():
    global _whisper
    with _whisper_lock:
        if _whisper is None:
            print(f"Loading Whisper {WHISPER_MODEL}...", flush=True)
            from faster_whisper import WhisperModel
            _whisper = WhisperModel(WHISPER_MODEL, device="cpu", compute_type="int8")
            print("Whisper ready.", flush=True)
    return _whisper


def decode_audio_bytes(data: bytes, sr: int = 16000) -> np.ndarray:
    """Browser recording (webm/opus) -> mono float32 array at 16 kHz."""
    import av
    chunks = []
    with av.open(io.BytesIO(data)) as container:
        resampler = av.AudioResampler(format="s16", layout="mono", rate=sr)
        for frame in container.decode(audio=0):
            for f in resampler.resample(frame):
                chunks.append(f.to_ndarray())
        for f in resampler.resample(None):
            chunks.append(f.to_ndarray())
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    return np.concatenate(chunks, axis=1).flatten().astype(np.float32) / 32768.0


def transcribe_audio(data: bytes, audio_np: np.ndarray) -> str:
    """Speech-to-text: Groq Whisper (fast, accurate) if there is a key, else Whisper on this computer."""
    if USE_GROQ:
        try:
            res = groq_client().audio.transcriptions.create(
                file=("speech.webm", data), model=GROQ_WHISPER_MODEL, language="en", temperature=0)
            return (res.text or "").strip()
        except Exception as e:
            print(f"[groq] Speech-to-text failed ({type(e).__name__}: {e}); using local Whisper instead.", flush=True)
    return transcribe(audio_np)


def transcribe(audio_np: np.ndarray) -> str:
    segments, _ = get_whisper().transcribe(audio_np, language="en", beam_size=1, vad_filter=True,
                                           condition_on_previous_text=False, without_timestamps=True)
    return " ".join(s.text.strip() for s in segments).strip()


# ======================= Emotion =======================
TEXT_MAP = {"joy": "happy", "sadness": "sad", "anger": "angry", "disgust": "disgusted",
            "fear": "fearful", "neutral": "neutral", "surprise": "surprised"}
_text_clf, _ser = None, None
_text_lock, _ser_lock = threading.Lock(), threading.Lock()


def get_text_clf():
    global _text_clf
    with _text_lock:
        if _text_clf is None:
            print("Loading text emotion model...", flush=True)
            import torch
            torch.set_num_threads(EMOTION_THREADS)
            from transformers import pipeline
            _text_clf = pipeline("text-classification", model=TEXT_EMOTION_MODEL, top_k=None)
            print("Text emotion model ready.", flush=True)
    return _text_clf


def get_ser():
    global _ser
    with _ser_lock:
        if _ser is None:
            print("Loading voice emotion model (emotion2vec+)...", flush=True)
            import torch
            torch.set_num_threads(EMOTION_THREADS)
            from funasr import AutoModel
            _ser = AutoModel(model=VOICE_EMOTION_MODEL, hub="hf", disable_update=True,
                             device="cpu", ncpu=EMOTION_THREADS)
            print("Voice emotion model ready.", flush=True)
    return _ser


def normalise(p: dict) -> dict:
    total = sum(p.values()) or 1.0
    return {k: round(p.get(k, 0.0) / total, 4) for k in EMOTIONS}


def text_emotion(text: str) -> dict:
    res = get_text_clf()(text[:512])
    if res and isinstance(res[0], list):
        res = res[0]
    return normalise({TEXT_MAP[r["label"]]: r["score"] for r in res if r["label"] in TEXT_MAP})


def voice_emotion(audio_np: np.ndarray):
    if len(audio_np) < 16000 * 0.5:          # under half a second: too short to judge
        return None
    cap = int(16000 * MAX_VOICE_SECONDS)
    if len(audio_np) > cap:                  # long recording: keep the middle part (time grows with length)
        start = (len(audio_np) - cap) // 2
        audio_np = audio_np[start:start + cap]
    out = get_ser().generate(audio_np, granularity="utterance", extract_embedding=False)[0]
    p = {}
    for label, score in zip(out["labels"], out["scores"]):
        name = label.split("/")[-1]          # labels look like "开心/happy"
        if name in EMOTIONS:
            p[name] = p.get(name, 0.0) + float(score)
    return normalise(p) if p else None


# What each model is doing right now; shown in the app so problems aren't silent.
STATUS = {"llm": "waiting", "whisper": "waiting", "text_emotion": "waiting", "voice_emotion": "waiting"}


def _load(name, loader):
    STATUS[name] = "loading"
    try:
        loader()
        STATUS[name] = "ready"
    except Exception as e:
        traceback.print_exc()
        STATUS[name] = f"error: {type(e).__name__}: {e}"[:300]


def preload_all():
    """Start loading every model in the background so the first message isn't slow."""
    # with Groq, local Whisper is only a backup: it loads the first time it's needed
    whisper_loader = (lambda: None) if USE_GROQ else get_whisper
    for name, loader in (("llm", warm_up_llm), ("text_emotion", get_text_clf),
                         ("whisper", whisper_loader), ("voice_emotion", get_ser)):
        threading.Thread(target=_load, args=(name, loader), daemon=True).start()
