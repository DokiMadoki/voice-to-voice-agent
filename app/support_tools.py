"""SaaS troubleshooting mock backend, tools, and knowledge base."""

from __future__ import annotations

import copy
import re
from datetime import datetime, timezone
from typing import Any

from google.genai import types


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%H:%M:%S UTC")


_SEED_CUSTOMERS: dict[str, dict[str, Any]] = {
    "ws_acme_prod": {
        "workspace_id": "ws_acme_prod",
        "company": "Acme Corp",
        "contact_name": "Sarah Jenkins",
        "role": "VP of Engineering",
        "email": "sarah@acme.io",
        "plan": "Enterprise",
        "region": "us-east-1",
        "mrr": "$4,800/mo",
        "subsystems": {
            "sso_okta": {
                "name": "Okta SSO / SAML",
                "status": "CRITICAL",
                "error_code": "ERR_SAML_CERT_EXPIRED",
                "summary": "SAML X.509 signing certificate expired 4 hours ago, blocking team logins.",
                "recommended_action": "resync_idp_metadata",
            },
            "webhooks": {
                "name": "Outbound Webhooks",
                "status": "PAUSED",
                "error_code": "ERR_WEBHOOK_401_AUTOPAUSE",
                "summary": "Slack/PagerDuty webhook queue auto-paused after 5 consecutive 401 Unauthorized responses (38 queued events).",
                "recommended_action": "resume_webhooks",
            },
            "api_gateway": {
                "name": "API Gateway",
                "status": "HEALTHY",
                "error_code": None,
                "summary": "1,420 / 50,000 req/min (normal latency 42ms).",
                "recommended_action": None,
            },
            "data_sync": {
                "name": "Data Sync",
                "status": "HEALTHY",
                "error_code": None,
                "summary": "Warehouse replication synced 2 mins ago.",
                "recommended_action": None,
            },
        },
    },
    "ws_nova_01": {
        "workspace_id": "ws_nova_01",
        "company": "Nova Labs",
        "contact_name": "Marcus Vance",
        "role": "Lead Developer",
        "email": "dev@nova-labs.co",
        "plan": "Growth",
        "region": "us-west-2",
        "mrr": "$1,250/mo",
        "subsystems": {
            "api_gateway": {
                "name": "API Gateway",
                "status": "WARNING",
                "error_code": "HTTP_429_RATE_LIMITED",
                "summary": "Hitting 10,000 / 10,000 req/min Growth burst cap (HTTP 429 Too Many Requests) from retry storm on worker IP 54.210.18.92.",
                "recommended_action": "grant_temp_rate_boost",
            },
            "job_queue": {
                "name": "Ingestion Job Queue",
                "status": "DEGRADED",
                "error_code": "ERR_JOB_RETRY_LOOP",
                "summary": "412 stuck ingestion jobs trapped in exponential retry loop.",
                "recommended_action": "clear_stuck_jobs",
            },
            "sso_okta": {
                "name": "Okta SSO / SAML",
                "status": "HEALTHY",
                "error_code": None,
                "summary": "SSO logins operating normally.",
                "recommended_action": None,
            },
            "webhooks": {
                "name": "Outbound Webhooks",
                "status": "HEALTHY",
                "error_code": None,
                "summary": "99.98% delivery rate over last 24h.",
                "recommended_action": None,
            },
        },
    },
    "ws_finova_hq": {
        "workspace_id": "ws_finova_hq",
        "company": "Finova",
        "contact_name": "Alex Rivera",
        "role": "Head of Data",
        "email": "alex@finova.io",
        "plan": "Enterprise",
        "region": "eu-central-1",
        "mrr": "$6,200/mo",
        "subsystems": {
            "data_sync": {
                "name": "Snowflake EU Connector",
                "status": "CRITICAL",
                "error_code": "ERR_SCHEMA_DRIFT",
                "summary": "EU Snowflake connector stalled for 2h: column 'customer_tier' changed from VARCHAR to INT.",
                "recommended_action": "refresh_connector_schema",
            },
            "billing_status": {
                "name": "Billing & Invoicing",
                "status": "PAST_DUE_RETRY",
                "error_code": "INV_8841_RETRY",
                "summary": "Monthly invoice #INV-8841 card auto-retry pending (within 7-day grace window, service unaffected).",
                "recommended_action": "create_support_ticket",
            },
            "sso_okta": {
                "name": "Okta SSO / SAML",
                "status": "HEALTHY",
                "error_code": None,
                "summary": "SAML assertion checks passing.",
                "recommended_action": None,
            },
            "webhooks": {
                "name": "Outbound Webhooks",
                "status": "HEALTHY",
                "error_code": None,
                "summary": "All endpoints returning 200 OK.",
                "recommended_action": None,
            },
        },
    },
}

