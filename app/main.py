"""FastAPI application serving Voice Support Demo APIs, WebSocket bridge, and static UI."""

from __future__ import annotations

import logging
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from app.config import (
    DEFAULT_VOICE,
    FALLBACK_LIVE_MODELS,
    VOICES,
    get_api_key,
    get_masked_api_key,
    set_api_key,
)
from app.gemini_live import discover_live_models, run_gemini_live_bridge
from app.support_tools import get_dashboard_snapshot, reset_demo_state

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

STATIC_DIR = Path(__file__).resolve().parent.parent / "static"

app = FastAPI(title="Voice-to-Voice Support Demo", version="1.0.0")


@app.middleware("http")
async def add_no_store_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store, max-age=0"
    return response


class SetKeyRequest(BaseModel):
    api_key: str
    save_to_env: bool = True


def _build_status_payload(force_refresh: bool = False) -> dict:
    api_key = get_api_key()
    configured = bool(api_key)
    models = discover_live_models(api_key, force_refresh=force_refresh) if configured else list(FALLBACK_LIVE_MODELS)
    return {
        "configured": configured,
        "masked_key": get_masked_api_key(),
        "models": models,
        "default_model": models[0] if models else FALLBACK_LIVE_MODELS[0],
        "voices": VOICES,
        "default_voice": DEFAULT_VOICE,
    }


@app.get("/api/status")
async def api_status() -> dict:
    """Return API key configuration status, available Live models, and voice options."""
    return _build_status_payload()


@app.post("/api/set-key")
async def api_set_key(payload: SetKeyRequest) -> dict:
    """Configure the free Google AI Studio Gemini API key at runtime."""
    cleaned = payload.api_key.strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="API key cannot be empty.")
    set_api_key(cleaned, save_to_env=payload.save_to_env)
    return _build_status_payload(force_refresh=True)


@app.get("/api/state")
async def api_state() -> dict:
    """Return current CRM, telemetry, ticket, and action log state."""
    return get_dashboard_snapshot()


@app.post("/api/reset")
async def api_reset() -> dict:
    """Reset all demo workspaces, tickets, and logs to initial issues."""
    return reset_demo_state()


@app.websocket("/ws/voice")
async def ws_voice(
    websocket: WebSocket,
    model: str | None = Query(default=None),
    voice: str = Query(default=DEFAULT_VOICE),
) -> None:
    """Bidirectional WebSocket endpoint streaming raw PCM audio and control JSON."""
    await websocket.accept()
    api_key = get_api_key()
    if not api_key:
        await websocket.send_json(
            {"type": "error", "message": "GEMINI_API_KEY not configured. Click 'API Key Setup' to add your free Google AI Studio key."}
        )
        await websocket.close(code=1008)
        return

    selected_voice = voice if voice in VOICES else DEFAULT_VOICE
    selected_model = model or discover_live_models(api_key)[0]

    try:
        await run_gemini_live_bridge(
            websocket=websocket,
            api_key=api_key,
            model=selected_model,
            voice=selected_voice,
        )
    except WebSocketDisconnect:
        logger.info("Client WebSocket disconnected.")
    except Exception as exc:
        logger.exception("Gemini Live session error: %s", exc)
        try:
            await websocket.send_json({"type": "error", "message": f"Live session error: {exc}"})
            await websocket.close(code=1011)
        except Exception:
            pass


if STATIC_DIR.exists():
    app.mount("/", StaticFiles(directory=str(STATIC_DIR), html=True), name="static")
