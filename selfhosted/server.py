"""VoxClone Studio — self-hosted voice-cloning server.

Thin HTTP wrapper around Coqui XTTS-v2 so the VoxClone app can clone and
synthesize voices entirely on your own machine: no account, no API key, no
subscription. The TypeScript side (`SelfHostedVoiceProvider`) talks to this
server over plain HTTP.

Contract (see docs/PROVIDERS.md):

    POST   /clone                 multipart: files[] + name  -> { "voice_id": "..." }
    GET    /voices/{voice_id}                                 -> { "status": "ready" }
    POST   /tts/{voice_id}        json: text, language, speed, stability -> WAV bytes
    DELETE /voices/{voice_id}                                 -> 204
    GET    /health                                            -> { "ok": true }

Note on status responses: `GET /voices/{id}` answers HTTP 200 with
{"status": "not_found"} for unknown voices (the app maps that to "failed"),
while `/tts/{id}` and `DELETE` use HTTP 404. Both branches are intentional.

Run (first start downloads the ~1.8 GB model):

    pip install -r requirements.txt
    python server.py                       # http://127.0.0.1:8000
    python server.py --warmup              # preload the model at startup

Requirements: Python 3.10-3.12. CPU works (slow); a GPU with ~4 GB VRAM is
much faster. FFmpeg in PATH enables sample merging + speed control.

License note: XTTS-v2 is released under the Coqui Public Model License, which
allows personal/non-commercial use. Review the license before commercial use.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel

BASE_DIR = Path(__file__).resolve().parent
VOICES_DIR = BASE_DIR / "voices"
INDEX_FILE = VOICES_DIR / "index.json"
MODEL_NAME = os.environ.get("XTTS_MODEL", "tts_models/multilingual/multi-dataset/xtts_v2")
OUTPUT_SAMPLE_RATE = int(os.environ.get("XTTS_SAMPLE_RATE", "44100"))

VOICES_DIR.mkdir(parents=True, exist_ok=True)

# Voice ids are server-generated (`xtts-<12 hex>`); reject anything else so a
# crafted id can never escape VOICES_DIR (path traversal).
VOICE_ID_RE = re.compile(r"^xtts-[0-9a-f]{12}$")

# XTTS supports a fixed set of language codes; map app locales onto them.
XTTS_LANGUAGES = {
    "en", "es", "fr", "de", "it", "pt", "pl", "tr", "ru", "nl",
    "cs", "ar", "zh-cn", "ja", "hu", "ko", "hi",
}

_tts = None
# XTTS is not thread-safe: this lock guards both model loading and every
# synthesis/clone call so concurrent requests serialize safely.
_model_lock = threading.Lock()


def safe_voice_dir(voice_id: str) -> Path:
    """Resolve a voice id to its directory, refusing anything that could
    traverse outside VOICES_DIR (validated against the server-generated id)."""
    if not VOICE_ID_RE.fullmatch(voice_id):
        raise HTTPException(status_code=404, detail="Voice not found on the local model.")
    voice_dir = (VOICES_DIR / voice_id).resolve()
    if not voice_dir.is_relative_to(VOICES_DIR.resolve()):
        raise HTTPException(status_code=404, detail="Voice not found on the local model.")
    return voice_dir


def get_tts():
    """Load the XTTS model lazily (first request pays the download/load cost)."""
    global _tts
    if _tts is not None:
        return _tts
    with _model_lock:
        if _tts is not None:
            return _tts
        from TTS.api import TTS

        t0 = time.time()
        _tts = TTS(model_name=MODEL_NAME).to("cpu")
        print(f"[voxclone] XTTS model loaded in {time.time() - t0:.1f}s", flush=True)
        return _tts


def normalize_language(language: str) -> str:
    """Map an app locale like 'en-US' or 'zh-CN' onto an XTTS language code."""
    if not language:
        return "en"
    code = language.strip().lower()
    if code in XTTS_LANGUAGES:
        return code
    if code.startswith("zh"):
        return "zh-cn"
    base = code.split("-")[0]
    return base if base in XTTS_LANGUAGES else "en"


def load_index() -> dict:
    if INDEX_FILE.exists():
        try:
            return json.loads(INDEX_FILE.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            return {}
    return {}


def save_index(index: dict) -> None:
    INDEX_FILE.write_text(json.dumps(index, indent=2), encoding="utf-8")


def ffmpeg_available() -> bool:
    return shutil.which("ffmpeg") is not None


def run_ffmpeg(args: list[str]) -> bool:
    try:
        subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args],
            check=True,
            timeout=300,
            capture_output=True,
        )
        return True
    except Exception:
        return False


def merge_samples(paths: list[Path], out: Path) -> None:
    """Concatenate sample audio into a single WAV via FFmpeg; fall back to the
    first file when FFmpeg is unavailable (samples are app-normalized WAVs)."""
    if len(paths) == 1:
        shutil.copyfile(paths[0], out)
        return
    if ffmpeg_available():
        inputs = []
        for p in paths:
            inputs += ["-i", str(p)]
        filter_complex = f"concat=n={len(paths)}:v=0:a=1"
        if run_ffmpeg([*inputs, "-filter_complex", filter_complex, "-c:a", "pcm_s16le", str(out)]):
            return
    shutil.copyfile(paths[0], out)


def torch_from_numpy(arr: np.ndarray):
    import torch

    return torch.from_numpy(arr)


def load_latents(voice_dir: Path) -> tuple:
    latents = []
    for f in sorted(voice_dir.glob("latents-*.npy"), key=lambda p: int(p.stem.split("-")[1])):
        latents.append(torch_from_numpy(np.load(f)))
    return tuple(latents)


app = FastAPI(title="VoxClone self-hosted voice server")


class TtsRequest(BaseModel):
    text: str
    language: str = "en"
    speed: float = 1.0
    stability: float = 0.5  # accepted for interface parity; XTTS has no stability knob


@app.get("/health")
def health():
    return {"ok": True}


@app.post("/clone")
async def clone(
    files: list[UploadFile] = File(...),
    name: str = Form(...),
):
    if not files or all(f.filename in (None, "") for f in files):
        raise HTTPException(status_code=400, detail="No audio files provided.")

    voice_id = f"xtts-{uuid.uuid4().hex[:12]}"
    voice_dir = VOICES_DIR / voice_id
    voice_dir.mkdir(parents=True, exist_ok=True)

    saved: list[Path] = []
    for i, f in enumerate(files):
        raw = await f.read()
        if not raw:
            continue
        ext = Path(f.filename or f"sample-{i}").suffix.lower()
        if ext not in {".wav", ".mp3", ".m4a", ".webm", ".ogg", ".flac"}:
            ext = ".wav"
        dest = voice_dir / f"sample-{i}{ext}"
        dest.write_bytes(raw)
        # Normalize everything to WAV so the model can read it regardless of
        # codec; fall back to the original file when FFmpeg is missing.
        if ffmpeg_available() and ext != ".wav":
            wav = voice_dir / f"sample-{i}.wav"
            if run_ffmpeg(["-i", str(dest), "-ar", "44100", "-ac", "1", "-c:a", "pcm_s16le", str(wav)]):
                dest.unlink(missing_ok=True)
                dest = wav
        saved.append(dest)

    if not saved:
        shutil.rmtree(voice_dir, ignore_errors=True)
        raise HTTPException(status_code=400, detail="No readable audio received.")

    merged = voice_dir / "reference.wav"
    merge_samples(saved, merged)

    # Build the speaker embedding once; synthesis then reuses it (fast path).
    t0 = time.time()
    try:
        with _model_lock:
            latents = get_tts().get_conditioning_latents(wav_path=str(merged))
            for i, lat in enumerate(latents):
                np.save(voice_dir / f"latents-{i}.npy", lat.cpu().numpy())
    except Exception as err:  # model still downloading or audio unreadable
        shutil.rmtree(voice_dir, ignore_errors=True)
        raise HTTPException(status_code=502, detail=f"Cloning failed: {str(err)[:200]}") from err
    print(f"[voxclone] cloned '{name}' ({len(saved)} samples) in {time.time() - t0:.1f}s", flush=True)

    index = load_index()
    index[voice_id] = {
        "name": name,
        "created": time.time(),
        "samples": len(saved),
    }
    save_index(index)
    return {"voice_id": voice_id}


@app.get("/voices/{voice_id}")
def voice_status(voice_id: str):
    voice_dir = safe_voice_dir(voice_id)
    if not voice_dir.is_dir() or not (voice_dir / "latents-0.npy").exists():
        return {"status": "not_found", "detail": "Voice not found on the local model."}
    return {"status": "ready", "detail": "Voice available on the local model."}


@app.post("/tts/{voice_id}")
def synthesize(voice_id: str, req: TtsRequest):
    voice_dir = safe_voice_dir(voice_id)
    if not (voice_dir / "latents-0.npy").exists():
        raise HTTPException(status_code=404, detail="Voice not found on the local model.")

    text = (req.text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Text is empty.")
    if len(text) > 5000:
        raise HTTPException(status_code=400, detail="Text too long for the local model.")

    out = voice_dir / "output.wav"
    t0 = time.time()
    try:
        with _model_lock:
            get_tts().tts_to_file(
                text=text,
                latents=load_latents(voice_dir),
                language=normalize_language(req.language),
                file_path=str(out),
                output_sample_rate=OUTPUT_SAMPLE_RATE,
            )
    except HTTPException:
        raise
    except Exception as err:
        raise HTTPException(status_code=502, detail=f"Synthesis failed: {str(err)[:200]}") from err
    print(f"[voxclone] synthesized {len(text)} chars in {time.time() - t0:.1f}s", flush=True)

    if not out.exists() or out.stat().st_size == 0:
        raise HTTPException(status_code=502, detail="Model produced empty audio.")

    # Speed control via FFmpeg atempo (XTTS has no native speed knob).
    speed = max(0.5, min(2.0, req.speed))
    if abs(speed - 1.0) > 0.01 and ffmpeg_available():
        adjusted = voice_dir / "output-adjusted.wav"
        if run_ffmpeg(["-i", str(out), "-filter:a", f"atempo={speed}", "-c:a", "pcm_s16le", str(adjusted)]):
            out = adjusted

    return Response(content=out.read_bytes(), media_type="audio/wav")


@app.delete("/voices/{voice_id}")
def delete_voice(voice_id: str):
    voice_dir = safe_voice_dir(voice_id)
    if voice_dir.is_dir():
        shutil.rmtree(voice_dir, ignore_errors=True)
    index = load_index()
    index.pop(voice_id, None)
    save_index(index)
    return Response(status_code=204)


if __name__ == "__main__":
    import uvicorn

    if "--warmup" in sys.argv:
        print("[voxclone] warming up the model…", flush=True)
        get_tts()

    print("[voxclone] starting at http://127.0.0.1:8000 — first request downloads the model", flush=True)
    uvicorn.run(
        app,
        host=os.environ.get("SELFHOSTED_HOST", "127.0.0.1"),
        port=int(os.environ.get("SELFHOSTED_PORT", "8000")),
    )
