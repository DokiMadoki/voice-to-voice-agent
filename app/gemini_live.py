"""Gemini Live API model discovery and bidirectional WebSocket relay."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect
from google import genai
from google.genai import types

from app.config import DEFAULT_VOICE, FALLBACK_LIVE_MODELS, SYSTEM_PROMPT
from app.support_tools import TOOL_DECLARATIONS, execute_tool, get_dashboard_snapshot

logger = logging.getLogger(__name__)

_model_cache: dict[str, tuple[float, list[str]]] = {}
_CACHE_TTL_SECONDS = 300.0


_EXCLUDED_MODEL_TOKENS = ("genie", "robotics", "translate", "transcribe")


def _model_sort_key(name: str) -> tuple[int, str]:
    lower = name.lower()
    if lower == "gemini-3.8-live":
        return (0, lower)
    if "3.1-flash-live" in lower or ("live" in lower and "thinking" not in lower and "2.0" not in lower):
        return (1, lower)
    if "native-audio" in lower and "latest" in lower:
        return (2, lower)
    if "native-audio" in lower:
        return (3, lower)
    return (4, lower)


def filter_and_sort_live_models(names: list[str]) -> list[str]:
    """Filter out non-conversational streaming models and rank lowest-latency first."""
    filtered = [
        n for n in names
        if n and not any(tok in n.lower() for tok in _EXCLUDED_MODEL_TOKENS)
    ]
    return sorted(set(filtered), key=_model_sort_key)


def discover_live_models(api_key: str, force_refresh: bool = False) -> list[str]:
    """List models supporting bidiGenerateContent on the configured API key."""
    if not api_key:
        return list(FALLBACK_LIVE_MODELS)

    now = time.monotonic()
    cached = _model_cache.get(api_key)
    if not force_refresh and cached and (now - cached[0]) < _CACHE_TTL_SECONDS:
        return list(cached[1])

    try:
        client = genai.Client(api_key=api_key, http_options={"api_version": "v1beta"})
        raw_names: list[str] = []
        for model in client.models.list():
            actions = getattr(model, "supported_actions", None) or []
            if "bidiGenerateContent" in actions:
                clean_name = (model.name or "").removeprefix("models/")
                if clean_name:
                    raw_names.append(clean_name)

        discovered = filter_and_sort_live_models(raw_names)
        if discovered:
            _model_cache[api_key] = (now, discovered)
            return list(discovered)
    except Exception as exc:
        logger.warning("Could not list Gemini Live models dynamically: %s", exc)

    return list(FALLBACK_LIVE_MODELS)


async def _send_json(websocket: WebSocket, payload: dict[str, Any]) -> None:
    await websocket.send_text(json.dumps(payload))


async def run_gemini_live_bridge(
    websocket: WebSocket,
    api_key: str,
    model: str,
    voice: str = DEFAULT_VOICE,
) -> None:
    """Bridge browser audio/text WebSocket frames with a Gemini Live API session."""
    client = genai.Client(api_key=api_key, http_options={"api_version": "v1beta"})

    config_kwargs: dict[str, Any] = dict(
        response_modalities=[types.Modality.AUDIO],
        input_audio_transcription=types.AudioTranscriptionConfig(),
        output_audio_transcription=types.AudioTranscriptionConfig(),
        speech_config=types.SpeechConfig(
            voice_config=types.VoiceConfig(
                prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=voice)
            )
        ),
        realtime_input_config=types.RealtimeInputConfig(
            automatic_activity_detection=types.AutomaticActivityDetection(
                disabled=False,
                start_of_speech_sensitivity=types.StartSensitivity.START_SENSITIVITY_HIGH,
                end_of_speech_sensitivity=types.EndSensitivity.END_SENSITIVITY_HIGH,
                prefix_padding_ms=20,
                silence_duration_ms=250,
            )
        ),
        system_instruction=types.Content(parts=[types.Part(text=SYSTEM_PROMPT)]),
        tools=TOOL_DECLARATIONS,
    )
    if "2.5" in model.lower() and "native-audio" in model.lower():
        config_kwargs["thinking_config"] = types.ThinkingConfig(thinking_budget=0)

    config = types.LiveConnectConfig(**config_kwargs)

    async with client.aio.live.connect(model=model, config=config) as session:
        await _send_json(websocket, {"type": "session_ready", "model": model, "voice": voice})

        # Trigger a natural initial greeting from Aria as soon as the call connects.
        await session.send_realtime_input(
            text=(
                "[System: Call connected. Greet the caller warmly in one brief sentence "
                "as Aria from Technical Support and ask how you can help.]"
            )
        )

        audio_queue: asyncio.Queue[bytes] = asyncio.Queue(maxsize=64)

        async def browser_to_gemini() -> None:
            try:
                while True:
                    message = await websocket.receive()
                    msg_type = message.get("type")
                    if msg_type == "websocket.disconnect":
                        break

                    raw_audio = message.get("bytes")
                    if raw_audio:
                        if audio_queue.full():
                            try:
                                audio_queue.get_nowait()
                            except asyncio.QueueEmpty:
                                pass
                        audio_queue.put_nowait(raw_audio)
                        continue

                    raw_text = message.get("text")
                    if raw_text:
                        data = json.loads(raw_text)
                        event_type = data.get("type")
                        if event_type == "text" and data.get("text"):
                            await session.send_realtime_input(text=str(data["text"]))
                        elif event_type == "audio_stream_end":
                            await session.send_realtime_input(audio_stream_end=True)
            except WebSocketDisconnect:
                return

        async def audio_flusher() -> None:
            while True:
                first = await audio_queue.get()
                chunks = [first]
                while not audio_queue.empty() and len(chunks) < 8:
                    try:
                        chunks.append(audio_queue.get_nowait())
                    except asyncio.QueueEmpty:
                        break
                merged = b"".join(chunks)
                await session.send_realtime_input(
                    audio={"data": merged, "mime_type": "audio/pcm;rate=16000"}
                )

        async def gemini_to_browser() -> None:
            while True:
                async for response in session.receive():
                    server_content = getattr(response, "server_content", None)
                    if server_content is not None:
                        if getattr(server_content, "interrupted", False):
                            await _send_json(websocket, {"type": "interrupted"})

                        model_turn = getattr(server_content, "model_turn", None)
                        if model_turn and getattr(model_turn, "parts", None):
                            for part in model_turn.parts:
                                inline_data = getattr(part, "inline_data", None)
                                if inline_data and getattr(inline_data, "data", None):
                                    await websocket.send_bytes(inline_data.data)

                        input_tx = getattr(server_content, "input_transcription", None)
                        if input_tx and getattr(input_tx, "text", None):
                            await _send_json(
                                websocket,
                                {"type": "transcript", "role": "user", "text": input_tx.text},
                            )

                        output_tx = getattr(server_content, "output_transcription", None)
                        if output_tx and getattr(output_tx, "text", None):
                            await _send_json(
                                websocket,
                                {"type": "transcript", "role": "agent", "text": output_tx.text},
                            )

                        if getattr(server_content, "turn_complete", False):
                            await _send_json(websocket, {"type": "turn_complete"})

                    tool_call = getattr(response, "tool_call", None)
                    if tool_call and getattr(tool_call, "function_calls", None):
                        func_responses: list[types.FunctionResponse] = []
                        for fc in tool_call.function_calls:
                            fc_name = fc.name
                            fc_args = dict(fc.args or {})
                            fc_id = fc.id

                            await _send_json(
                                websocket,
                                {
                                    "type": "tool_start",
                                    "id": fc_id,
                                    "name": fc_name,
                                    "args": fc_args,
                                },
                            )
                            t0 = time.perf_counter()
                            result = execute_tool(fc_name, fc_args)
                            elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)

                            await _send_json(
                                websocket,
                                {
                                    "type": "tool_end",
                                    "id": fc_id,
                                    "name": fc_name,
                                    "args": fc_args,
                                    "result": result,
                                    "duration_ms": elapsed_ms,
                                    "dashboard": get_dashboard_snapshot(),
                                },
                            )
                            func_responses.append(
                                types.FunctionResponse(
                                    id=fc_id,
                                    name=fc_name,
                                    response={"result": result},
                                )
                            )

                        await session.send_tool_response(function_responses=func_responses)

        tasks = [
            asyncio.create_task(browser_to_gemini()),
            asyncio.create_task(audio_flusher()),
            asyncio.create_task(gemini_to_browser()),
        ]
        done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
        for task in done:
            exc = task.exception()
            if exc and not isinstance(exc, (WebSocketDisconnect, asyncio.CancelledError)):
                raise exc
