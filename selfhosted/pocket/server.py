"""Pocket TTS service — VoxClone's fast/CPU voice engine.

A thin HTTP wrapper around the locally installed Kyutai pocket-tts package.
It mirrors the parts of the Chatterbox server API surface VoxClone uses
(`/health`, `/voices`, `/v1/audio/speech`) so the provider adapter pattern
stays uniform.

Key difference from pocket-tts's built-in `pocket-tts serve`:
  The stock server re-conditions the reference WAV on every request
  (~2 s overhead each generation). This service instead caches a
  .safetensors voice embedding per voice id (0.18 s reload), which is
  exactly the reusable-embedding path the installed pocket-tts exposes
  (get_state_for_audio_prompt / export_model_state).

Endpoints:
  GET  /health                      -> { ok, model_loaded, model_type }
  GET  /info                        -> { model_type, sample_rate, device, voices }
  POST /voices                      multipart: files[] + name -> { voice_id }
                                    (builds + caches a .safetensors embedding)
  GET  /voices/{id}                 -> { status, detail }
  DELETE /voices/{id}               -> 204 (removes the cached embedding only)
  POST /v1/audio/speech             json: model, input, voice, response_format,
                                    speed -> WAV bytes (24 kHz mono 16-bit PCM)

All state is local: voice embeddings live under POCKET_VOICES_DIR, the model
under the default HF cache. Nothing is uploaded anywhere.

Run: python server.py --port 8010
"""

from __future__ import annotations

import argparse
import hashlib
import io
import os
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import JSONResponse, Response

# ---------------------------------------------------------------------------
# Model management (single global instance, loaded lazily on first use)
# ---------------------------------------------------------------------------

_tts_model: Any = None
_model_lock = threading.Lock()
_model_loaded_at: float | None = None


def get_model() -> Any:
    """Load the Pocket TTS model once, on demand (thread-safe)."""
    global _tts_model, _model_loaded_at
    if _tts_model is None:
        with _model_lock:
            if _tts_model is None:
                from pocket_tts import TTSModel

                t0 = time.perf_counter()
                _tts_model = TTSModel.load_model()
                _model_loaded_at = time.perf_counter() - t0
                print(f"[pocket] model loaded in {_model_loaded_at:.1f}s "
                      f"(sample_rate={_tts_model.sample_rate}, device={_tts_model.device})",
                      flush=True)
    return _tts_model


def is_model_loaded() -> bool:
    return _tts_model is not None


# ---------------------------------------------------------------------------
# Voice embedding cache
# ---------------------------------------------------------------------------

VOICES_DIR = Path(os.environ.get("POCKET_VOICES_DIR", str(Path(__file__).parent / "voices")))
VOICES_DIR.mkdir(parents=True, exist_ok=True)


def _voice_dir(voice_id: str) -> Path:
    """Resolve a voice id to its directory, rejecting path traversal."""
    safe = "".join(c if c.isalnum() or c in "-_" else "_" for c in voice_id)
    if not safe or safe.startswith("."):
        raise HTTPException(status_code=400, detail="Invalid voice id")
    p = (VOICES_DIR / safe).resolve()
    if VOICES_DIR.resolve() not in p.parents:
        raise HTTPException(status_code=400, detail="Invalid voice id")
    return p


def _embedding_path(voice_id: str) -> Path:
    return _voice_dir(voice_id) / "voice.safetensors"


def _meta_path(voice_id: str) -> Path:
    return _voice_dir(voice_id) / "meta.json"


def list_voice_ids() -> list[str]:
    """All voice ids that have a cached embedding."""
    out = []
    if VOICES_DIR.exists():
        for d in sorted(VOICES_DIR.iterdir()):
            if d.is_dir() and (d / "voice.safetensors").exists():
                out.append(d.name)
    return out


def get_cached_state(voice_id: str) -> dict:
    """Load a voice embedding as a live model state (fast path)."""
    model = get_model()
    emb = _embedding_path(voice_id)
    if not emb.exists():
        raise HTTPException(status_code=404, detail=f"Voice '{voice_id}' not found")
    return model.get_state_for_audio_prompt(str(emb))


def build_voice_embedding(voice_id: str, wav_bytes: bytes, filename: str) -> dict:
    """Condition the model on a reference WAV and cache the embedding."""
    model = get_model()
    suffix = Path(filename or "ref.wav").suffix or ".wav"
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tf:
        tf.write(wav_bytes)
        tmp = tf.name
    try:
        state = model.get_state_for_audio_prompt(Path(tmp), truncate=True)
    finally:
        try:
            os.unlink(tmp)
        except OSError:
            pass

    from pocket_tts.models.tts_model import export_model_state

    vdir = _voice_dir(voice_id)
    vdir.mkdir(parents=True, exist_ok=True)
    emb = _embedding_path(voice_id)
    export_model_state(state, str(emb))

    # Small metadata file (hash + timestamp) for integrity checks.
    import json

    meta = {
        "sha256": hashlib.sha256(wav_bytes).hexdigest(),
        "bytes": len(wav_bytes),
        "filename": filename,
        "createdAt": time.time(),
    }
    _meta_path(voice_id).write_text(json.dumps(meta), encoding="utf-8")
    return meta


def delete_voice_embedding(voice_id: str) -> bool:
    emb = _embedding_path(voice_id)
    if emb.exists():
        emb.unlink()
        meta = _meta_path(voice_id)
        if meta.exists():
            meta.unlink()
        vdir = _voice_dir(voice_id)
        try:
            vdir.rmdir()
        except OSError:
            pass
        return True
    return False


