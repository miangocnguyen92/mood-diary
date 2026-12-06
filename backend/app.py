"""
Mood Diary – backend.

Run from the project root (the folder that contains backend/ and frontend/):
    uvicorn backend.app:app --reload
Then open http://127.0.0.1:8000
"""
import os
import time
import uuid
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import ai, db

FRONTEND = Path(__file__).resolve().parent.parent / "frontend"


@asynccontextmanager
async def lifespan(app):
    db.init()
    ai.preload_all()
    yield


app = FastAPI(title="Mood Diary", lifespan=lifespan)


# ======================= who is this? (one private diary per person) =======================
# MULTI_USER=1 (set it on the server): every browser gets its own anonymous id in a cookie and only sees
# its own chats. Unset (on your own computer): everyone is "local", exactly like before.
MULTI_USER = os.environ.get("MULTI_USER", "").lower() in ("1", "true", "yes")
COOKIE = "md_uid"


@app.middleware("http")
async def identify(request: Request, call_next):
    uid = request.cookies.get(COOKIE, "") if MULTI_USER else "local"
    new = MULTI_USER and not (len(uid) == 32 and uid.isalnum())
    if new:
        uid = uuid.uuid4().hex
    request.state.uid = uid
    response = await call_next(request)
    if new:
        response.set_cookie(COOKIE, uid, max_age=60 * 60 * 24 * 365 * 2, httponly=True, samesite="lax",
                            secure=request.url.scheme == "https")
    return response


def uid_of(request: Request) -> str:
    return request.state.uid


# ======================= fair use: stop one person (or a bot) using up the Groq quota =======================
LIMITS = {   # (max requests, per seconds), checked per user and, more loosely, per IP address
    "message": (int(os.environ.get("LIMIT_PER_MINUTE", 6)), 60),
    "message_day": (int(os.environ.get("LIMIT_PER_DAY", 150)), 86400),
    "analyse": (40, 60),         # transcribe + emotion calls
}
_hits: dict[str, deque] = defaultdict(deque)


def client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "")
    return fwd.split(",")[0].strip() or (request.client.host if request.client else "?")


def check_limit(request: Request, kind: str):
    if not MULTI_USER:
        return
    limit, window = LIMITS[kind]
    now = time.time()
    for key, cap in ((f"{kind}:u:{uid_of(request)}", limit), (f"{kind}:ip:{client_ip(request)}", limit * 3)):
        q = _hits[key]
        while q and q[0] < now - window:
            q.popleft()
        if len(q) >= cap:
            wait = int(q[0] + window - now) + 1
            msg = (f"You've reached today's limit for this demo. Please come back tomorrow."
                   if window >= 86400 else f"Slow down a little: try again in {wait} seconds.")
            raise HTTPException(429, msg)
    for key in (f"{kind}:u:{uid_of(request)}", f"{kind}:ip:{client_ip(request)}"):
        _hits[key].append(now)


@app.exception_handler(HTTPException)
async def http_error(request: Request, exc: HTTPException):
    return JSONResponse(status_code=exc.status_code, content={"error": exc.detail})


# ======================= chats (the diary) =======================
class NewChat(BaseModel):
    agent_name: str = Field("", max_length=30)
    gender: str = "female"                 # 'female' | 'male'
    personality: str = "warm"


@app.post("/api/chats")
def create_chat(req: NewChat, request: Request):
    gender = "male" if req.gender == "male" else "female"
    name = req.agent_name.strip() or ("Luna" if gender == "female" else "Leo")
    personality = req.personality if req.personality in ai.PERSONALITIES else "warm"
    chat_id = db.create_chat(uid_of(request), name, gender, personality, ai.greeting(name))
    return {"id": chat_id}


@app.get("/api/chats")
def list_chats(request: Request):
    return [{k: c[k] for k in ("id", "title", "agent_name", "gender", "updated_at", "top_emotion")}
            for c in db.list_chats(uid_of(request))]


@app.get("/api/chats/{chat_id}")
def get_chat(chat_id: int, request: Request):
    chat = db.get_chat(chat_id, uid_of(request))
    if not chat:
        raise HTTPException(404, "Chat not found")
    return {"chat": chat, "messages": db.messages(chat_id)}


class Rename(BaseModel):
    title: str = Field(..., min_length=1, max_length=80)


