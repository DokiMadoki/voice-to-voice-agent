"""Automated tests for Voice-to-Voice SaaS Support Demo."""

from __future__ import annotations

import os
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app import config
from app.gemini_live import filter_and_sort_live_models
from app.main import app
from app.support_tools import (
    create_support_ticket,
    execute_remediation,
    get_dashboard_snapshot,
    lookup_customer,
    reset_demo_state,
    run_workspace_diagnostics,
    search_knowledge_base,
)


@pytest.fixture(autouse=True)
def clean_state():
    reset_demo_state()
    prev_key = config._runtime_api_key
    prev_env = os.environ.get("GEMINI_API_KEY")
    yield
    reset_demo_state()
    config._runtime_api_key = prev_key
    if prev_env is None:
        os.environ.pop("GEMINI_API_KEY", None)
    else:
        os.environ["GEMINI_API_KEY"] = prev_env


def test_status_and_state_endpoints():
    client = TestClient(app)

    status_res = client.get("/api/status")
    assert status_res.status_code == 200
    status_data = status_res.json()
    assert "models" in status_data and len(status_data["models"]) >= 1
    assert "Aoede" in status_data["voices"]

    state_res = client.get("/api/state")
    assert state_res.status_code == 200
    state_data = state_res.json()
    assert set(state_data["customers"].keys()) == {"ws_acme_prod", "ws_nova_01", "ws_finova_hq"}


def test_static_assets_served():
    client = TestClient(app)
    for path in ["/", "/styles.css", "/app.js", "/audio-worklet.js", "/support-tools.js", "/gemini-direct.js"]:
        res = client.get(path)
        assert res.status_code == 200, f"Expected 200 for {path}, got {res.status_code}"
        assert "no-store" in res.headers.get("cache-control", "")


def test_no_cloudpulse_branding_and_static_modules():
    client = TestClient(app)
    for path in ["/", "/app.js", "/support-tools.js", "/gemini-direct.js", "/api/state"]:
        res = client.get(path)
        assert res.status_code == 200
        assert "cloudpulse" not in res.text.lower()


def test_model_filtering_and_ranking():
    ranked = filter_and_sort_live_models(
        [
            "genie-4",
            "gemini-robotics-er-2-streaming-preview",
            "gemini-3.5-live-translate-preview",
            "gemini-3.5-transcribe-live",
            "gemini-2.5-flash-native-audio-latest",
            "gemini-3.1-flash-live-preview",
            "gemini-3.8-live",
            "gemini-3.8-live-extended-thinking",
        ]
    )
    assert "genie-4" not in ranked
    assert "gemini-robotics-er-2-streaming-preview" not in ranked
    assert "gemini-3.5-live-translate-preview" not in ranked
    assert "gemini-3.5-transcribe-live" not in ranked
    assert ranked[0] == "gemini-3.8-live"
    assert ranked.index("gemini-3.8-live") < ranked.index("gemini-2.5-flash-native-audio-latest")


def test_fuzzy_customer_lookup_and_diagnostics():
    for identifier, expected_ws in [
        ("sarah@acme.io", "ws_acme_prod"),
        ("Acme Corp", "ws_acme_prod"),
        ("Nova Labs", "ws_nova_01"),
        ("finova", "ws_finova_hq"),
    ]:
        res = lookup_customer(identifier)
        assert res["found"] is True
        assert res["workspace_id"] == expected_ws
        assert "issues" in res and "subsystems" in res

    acme = lookup_customer("Acme Corp")
    assert acme["overall_status"] == "DEGRADED"
    assert acme["issue_count"] == 2
    assert {i["subsystem_key"]: i["status"] for i in acme["issues"]} == {
        "sso_okta": "CRITICAL",
        "webhooks": "PAUSED",
    }

    diag = run_workspace_diagnostics("ws_acme_prod")
    assert diag["ok"] is True
    assert diag["overall_status"] == "DEGRADED"
    assert diag["issue_count"] == 2
    subsystems = {issue["subsystem_key"]: issue["status"] for issue in diag["issues"]}
    assert subsystems["sso_okta"] == "CRITICAL"
    assert subsystems["webhooks"] == "PAUSED"


def test_remediations_and_reset():
    client = TestClient(app)

    r1 = execute_remediation("ws_acme_prod", "resync_idp_metadata")
    r2 = execute_remediation("ws_acme_prod", "resume_webhooks")
    assert r1["ok"] is True and r1["new_status"] == "HEALTHY"
    assert r2["ok"] is True and r2["new_status"] == "HEALTHY"

    snapshot = get_dashboard_snapshot()
    acme_subs = snapshot["customers"]["ws_acme_prod"]["subsystems"]
    assert acme_subs["sso_okta"]["status"] == "HEALTHY"
    assert acme_subs["webhooks"]["status"] == "HEALTHY"

    ticket_res = create_support_ticket(
        "ws_acme_prod",
        "Confirm Okta cert rotation",
        "high",
        "Synced IdP metadata and flushed 38 queued webhook events.",
    )
    assert ticket_res["ok"] is True
    ticket_id = ticket_res["ticket"]["ticket_id"]

    state_after = client.get("/api/state").json()
    assert any(t["ticket_id"] == ticket_id for t in state_after["tickets"])

    reset_res = client.post("/api/reset")
    assert reset_res.status_code == 200
    reset_data = reset_res.json()
    assert reset_data["customers"]["ws_acme_prod"]["subsystems"]["sso_okta"]["status"] == "CRITICAL"
    assert reset_data["customers"]["ws_acme_prod"]["subsystems"]["webhooks"]["status"] == "PAUSED"
    assert not any(t["ticket_id"] == ticket_id for t in reset_data["tickets"])


def test_knowledge_base_search():
    kb = search_knowledge_base("429 rate limit")
    assert len(kb["articles"]) >= 1
    assert any("429" in art["title"] for art in kb["articles"])


def test_websocket_missing_key_and_mocked_bridge():
    config._runtime_api_key = ""
    os.environ.pop("GEMINI_API_KEY", None)

    client = TestClient(app)
    with client.websocket_connect("/ws/voice") as ws:
        msg = ws.receive_json()
        assert msg["type"] == "error"
        assert "GEMINI_API_KEY" in msg["message"]

    config.set_api_key("test-dummy-key-1234", save_to_env=False)

    async def fake_bridge(websocket, api_key, model, voice):
        await websocket.send_json({"type": "session_ready", "model": model, "voice": voice})
        await websocket.close()

    with patch("app.main.run_gemini_live_bridge", side_effect=fake_bridge) as mocked:
        with client.websocket_connect("/ws/voice?model=gemini-2.5-flash-native-audio-preview-12-2025&voice=Puck") as ws:
            ready = ws.receive_json()
            assert ready == {
                "type": "session_ready",
                "model": "gemini-2.5-flash-native-audio-preview-12-2025",
                "voice": "Puck",
            }
        mocked.assert_called_once()