_SEED_TICKETS: list[dict[str, Any]] = [
    {
        "ticket_id": "TKT-1000",
        "workspace_id": "ws_finova_hq",
        "company": "Finova",
        "subject": "Auto-alert: Invoice #INV-8841 payment retry scheduled",
        "priority": "low",
        "status": "open",
        "summary": "Automated billing notice; 7-day Enterprise grace period active.",
        "created_at": "09:15:00 UTC",
    }
]

_KNOWLEDGE_BASE: list[dict[str, Any]] = [
    {
        "id": "KB-101",
        "title": "Okta SAML Certificate Expiration (ERR_SAML_CERT_EXPIRED)",
        "tags": ["sso", "okta", "saml", "certificate", "login", "expired", "acme"],
        "steps": (
            "When an IdP rotates or expires its X.509 signing certificate, the platform rejects SAML assertions. "
            "Verify workspace plan allows automated IdP metadata fetch, then run `resync_idp_metadata` to pull "
            "the latest Okta metadata XML and restore SSO logins immediately without user re-provisioning."
        ),
    },
    {
        "id": "KB-102",
        "title": "Outbound Webhook Auto-Pause Recovery",
        "tags": ["webhook", "webhooks", "slack", "pagerduty", "401", "paused", "queue"],
        "steps": (
            "The system pauses outbound webhook delivery after 5 consecutive 401/403 responses to protect queues. "
            "Once the customer confirms their endpoint token or bot secret is valid, run `resume_webhooks` to "
            "unpause delivery and flush all queued events in FIFO order."
        ),
    },
    {
        "id": "KB-103",
        "title": "API Gateway HTTP 429 Burst Limits & Retry Storms",
        "tags": ["429", "rate", "limit", "throttled", "burst", "api", "gateway", "retry"],
        "steps": (
            "Growth workspaces default to 10,000 req/min. Client retry loops without exponential backoff amplify "
            "429 errors. Advise the developer to add jittered exponential backoff on worker jobs, clear backed-up "
            "jobs (`clear_stuck_jobs`), and optionally apply `grant_temp_rate_boost` (25,000 req/min for 24h)."
        ),
    },
    {
        "id": "KB-104",
        "title": "Stuck Ingestion Job Queues (ERR_JOB_RETRY_LOOP)",
        "tags": ["job", "jobs", "queue", "stuck", "ingestion", "degraded", "retry"],
        "steps": (
            "Poison-pill payloads or upstream throttling can trap ingestion workers in a retry loop. "
            "Run `clear_stuck_jobs` to move deadlocked tasks to the dead-letter buffer and reset queue throughput."
        ),
    },
    {
        "id": "KB-105",
        "title": "Snowflake Connector Schema Drift (ERR_SCHEMA_DRIFT)",
        "tags": ["snowflake", "schema", "drift", "data", "sync", "connector", "varchar", "int"],
        "steps": (
            "When an upstream table alters a column data type (such as customer_tier VARCHAR -> INT), the EU/US "
            "connector halts to avoid corrupting downstream metrics. Run `refresh_connector_schema` to re-introspect "
            "types and resume incremental sync. Escalate with a high-priority ticket if historical backfill is needed."
        ),
    },
    {
        "id": "KB-106",
        "title": "Enterprise Billing Grace Periods & Past-Due Retries",
        "tags": ["billing", "invoice", "past_due", "card", "payment", "grace"],
        "steps": (
            "Enterprise and Growth workspaces receive an automatic 7-day grace period during card auto-retries. "
            "Workspace APIs and connectors are never suspended during `PAST_DUE_RETRY`."
        ),
    },
]