@app.patch("/api/chats/{chat_id}")
def rename_chat(chat_id: int, req: Rename, request: Request):
    if not db.get_chat(chat_id, uid_of(request)):
        raise HTTPException(404, "Chat not found")
    db.rename_chat(chat_id, uid_of(request), req.title.strip())
    return {"ok": True}


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/status")
def status():
    """Which models are loaded, still loading, or failed (with the error)."""
    return ai.STATUS


@app.delete("/api/chats/{chat_id}")
def delete_chat(chat_id: int, request: Request):
    db.delete_chat(chat_id, uid_of(request))
    return {"ok": True}


class NewMessage(BaseModel):
    text: str = Field(..., min_length=1, max_length=4000)
    source: str = "typed"                  # 'typed' | 'spoken'
    duration: float | None = Field(None, ge=0, le=3600)   # seconds of speech
    emotions: dict[str, float] | None = None          # combined result, already shown to the user
    voice_emotions: dict[str, float] | None = None    # tone of voice only (spoken messages)
    text_emotions: dict[str, float] | None = None     # words only


@app.post("/api/chats/{chat_id}/messages")
def send_message(chat_id: int, req: NewMessage, request: Request):
    """Save the user's message, then stream the companion's reply and save it when done."""
    chat = db.get_chat(chat_id, uid_of(request))
    if not chat:
        raise HTTPException(404, "Chat not found")
    check_limit(request, "message")
    check_limit(request, "message_day")
    past = db.messages(chat_id)
    history = [{"role": m["role"], "content": m["content"]} for m in past[-ai.HISTORY_TURNS:]]
    earlier_emotions = [m["emotions"] for m in past if m["role"] == "user" and m["emotions"]]
    text = req.text.strip()
    spoken = req.source == "spoken"
    user_msg_id = db.add_message(chat_id, "user", text, "spoken" if spoken else "typed",
                                 round(req.duration, 1) if spoken and req.duration else None)
    if req.emotions:
        # the browser already analysed voice + words while you were talking: save it straight away
        current_emotions = ai.normalise(req.emotions)
        db.set_emotions(user_msg_id, current_emotions, uid_of(request))
    else:
        current_emotions = ai.quick_text_emotion(text)
    voice = ai.normalise(req.voice_emotions) if req.voice_emotions else None
    words = ai.normalise(req.text_emotions) if req.text_emotions else None
    prompt = ai.build_prompt(chat, history, text, current_emotions, earlier_emotions, voice, words)

    def generate():
        reply, t0, first = "", time.perf_counter(), None
        try:
            for piece in ai.stream_reply(prompt):
                if first is None:
                    first = time.perf_counter() - t0
                reply += piece
                yield piece
        finally:
            total = time.perf_counter() - t0
            print(f"[timing] LLM: first words after {first or 0:.1f}s, full reply {total:.1f}s "
                  f"({len(reply.split())} words)", flush=True)
            if reply.strip():
                db.add_message(chat_id, "assistant", reply.strip())

    return StreamingResponse(generate(), media_type="text/plain; charset=utf-8",
                             headers={"X-User-Message-Id": str(user_msg_id)})


class Emotions(BaseModel):
    emotions: dict[str, float]


@app.patch("/api/messages/{message_id}/emotions")
def save_emotions(message_id: int, req: Emotions, request: Request):
    db.set_emotions(message_id, ai.normalise(req.emotions), uid_of(request))
    return {"ok": True}


# ======================= speech & emotion =======================
MAX_AUDIO_BYTES = 3 * 1024 * 1024        # ~2-3 minutes of browser (webm/opus) audio
class TextIn(BaseModel):
    text: str = Field(..., max_length=4000)


@app.post("/api/emotion")
def emotion_from_text(req: TextIn, request: Request):
    check_limit(request, "analyse")
    if not ai.is_ready("text_emotion"):          # still loading: answer at once instead of making the chat wait
        return {"emotions": None, "loading": True}
    t0 = time.perf_counter()
    p = ai.safe(ai.text_emotion, req.text)
    print(f"[timing] Text emotion: {time.perf_counter() - t0:.1f}s", flush=True)
    if p is None:
        return JSONResponse(status_code=500, content={"error": "text emotion model failed, see terminal"})
    return {"emotions": p}