# ---------------------------------------------------------------------------
# Generation
# ---------------------------------------------------------------------------

def generate_wav_bytes(voice_id: str, text: str) -> tuple[bytes, int, float]:
    """Generate speech from a cached voice embedding.

    Returns (wav_bytes, sample_rate, generation_seconds).
    Output is 24 kHz mono 16-bit PCM WAV — the same container Chatterbox
    produces — so downstream assembly needs no extra transcoding. Pocket's
    native output is float32; converting here keeps every consumer simple.
    """
    import numpy as np
    import scipy.io.wavfile

    model = get_model()
    state = get_cached_state(voice_id)
    t0 = time.perf_counter()
    audio = model.generate_audio(state, text)
    gen_seconds = time.perf_counter() - t0
    sample_rate = int(model.sample_rate)

    arr = audio.squeeze(0).detach().cpu().numpy().astype(np.float32)
    peak = float(np.abs(arr).max()) if arr.size else 0.0
    if peak > 1.0:
        arr = arr / peak * 0.98
    pcm16 = (np.clip(arr, -1.0, 1.0) * 32767.0).astype(np.int16)
    buf = io.BytesIO()
    scipy.io.wavfile.write(buf, sample_rate, pcm16)
    return buf.getvalue(), sample_rate, gen_seconds


# ---------------------------------------------------------------------------
# HTTP API
# ---------------------------------------------------------------------------

app = FastAPI(title="VoxClone Pocket TTS", version="1.0.0", docs_url=None, redoc_url=None)


@app.get("/health")
def health():
    return {
        "ok": True,
        "model_loaded": is_model_loaded(),
        "model_type": "pocket-tts (Kyutai)",
        "sample_rate": _tts_model.sample_rate if _tts_model else 24000,
        "voices": len(list_voice_ids()),
    }


@app.get("/info")
def info():
    m = _tts_model
    return {
        "model_type": "pocket-tts (Kyutai)",
        "sample_rate": m.sample_rate if m else 24000,
        "device": str(m.device) if m else "cpu (lazy load)",
        "voices": list_voice_ids(),
        "load_seconds": _model_loaded_at,
    }


@app.post("/voices")
async def create_voice(files: list[UploadFile] = File(...), name: str = Form(...)):
    """Register a voice from reference audio. The FIRST file conditions the
    model (Pocket clones from a single reference); the embedding is cached
    under the returned voice_id."""
    if not files:
        raise HTTPException(status_code=400, detail="No reference audio provided")

    # Deterministic voice id from the name so re-uploading the same voice
    # replaces (not orphans) the embedding — mirrors Chatterbox behavior.
    voice_id = "pocket-" + hashlib.sha1(name.encode("utf-8")).hexdigest()[:16]

    first = files[0]
    content = await first.read()
    if not content:
        raise HTTPException(status_code=400, detail="Reference audio is empty")
    try:
        meta = build_voice_embedding(voice_id, content, first.filename or "ref.wav")
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"Voice conditioning failed: {exc}") from exc

    return {"voice_id": voice_id, "status": "ready",
            "detail": f"Embedding cached from {meta['bytes']} bytes of reference audio."}


@app.get("/voices/{voice_id}")
def voice_status(voice_id: str):
    if _embedding_path(voice_id).exists():
        return {"status": "ready", "detail": "Embedding cached locally."}
    raise HTTPException(status_code=404, detail="Voice not found")


@app.delete("/voices/{voice_id}")
def voice_delete(voice_id: str):
    if delete_voice_embedding(voice_id):
        return Response(status_code=204)
    return Response(status_code=204)  # idempotent


@app.post("/v1/audio/speech")
async def speech(
    input: str = Form(...),
    voice: str = Form(...),
    model: str = Form("pocket"),
    response_format: str = Form("wav"),
    speed: float = Form(1.0),
):
    """OpenAI-style generation endpoint. Voice must be a previously
    registered Pocket voice id. Output: 24 kHz mono 16-bit PCM WAV.

    Note: Pocket has no native speed control; `speed` is accepted for API
    compatibility and ignored (VoxClone applies speed/pitch via FFmpeg
    post-processing, as it already does for pitch)."""
    if not input.strip():
        raise HTTPException(status_code=400, detail="Text cannot be empty")
    if response_format != "wav":
        raise HTTPException(status_code=400, detail="Only wav output is supported")
    if not (0.5 <= speed <= 2.0):
        raise HTTPException(status_code=400, detail="speed must be between 0.5 and 2.0")

    try:
        wav, _rate, _gen_s = generate_wav_bytes(voice, input)
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"Generation failed: {exc}") from exc

    return Response(content=wav, media_type="audio/wav",
                    headers={"X-Generation-Seconds": f"{_gen_s:.3f}"})


@app.exception_handler(Exception)
async def unhandled(request, exc):  # pragma: no cover
    return JSONResponse(status_code=500, content={"detail": f"Internal error: {exc}"})


def main() -> None:
    parser = argparse.ArgumentParser(description="VoxClone Pocket TTS server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=int(os.environ.get("POCKET_PORT", "8010")))
    parser.add_argument("--preload", action="store_true", help="Load the model at startup")
    args = parser.parse_args()

    if args.preload:
        get_model()

    import uvicorn

    print(f"[pocket] starting on {args.host}:{args.port} (voices: {VOICES_DIR})", flush=True)
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