_REMEDIATION_SPEC: dict[str, dict[str, str]] = {
    "resync_idp_metadata": {
        "subsystem": "sso_okta",
        "summary": "Synced Okta IdP metadata XML and activated new X.509 signing certificate. Team SSO logins restored.",
        "message": "IdP metadata resynced and SAML certificate rotated.",
    },
    "resume_webhooks": {
        "subsystem": "webhooks",
        "summary": "Outbound Slack/PagerDuty webhooks active; 38 queued events flushed with 200 OK.",
        "message": "Webhook delivery resumed and 38 queued events flushed.",
    },
    "clear_stuck_jobs": {
        "subsystem": "job_queue",
        "summary": "Cleared 412 deadlocked ingestion jobs to DLQ; worker queue depth is now 0.",
        "message": "Cleared 412 stuck ingestion jobs and restored worker throughput.",
    },
    "grant_temp_rate_boost": {
        "subsystem": "api_gateway",
        "summary": "Temporary 24h burst boost active: 25,000 req/min capacity enabled (current traffic ~3,800 req/min).",
        "message": "Applied 24-hour burst limit increase to 25,000 req/min.",
    },
    "refresh_connector_schema": {
        "subsystem": "data_sync",
        "summary": "Re-mapped Snowflake column 'customer_tier' schema and resumed EU incremental sync.",
        "message": "Refreshed Snowflake connector schema and resumed data sync.",
    },
}

_STATE: dict[str, Any] = {}


def reset_demo_state() -> dict[str, Any]:
    """Restore all customer workspaces, tickets, and logs to initial seeded state."""
    _STATE["active_workspace_id"] = "ws_acme_prod"
    _STATE["customers"] = copy.deepcopy(_SEED_CUSTOMERS)
    _STATE["tickets"] = copy.deepcopy(_SEED_TICKETS)
    _STATE["ticket_seq"] = 1001
    _STATE["action_log"] = [
        {
            "timestamp": _now_iso(),
            "tool": "system_init",
            "workspace_id": "ws_acme_prod",
            "summary": "Tier-2 telemetry synced (3 workspaces monitored).",
        }
    ]
    return get_dashboard_snapshot()


def _ensure_state() -> None:
    if not _STATE:
        reset_demo_state()


def get_dashboard_snapshot() -> dict[str, Any]:
    """Return a JSON-serializable snapshot of the live support dashboard."""
    _ensure_state()
    return {
        "active_workspace_id": _STATE["active_workspace_id"],
        "customers": copy.deepcopy(_STATE["customers"]),
        "tickets": copy.deepcopy(_STATE["tickets"]),
        "action_log": copy.deepcopy(_STATE["action_log"][:25]),
    }


def _normalize_text(text: str) -> str:
    cleaned = text.lower().strip()
    cleaned = cleaned.replace(" at ", "@").replace(" dot ", ".")
    return re.sub(r"[^a-z0-9@._\- ]+", "", cleaned)