@app.post("/api/transcribe")
def transcribe(request: Request, audio: UploadFile = File(...)):
    check_limit(request, "analyse")
    t0 = time.perf_counter()
    data = audio.file.read(MAX_AUDIO_BYTES + 1)
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(413, "That recording is too long. Please keep it under about 2 minutes.")
    try:
        audio_np = ai.decode_audio_bytes(data)
    except Exception as e:
        # empty or cut-off recording (e.g. mic stopped right away): not a crash, just nothing heard
        print(f"Could not read the recording ({len(data)} bytes): {type(e).__name__}: {e}", flush=True)
        return {"text": ""}
    if len(audio_np) < 16000 * 0.3:              # under 0.3 s of sound
        return {"text": ""}
    try:
        text = ai.transcribe_audio(data, audio_np)
        print(f"[timing] Whisper: {len(audio_np) / 16000:.1f}s of speech transcribed in "
              f"{time.perf_counter() - t0:.1f}s -> {text!r}", flush=True)
        return {"text": text}
    except Exception as e:
        import traceback
        traceback.print_exc()
        return JSONResponse(status_code=500, content={"error": f"{type(e).__name__}: {e}"})


@app.post("/api/voice-emotion")
def voice_emotion(request: Request, audio: UploadFile = File(...)):
    check_limit(request, "analyse")
    if not ai.is_ready("voice_emotion"):
        return {"emotions": None, "loading": True}
    t0 = time.perf_counter()
    data = audio.file.read(MAX_AUDIO_BYTES + 1)
    if len(data) > MAX_AUDIO_BYTES:
        return {"emotions": None}
    p = ai.safe(lambda: ai.voice_emotion(ai.decode_audio_bytes(data))) if len(data) > 1000 else None
    print(f"[timing] Voice emotion: {time.perf_counter() - t0:.1f}s", flush=True)
    return {"emotions": p}


# ======================= dashboard =======================
NEGATIVE = ("sad", "angry", "fearful", "disgusted")


def negativity(e: dict) -> float:
    return sum(e.get(k, 0) for k in NEGATIVE)


@app.get("/api/dashboard")
def dashboard(request: Request, days: int = 7):
    """days = 7 (this week), 30 (month) or 0 (all time)."""
    chats = db.list_chats(uid_of(request), days or None)
    scored = [c for c in chats if c["mix"]]
    overall = db.average([e for c in chats for e in c["timeline"]])

    most_felt = None
    if overall:                                  # ignore neutral: show the strongest real feeling
        k = max((e for e in ai.EMOTIONS if e != "neutral"), key=lambda e: overall[e])
        most_felt = {"emotion": k, "share": overall[k]}

    brightest = None
    if scored:
        b = max(scored, key=lambda c: c["mix"]["happy"])
        brightest = {"id": b["id"], "title": b["title"], "happy": b["mix"]["happy"]}

    moments, compared, lighter = [], 0, 0
    for c in scored:
        if len(c["timeline"]) < 2:
            continue
        compared += 1
        first, last = negativity(c["timeline"][0]), negativity(c["timeline"][-1])
        if last < first:
            lighter += 1
        if abs(first - last) >= 0.15:
            moments.append({
                "kind": "lifted" if last < first else "heavier",
                "chat_id": c["id"], "title": c["title"],
                "from": round(first, 2), "to": round(last, 2),
            })
    moments.sort(key=lambda m: abs(m["from"] - m["to"]), reverse=True)

    # strongest single difficult feeling in each chat ("Sad peak in ...")
    peaks = []
    for c in scored:
        tl, best = c["timeline"], None
        for i, e in enumerate(tl):
            for k in NEGATIVE:
                if e.get(k, 0) >= 0.5 and (best is None or e[k] > best[2]):
                    best = (i, k, e[k])
        if best:
            last = tl[-1]
            peaks.append({"kind": "peak", "chat_id": c["id"], "title": c["title"], "emotion": best[1],
                          "value": round(best[2], 2), "index": best[0] + 1, "of": len(tl),
                          "ended": max(last, key=last.get)})
    peaks.sort(key=lambda m: m["value"], reverse=True)
    moments = moments[:2] + peaks[:2]

    return {
        "kpis": {
            "chats": len(chats),
            "messages_scored": sum(len(c["timeline"]) for c in chats),
            "most_felt": most_felt,
            "brightest": brightest,
            "lighter": {"count": lighter, "of": compared},
        },
        "overall": overall,
        "chats": [{k: c[k] for k in ("id", "title", "agent_name", "updated_at", "mix", "top_emotion")}
                  for c in scored],
        "moments": moments,
    }


# ======================= frontend =======================
app.mount("/static", StaticFiles(directory=FRONTEND), name="static")


@app.get("/")
def index():
    return FileResponse(FRONTEND / "index.html")
