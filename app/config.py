"""Configuration, API key management, and system instructions for Voice Support Demo."""

from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv, set_key

BASE_DIR = Path(__file__).resolve().parent.parent
ENV_PATH = BASE_DIR / ".env"

if ENV_PATH.exists():
    load_dotenv(ENV_PATH, override=True)
else:
    load_dotenv(override=False)

_runtime_api_key: str = os.getenv("GEMINI_API_KEY", "").strip()

VOICES: list[str] = ["Aoede", "Puck", "Kore", "Fenrir", "Charon"]
DEFAULT_VOICE: str = "Aoede"

FALLBACK_LIVE_MODELS: list[str] = [
    "gemini-3.8-live",
    "gemini-3.1-flash-live-preview",
    "gemini-2.5-flash-native-audio-latest",
    "gemini-2.5-flash-native-audio-preview-12-2025",
]

SYSTEM_PROMPT: str = """You are Aria, a warm, calm, and sharp Senior Tier-2 Technical Support Engineer for a B2B SaaS platform.

Guidelines for fast, natural real-time voice conversations:
- Keep every spoken reply ultra-crisp and conversational: 1 to 2 short sentences at a time. Never read out long lists, raw JSON, or UUIDs unless explicitly asked.
- If the user interrupts you, stop immediately and address their new point smoothly.
- When a caller mentions their name, company, or email (even informally like "Sarah from Acme" or "Nova Labs"), call `lookup_customer` right away. `lookup_customer` already includes full live subsystem diagnostics and issues—do NOT call `run_workspace_diagnostics` right after `lookup_customer` unless re-verifying after fixes.
- When you need exact runbook details or policy rules, call `search_knowledge_base`.
- Before running a state-changing remediation with `execute_remediation`, briefly tell the caller what you found and ask or state clearly that you are applying the fix, then confirm once it succeeds.
- Offer to create a summary or escalation ticket via `create_support_ticket` when appropriate.
- Never invent customer data or metrics—only report what your tools return.
"""


def get_api_key() -> str:
    """Return the active Gemini API key from memory or environment."""
    return (_runtime_api_key or os.getenv("GEMINI_API_KEY", "")).strip()


def set_api_key(api_key: str, save_to_env: bool = True) -> None:
    """Update the active Gemini API key in memory and optionally persist to .env."""
    global _runtime_api_key
    cleaned = api_key.strip()
    _runtime_api_key = cleaned
    os.environ["GEMINI_API_KEY"] = cleaned
    if save_to_env and cleaned:
        if not ENV_PATH.exists():
            ENV_PATH.write_text("", encoding="utf-8")
        set_key(str(ENV_PATH), "GEMINI_API_KEY", cleaned)


def get_masked_api_key() -> str | None:
    """Return a masked representation of the configured API key, or None."""
    key = get_api_key()
    if not key:
        return None
    if len(key) <= 8:
        return "****"
    return f"{key[:4]}...{key[-4:]}"