def _resolve_workspace(identifier: str) -> dict[str, Any] | None:
    _ensure_state()
    norm = _normalize_text(identifier)
    if not norm:
        return None
    compact = norm.replace(" ", "")
    customers = _STATE["customers"]

    if identifier in customers:
        return customers[identifier]

    def _ws_fields(ws: dict[str, Any]) -> list[str]:
        return [
            _normalize_text(ws["workspace_id"]),
            _normalize_text(ws["email"]),
            _normalize_text(ws["company"]),
            _normalize_text(ws["contact_name"]),
            _normalize_text(ws["email"].split("@")[0]),
            _normalize_text(ws["company"].split()[0]),
        ]

    # Pass 1: exact field match
    for ws in customers.values():
        for f_norm in _ws_fields(ws):
            if f_norm == norm or f_norm.replace(" ", "") == compact:
                return ws

    # Pass 2: whole-word match inside spoken phrase (e.g. "Alex from Finova")
    for ws in customers.values():
        for f_norm in _ws_fields(ws):
            if f_norm and (re.search(rf"\b{re.escape(f_norm)}\b", norm) or norm in f_norm):
                return ws

    # Pass 3: loose substring match
    for ws in customers.values():
        for f_norm in _ws_fields(ws):
            if f_norm and (f_norm in norm or f_norm.replace(" ", "") in compact):
                return ws
    return None


def _append_log(tool: str, workspace_id: str | None, summary: str) -> None:
    _STATE["action_log"].insert(
        0,
        {
            "timestamp": _now_iso(),
            "tool": tool,
            "workspace_id": workspace_id or "-",
            "summary": summary,
        },
    )


def _collect_workspace_issues(ws: dict[str, Any]) -> list[dict[str, Any]]:
    issues = []
    for key, sub in ws["subsystems"].items():
        if sub["status"] != "HEALTHY":
            issues.append(
                {
                    "subsystem_key": key,
                    "name": sub["name"],
                    "status": sub["status"],
                    "error_code": sub["error_code"],
                    "summary": sub["summary"],
                    "recommended_action": sub["recommended_action"],
                }
            )
    return issues


def lookup_customer(identifier: str) -> dict[str, Any]:
    """Find a customer workspace and include live subsystem diagnostics."""
    _ensure_state()
    ws = _resolve_workspace(identifier)
    if not ws:
        return {
            "found": False,
            "error": f"No customer matched '{identifier}'.",
            "available_examples": ["Acme Corp (sarah@acme.io)", "Nova Labs (dev@nova-labs.co)", "Finova (alex@finova.io)"],
        }

    _STATE["active_workspace_id"] = ws["workspace_id"]
    issues = _collect_workspace_issues(ws)
    unhealthy = [issue["subsystem_key"] for issue in issues]
    _append_log("lookup_customer", ws["workspace_id"], f"Loaded profile & telemetry for {ws['contact_name']} ({ws['company']})")
    return {
        "found": True,
        "workspace_id": ws["workspace_id"],
        "company": ws["company"],
        "contact_name": ws["contact_name"],
        "role": ws["role"],
        "email": ws["email"],
        "plan": ws["plan"],
        "region": ws["region"],
        "flagged_subsystems": unhealthy,
        "overall_status": "DEGRADED" if issues else "HEALTHY",
        "issue_count": len(issues),
        "issues": issues,
        "subsystems": ws["subsystems"],
    }


def run_workspace_diagnostics(workspace_id: str) -> dict[str, Any]:
    """Run live health checks across all subsystems for a workspace."""
    _ensure_state()
    ws = _resolve_workspace(workspace_id)
    if not ws:
        return {"ok": False, "error": f"Unknown workspace '{workspace_id}'."}

    _STATE["active_workspace_id"] = ws["workspace_id"]
    issues = _collect_workspace_issues(ws)

    _append_log(
        "run_workspace_diagnostics",
        ws["workspace_id"],
        f"Diagnostics complete: {len(issues)} issue(s) detected on {ws['company']}.",
    )
    return {
        "ok": True,
        "workspace_id": ws["workspace_id"],
        "company": ws["company"],
        "overall_status": "DEGRADED" if issues else "HEALTHY",
        "issue_count": len(issues),
        "issues": issues,
        "subsystems": ws["subsystems"],
    }


def search_knowledge_base(query: str) -> dict[str, Any]:
    """Search troubleshooting runbooks by keyword."""
    _ensure_state()
    tokens = [t for t in re.split(r"[^a-z0-9]+", query.lower()) if len(t) > 1]
    scored: list[tuple[int, dict[str, Any]]] = []
    for article in _KNOWLEDGE_BASE:
        haystack = f"{article['title']} {' '.join(article['tags'])} {article['steps']}".lower()
        score = sum(3 if t in article["tags"] else 1 for t in tokens if t in haystack)
        if score > 0:
            scored.append((score, article))

    scored.sort(key=lambda item: item[0], reverse=True)
    matches = [item[1] for item in scored[:3]]
    if not matches:
        matches = _KNOWLEDGE_BASE[:2]

    _append_log("search_knowledge_base", _STATE["active_workspace_id"], f"Searched KB for '{query}' ({len(matches)} hit(s))")
    return {"query": query, "articles": matches}


def execute_remediation(workspace_id: str, action: str) -> dict[str, Any]:
    """Execute an automated remediation action on a workspace."""
    _ensure_state()
    ws = _resolve_workspace(workspace_id)
    if not ws:
        return {"ok": False, "error": f"Unknown workspace '{workspace_id}'."}

    spec = _REMEDIATION_SPEC.get(action)
    if not spec:
        return {
            "ok": False,
            "error": f"Unsupported remediation '{action}'.",
            "supported_actions": list(_REMEDIATION_SPEC.keys()),
        }

    _STATE["active_workspace_id"] = ws["workspace_id"]
    subsystem_key = spec["subsystem"]
    subsystem = ws["subsystems"].get(subsystem_key)
    if not subsystem:
        return {"ok": False, "error": f"Subsystem '{subsystem_key}' not enabled on {ws['workspace_id']}."}

    previous_status = subsystem["status"]
    subsystem["status"] = "HEALTHY"
    subsystem["error_code"] = None
    subsystem["summary"] = spec["summary"]
    subsystem["recommended_action"] = None

    _append_log("execute_remediation", ws["workspace_id"], f"{action}: {spec['message']}")
    return {
        "ok": True,
        "workspace_id": ws["workspace_id"],
        "company": ws["company"],
        "action": action,
        "subsystem": subsystem_key,
        "previous_status": previous_status,
        "new_status": "HEALTHY",
        "message": spec["message"],
    }


def create_support_ticket(workspace_id: str, subject: str, priority: str, summary: str) -> dict[str, Any]:
    """Create a follow-up or escalation support ticket."""
    _ensure_state()
    ws = _resolve_workspace(workspace_id)
    resolved_ws_id = ws["workspace_id"] if ws else workspace_id
    company = ws["company"] if ws else workspace_id

    normalized_priority = priority.lower().strip()
    if normalized_priority not in {"low", "medium", "high", "critical"}:
        normalized_priority = "medium"

    ticket_id = f"TKT-{_STATE['ticket_seq']}"
    _STATE["ticket_seq"] += 1
    ticket = {
        "ticket_id": ticket_id,
        "workspace_id": resolved_ws_id,
        "company": company,
        "subject": subject.strip(),
        "priority": normalized_priority,
        "status": "open",
        "summary": summary.strip(),
        "created_at": _now_iso(),
    }
    _STATE["tickets"].insert(0, ticket)
    _append_log("create_support_ticket", resolved_ws_id, f"Opened {ticket_id} ({normalized_priority.upper()}): {subject}")
    return {"ok": True, "ticket": ticket}


def execute_tool(name: str, args: dict[str, Any] | None = None) -> dict[str, Any]:
    """Dispatch a Gemini Live function call to the matching local support tool."""
    params = args or {}
    if name == "lookup_customer":
        return lookup_customer(str(params.get("identifier", "")))
    if name == "run_workspace_diagnostics":
        return run_workspace_diagnostics(str(params.get("workspace_id", "")))
    if name == "search_knowledge_base":
        return search_knowledge_base(str(params.get("query", "")))
    if name == "execute_remediation":
        return execute_remediation(
            str(params.get("workspace_id", "")),
            str(params.get("action", "")),
        )
    if name == "create_support_ticket":
        return create_support_ticket(
            str(params.get("workspace_id", "")),
            str(params.get("subject", "Support Follow-up")),
            str(params.get("priority", "medium")),
            str(params.get("summary", "")),
        )
    return {"ok": False, "error": f"Unknown tool '{name}'."}


TOOL_DECLARATIONS: list[types.Tool] = [
    types.Tool(
        function_declarations=[
            types.FunctionDeclaration(
                name="lookup_customer",
                description="Look up a customer workspace by email, company name, contact name, or workspace ID, returning both customer profile and live workspace subsystem diagnostics in a single call.",
                parameters=types.Schema(
                    type=types.Type.OBJECT,
                    properties={
                        "identifier": types.Schema(
                            type=types.Type.STRING,
                            description="Customer email, company name (e.g. 'Acme Corp', 'Nova Labs', 'Finova'), person name, or workspace ID.",
                        )
                    },
                    required=["identifier"],
                ),
            ),
            types.FunctionDeclaration(
                name="run_workspace_diagnostics",
                description="Run live diagnostics on all workspace subsystems (Okta SSO, webhooks, API gateway, job queue, Snowflake data sync) for a workspace.",
                parameters=types.Schema(
                    type=types.Type.OBJECT,
                    properties={
                        "workspace_id": types.Schema(
                            type=types.Type.STRING,
                            description="The workspace ID (e.g. 'ws_acme_prod', 'ws_nova_01', 'ws_finova_hq') or company name.",
                        )
                    },
                    required=["workspace_id"],
                ),
            ),
            types.FunctionDeclaration(
                name="search_knowledge_base",
                description="Search internal SaaS troubleshooting runbooks for resolution procedures.",
                parameters=types.Schema(
                    type=types.Type.OBJECT,
                    properties={
                        "query": types.Schema(
                            type=types.Type.STRING,
                            description="Keywords describing the error or symptom (e.g. 'SAML certificate expired', '429 rate limit', 'Snowflake schema drift').",
                        )
                    },
                    required=["query"],
                ),
            ),
            types.FunctionDeclaration(
                name="execute_remediation",
                description="Execute a safe automated remediation on a workspace to fix a diagnosed subsystem issue.",
                parameters=types.Schema(
                    type=types.Type.OBJECT,
                    properties={
                        "workspace_id": types.Schema(
                            type=types.Type.STRING,
                            description="Target workspace ID.",
                        ),
                        "action": types.Schema(
                            type=types.Type.STRING,
                            description="Remediation action ID.",
                            enum=[
                                "resync_idp_metadata",
                                "resume_webhooks",
                                "clear_stuck_jobs",
                                "grant_temp_rate_boost",
                                "refresh_connector_schema",
                            ],
                        ),
                    },
                    required=["workspace_id", "action"],
                ),
            ),
            types.FunctionDeclaration(
                name="create_support_ticket",
                description="Create a follow-up or Tier-3 escalation ticket.",
                parameters=types.Schema(
                    type=types.Type.OBJECT,
                    properties={
                        "workspace_id": types.Schema(type=types.Type.STRING, description="Customer workspace ID."),
                        "subject": types.Schema(type=types.Type.STRING, description="Short ticket title."),
                        "priority": types.Schema(
                            type=types.Type.STRING,
                            description="Ticket priority.",
                            enum=["low", "medium", "high", "critical"],
                        ),
                        "summary": types.Schema(type=types.Type.STRING, description="Brief incident and resolution summary."),
                    },
                    required=["workspace_id", "subject", "priority", "summary"],
                ),
            ),
        ]
    )
]

reset_demo_state()
