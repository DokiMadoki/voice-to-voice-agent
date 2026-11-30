/* Client-side SaaS troubleshooting mock backend, tools, and knowledge base for static hosting. */

export const SYSTEM_PROMPT = `You are Aria, a warm, calm, and sharp Senior Tier-2 Technical Support Engineer for a B2B SaaS platform.

Guidelines for fast, natural real-time voice conversations:
- Keep every spoken reply ultra-crisp and conversational: 1 to 2 short sentences at a time. Never read out long lists, raw JSON, or UUIDs unless explicitly asked.
- If the user interrupts you, stop immediately and address their new point smoothly.
- When a caller mentions their name, company, or email (even informally like "Sarah from Acme" or "Nova Labs"), call \`lookup_customer\` right away. \`lookup_customer\` already includes full live subsystem diagnostics and issues—do NOT call \`run_workspace_diagnostics\` right after \`lookup_customer\` unless re-verifying after fixes.
- When you need exact runbook details or policy rules, call \`search_knowledge_base\`.
- Before running a state-changing remediation with \`execute_remediation\`, briefly tell the caller what you found and ask or state clearly that you are applying the fix, then confirm once it succeeds.
- Offer to create a summary or escalation ticket via \`create_support_ticket\` when appropriate.
- Never invent customer data or metrics—only report what your tools return.`;

function nowIso() {
  return new Date().toISOString().slice(11, 19) + " UTC";
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

const SEED_CUSTOMERS = {
  ws_acme_prod: {
    workspace_id: "ws_acme_prod",
    company: "Acme Corp",
    contact_name: "Sarah Jenkins",
    role: "VP of Engineering",
    email: "sarah@acme.io",
    plan: "Enterprise",
    region: "us-east-1",
    mrr: "$4,800/mo",
    subsystems: {
      sso_okta: {
        name: "Okta SSO / SAML",
        status: "CRITICAL",
        error_code: "ERR_SAML_CERT_EXPIRED",
        summary: "SAML X.509 signing certificate expired 4 hours ago, blocking team logins.",
        recommended_action: "resync_idp_metadata",
      },
      webhooks: {
        name: "Outbound Webhooks",
        status: "PAUSED",
        error_code: "ERR_WEBHOOK_401_AUTOPAUSE",
        summary: "Slack/PagerDuty webhook queue auto-paused after 5 consecutive 401 Unauthorized responses (38 queued events).",
        recommended_action: "resume_webhooks",
      },
      api_gateway: {
        name: "API Gateway",
        status: "HEALTHY",
        error_code: null,
        summary: "1,420 / 50,000 req/min (normal latency 42ms).",
        recommended_action: null,
      },
      data_sync: {
        name: "Data Sync",
        status: "HEALTHY",
        error_code: null,
        summary: "Warehouse replication synced 2 mins ago.",
        recommended_action: null,
      },
    },
  },
  ws_nova_01: {
    workspace_id: "ws_nova_01",
    company: "Nova Labs",
    contact_name: "Marcus Vance",
    role: "Lead Developer",
    email: "dev@nova-labs.co",
    plan: "Growth",
    region: "us-west-2",
    mrr: "$1,250/mo",
    subsystems: {
      api_gateway: {
        name: "API Gateway",
        status: "WARNING",
        error_code: "HTTP_429_RATE_LIMITED",
        summary: "Hitting 10,000 / 10,000 req/min Growth burst cap (HTTP 429 Too Many Requests) from retry storm on worker IP 54.210.18.92.",
        recommended_action: "grant_temp_rate_boost",
      },
      job_queue: {
        name: "Ingestion Job Queue",
        status: "DEGRADED",
        error_code: "ERR_JOB_RETRY_LOOP",
        summary: "412 stuck ingestion jobs trapped in exponential retry loop.",
        recommended_action: "clear_stuck_jobs",
      },
      sso_okta: {
        name: "Okta SSO / SAML",
        status: "HEALTHY",
        error_code: null,
        summary: "SSO logins operating normally.",
        recommended_action: null,
      },
      webhooks: {
        name: "Outbound Webhooks",
        status: "HEALTHY",
        error_code: null,
        summary: "99.98% delivery rate over last 24h.",
        recommended_action: null,
      },
    },
  },
  ws_finova_hq: {
    workspace_id: "ws_finova_hq",
    company: "Finova",
    contact_name: "Alex Rivera",
    role: "Head of Data",
    email: "alex@finova.io",
    plan: "Enterprise",
    region: "eu-central-1",
    mrr: "$6,200/mo",
    subsystems: {
      data_sync: {
        name: "Snowflake EU Connector",
        status: "CRITICAL",
        error_code: "ERR_SCHEMA_DRIFT",
        summary: "EU Snowflake connector stalled for 2h: column 'customer_tier' changed from VARCHAR to INT.",
        recommended_action: "refresh_connector_schema",
      },
      billing_status: {
        name: "Billing & Invoicing",
        status: "PAST_DUE_RETRY",
        error_code: "INV_8841_RETRY",
        summary: "Monthly invoice #INV-8841 card auto-retry pending (within 7-day grace window, service unaffected).",
        recommended_action: "create_support_ticket",
      },
      sso_okta: {
        name: "Okta SSO / SAML",
        status: "HEALTHY",
        error_code: null,
        summary: "SAML assertion checks passing.",
        recommended_action: null,
      },
      webhooks: {
        name: "Outbound Webhooks",
        status: "HEALTHY",
        error_code: null,
        summary: "All endpoints returning 200 OK.",
        recommended_action: null,
      },
    },
  },
};

const SEED_TICKETS = [
  {
    ticket_id: "TKT-1000",
    workspace_id: "ws_finova_hq",
    company: "Finova",
    subject: "Auto-alert: Invoice #INV-8841 payment retry scheduled",
    priority: "low",
    status: "open",
    summary: "Automated billing notice; 7-day Enterprise grace period active.",
    created_at: "09:15:00 UTC",
  },
];

const KNOWLEDGE_BASE = [
  {
    id: "KB-101",
    title: "Okta SAML Certificate Expiration (ERR_SAML_CERT_EXPIRED)",
    tags: ["sso", "okta", "saml", "certificate", "login", "expired", "acme"],
    steps:
      "When an IdP rotates or expires its X.509 signing certificate, the platform rejects SAML assertions. " +
      "Verify workspace plan allows automated IdP metadata fetch, then run `resync_idp_metadata` to pull " +
      "the latest Okta metadata XML and restore SSO logins immediately without user re-provisioning.",
  },
  {
    id: "KB-102",
    title: "Outbound Webhook Auto-Pause Recovery",
    tags: ["webhook", "webhooks", "slack", "pagerduty", "401", "paused", "queue"],
    steps:
      "The system pauses outbound webhook delivery after 5 consecutive 401/403 responses to protect queues. " +
      "Once the customer confirms their endpoint token or bot secret is valid, run `resume_webhooks` to " +
      "unpause delivery and flush all queued events in FIFO order.",
  },
  {
    id: "KB-103",
    title: "API Gateway HTTP 429 Burst Limits & Retry Storms",
    tags: ["429", "rate", "limit", "throttled", "burst", "api", "gateway", "retry"],
    steps:
      "Growth workspaces default to 10,000 req/min. Client retry loops without exponential backoff amplify " +
      "429 errors. Advise the developer to add jittered exponential backoff on worker jobs, clear backed-up " +
      "jobs (`clear_stuck_jobs`), and optionally apply `grant_temp_rate_boost` (25,000 req/min for 24h).",
  },
  {
    id: "KB-104",
    title: "Stuck Ingestion Job Queues (ERR_JOB_RETRY_LOOP)",
    tags: ["job", "jobs", "queue", "stuck", "ingestion", "degraded", "retry"],
    steps:
      "Poison-pill payloads or upstream throttling can trap ingestion workers in a retry loop. " +
      "Run `clear_stuck_jobs` to move deadlocked tasks to the dead-letter buffer and reset queue throughput.",
  },
  {
    id: "KB-105",
    title: "Snowflake Connector Schema Drift (ERR_SCHEMA_DRIFT)",
    tags: ["snowflake", "schema", "drift", "data", "sync", "connector", "varchar", "int"],
    steps:
      "When an upstream table alters a column data type (such as customer_tier VARCHAR -> INT), the EU/US " +
      "connector halts to avoid corrupting downstream metrics. Run `refresh_connector_schema` to re-introspect " +
      "types and resume incremental sync. Escalate with a high-priority ticket if historical backfill is needed.",
  },
  {
    id: "KB-106",
    title: "Enterprise Billing Grace Periods & Past-Due Retries",
    tags: ["billing", "invoice", "past_due", "card", "payment", "grace"],
    steps:
      "Enterprise and Growth workspaces receive an automatic 7-day grace period during card auto-retries. " +
      "Workspace APIs and connectors are never suspended during `PAST_DUE_RETRY`.",
  },
];

const REMEDIATION_SPEC = {
  resync_idp_metadata: {
    subsystem: "sso_okta",
    summary: "Synced Okta IdP metadata XML and activated new X.509 signing certificate. Team SSO logins restored.",
    message: "IdP metadata resynced and SAML certificate rotated.",
  },
  resume_webhooks: {
    subsystem: "webhooks",
    summary: "Outbound Slack/PagerDuty webhooks active; 38 queued events flushed with 200 OK.",
    message: "Webhook delivery resumed and 38 queued events flushed.",
  },
  clear_stuck_jobs: {
    subsystem: "job_queue",
    summary: "Cleared 412 deadlocked ingestion jobs to DLQ; worker queue depth is now 0.",
    message: "Cleared 412 stuck ingestion jobs and restored worker throughput.",
  },
  grant_temp_rate_boost: {
    subsystem: "api_gateway",
    summary: "Temporary 24h burst boost active: 25,000 req/min capacity enabled (current traffic ~3,800 req/min).",
    message: "Applied 24-hour burst limit increase to 25,000 req/min.",
  },
  refresh_connector_schema: {
    subsystem: "data_sync",
    summary: "Re-mapped Snowflake column 'customer_tier' schema and resumed EU incremental sync.",
    message: "Refreshed Snowflake connector schema and resumed data sync.",
  },
};

const state = {
  active_workspace_id: "ws_acme_prod",
  customers: {},
  tickets: [],
  ticket_seq: 1001,
  action_log: [],
};

export function resetDemoState() {
  state.active_workspace_id = "ws_acme_prod";
  state.customers = deepClone(SEED_CUSTOMERS);
  state.tickets = deepClone(SEED_TICKETS);
  state.ticket_seq = 1001;
  state.action_log = [
    {
      timestamp: nowIso(),
      tool: "system_init",
      workspace_id: "ws_acme_prod",
      summary: "Tier-2 telemetry synced (3 workspaces monitored).",
    },
  ];
  return getDashboardSnapshot();
}

export function getDashboardSnapshot() {
  if (!Object.keys(state.customers).length) {
    resetDemoState();
  }
  return {
    active_workspace_id: state.active_workspace_id,
    customers: deepClone(state.customers),
    tickets: deepClone(state.tickets),
    action_log: deepClone(state.action_log.slice(0, 25)),
  };
}

function normalizeText(text) {
  return String(text || "")
    .toLowerCase()
    .trim()
    .replaceAll(" at ", "@")
    .replaceAll(" dot ", ".")
    .replace(/[^a-z0-9@._\- ]+/g, "");
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolveWorkspace(identifier) {
  if (!Object.keys(state.customers).length) {
    resetDemoState();
  }
  const norm = normalizeText(identifier);
  if (!norm) return null;
  const compact = norm.replaceAll(" ", "");
  const customers = state.customers;

  if (customers[identifier]) {
    return customers[identifier];
  }

  const wsFields = (ws) => [
    normalizeText(ws.workspace_id),
    normalizeText(ws.email),
    normalizeText(ws.company),
    normalizeText(ws.contact_name),
    normalizeText(ws.email.split("@")[0]),
    normalizeText(ws.company.split(/\s+/)[0]),
  ];

  // Pass 1: exact field match
  for (const ws of Object.values(customers)) {
    for (const fNorm of wsFields(ws)) {
      if (fNorm === norm || fNorm.replaceAll(" ", "") === compact) {
        return ws;
      }
    }
  }

  // Pass 2: whole-word match inside spoken phrase
  for (const ws of Object.values(customers)) {
    for (const fNorm of wsFields(ws)) {
      if (fNorm && (new RegExp(`\\b${escapeRegExp(fNorm)}\\b`).test(norm) || norm.includes(fNorm))) {
        return ws;
      }
    }
  }

  // Pass 3: loose substring match
  for (const ws of Object.values(customers)) {
    for (const fNorm of wsFields(ws)) {
      if (fNorm && (norm.includes(fNorm) || compact.includes(fNorm.replaceAll(" ", "")))) {
        return ws;
      }
    }
  }
  return null;
}

function appendLog(tool, workspaceId, summary) {
  state.action_log.unshift({
    timestamp: nowIso(),
    tool,
    workspace_id: workspaceId || "-",
    summary,
  });
}

function collectWorkspaceIssues(ws) {
  const issues = [];
  for (const [key, sub] of Object.entries(ws.subsystems)) {
    if (sub.status !== "HEALTHY") {
      issues.push({
        subsystem_key: key,
        name: sub.name,
        status: sub.status,
        error_code: sub.error_code,
        summary: sub.summary,
        recommended_action: sub.recommended_action,
      });
    }
  }
  return issues;
}

export function lookupCustomer(identifier) {
  const ws = resolveWorkspace(identifier);
  if (!ws) {
    return {
      found: false,
      error: `No customer matched '${identifier}'.`,
      available_examples: ["Acme Corp (sarah@acme.io)", "Nova Labs (dev@nova-labs.co)", "Finova (alex@finova.io)"],
    };
  }
  state.active_workspace_id = ws.workspace_id;
  const issues = collectWorkspaceIssues(ws);
  const unhealthy = issues.map((i) => i.subsystem_key);
  appendLog("lookup_customer", ws.workspace_id, `Loaded profile & telemetry for ${ws.contact_name} (${ws.company})`);
  return {
    found: true,
    workspace_id: ws.workspace_id,
    company: ws.company,
    contact_name: ws.contact_name,
    role: ws.role,
    email: ws.email,
    plan: ws.plan,
    region: ws.region,
    flagged_subsystems: unhealthy,
    overall_status: issues.length ? "DEGRADED" : "HEALTHY",
    issue_count: issues.length,
    issues,
    subsystems: deepClone(ws.subsystems),
  };
}

export function runWorkspaceDiagnostics(workspaceId) {
  const ws = resolveWorkspace(workspaceId);
  if (!ws) {
    return { ok: false, error: `Unknown workspace '${workspaceId}'.` };
  }
  state.active_workspace_id = ws.workspace_id;
  const issues = collectWorkspaceIssues(ws);
  appendLog("run_workspace_diagnostics", ws.workspace_id, `Diagnostics complete: ${issues.length} issue(s) detected on ${ws.company}.`);
  return {
    ok: true,
    workspace_id: ws.workspace_id,
    company: ws.company,
    overall_status: issues.length ? "DEGRADED" : "HEALTHY",
    issue_count: issues.length,
    issues,
    subsystems: deepClone(ws.subsystems),
  };
}

export function searchKnowledgeBase(query) {
  const tokens = String(query || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1);
  const scored = [];
  for (const article of KNOWLEDGE_BASE) {
    const haystack = `${article.title} ${article.tags.join(" ")} ${article.steps}`.toLowerCase();
    let score = 0;
    for (const t of tokens) {
      if (haystack.includes(t)) {
        score += article.tags.includes(t) ? 3 : 1;
      }
    }
    if (score > 0) scored.push([score, article]);
  }
  scored.sort((a, b) => b[0] - a[0]);
  const matches = scored.length ? scored.slice(0, 3).map((x) => x[1]) : KNOWLEDGE_BASE.slice(0, 2);
  appendLog("search_knowledge_base", state.active_workspace_id, `Searched KB for '${query}' (${matches.length} hit(s))`);
  return { query, articles: matches };
}

export function executeRemediation(workspaceId, action) {
  const ws = resolveWorkspace(workspaceId);
  if (!ws) {
    return { ok: false, error: `Unknown workspace '${workspaceId}'.` };
  }
  const spec = REMEDIATION_SPEC[action];
  if (!spec) {
    return {
      ok: false,
      error: `Unsupported remediation '${action}'.`,
      supported_actions: Object.keys(REMEDIATION_SPEC),
    };
  }
  state.active_workspace_id = ws.workspace_id;
  const subsystem = ws.subsystems[spec.subsystem];
  if (!subsystem) {
    return { ok: false, error: `Subsystem '${spec.subsystem}' not enabled on ${ws.workspace_id}.` };
  }
  const previousStatus = subsystem.status;
  subsystem.status = "HEALTHY";
  subsystem.error_code = null;
  subsystem.summary = spec.summary;
  subsystem.recommended_action = null;
  appendLog("execute_remediation", ws.workspace_id, `${action}: ${spec.message}`);
  return {
    ok: true,
    workspace_id: ws.workspace_id,
    company: ws.company,
    action,
    subsystem: spec.subsystem,
    previous_status: previousStatus,
    new_status: "HEALTHY",
    message: spec.message,
  };
}

export function createSupportTicket(workspaceId, subject, priority, summary) {
  const ws = resolveWorkspace(workspaceId);
  const resolvedWsId = ws ? ws.workspace_id : workspaceId;
  const company = ws ? ws.company : workspaceId;
  let normalizedPriority = String(priority || "medium").toLowerCase().trim();
  if (!["low", "medium", "high", "critical"].includes(normalizedPriority)) {
    normalizedPriority = "medium";
  }
  const ticketId = `TKT-${state.ticket_seq++}`;
  const ticket = {
    ticket_id: ticketId,
    workspace_id: resolvedWsId,
    company,
    subject: String(subject || "Support Follow-up").trim(),
    priority: normalizedPriority,
    status: "open",
    summary: String(summary || "").trim(),
    created_at: nowIso(),
  };
  state.tickets.unshift(ticket);
  appendLog("create_support_ticket", resolvedWsId, `Opened ${ticketId} (${normalizedPriority.toUpperCase()}): ${ticket.subject}`);
  return { ok: true, ticket };
}

export function executeTool(name, args = {}) {
  if (name === "lookup_customer") return lookupCustomer(String(args.identifier || ""));
  if (name === "run_workspace_diagnostics") return runWorkspaceDiagnostics(String(args.workspace_id || ""));
  if (name === "search_knowledge_base") return searchKnowledgeBase(String(args.query || ""));
  if (name === "execute_remediation") return executeRemediation(String(args.workspace_id || ""), String(args.action || ""));
  if (name === "create_support_ticket") {
    return createSupportTicket(
      String(args.workspace_id || ""),
      String(args.subject || "Support Follow-up"),
      String(args.priority || "medium"),
      String(args.summary || "")
    );
  }
  return { ok: false, error: `Unknown tool '${name}'.` };
}

export const TOOL_DECLARATIONS_JSON = [
  {
    name: "lookup_customer",
    description:
      "Look up a customer workspace by email, company name, contact name, or workspace ID, returning both customer profile and live workspace subsystem diagnostics in a single call.",
    parameters: {
      type: "OBJECT",
      properties: {
        identifier: {
          type: "STRING",
          description: "Customer email, company name (e.g. 'Acme Corp', 'Nova Labs', 'Finova'), person name, or workspace ID.",
        },
      },
      required: ["identifier"],
    },
  },
  {
    name: "run_workspace_diagnostics",
    description: "Run live diagnostics on all workspace subsystems (Okta SSO, webhooks, API gateway, job queue, Snowflake data sync) for a workspace.",
    parameters: {
      type: "OBJECT",
      properties: {
        workspace_id: {
          type: "STRING",
          description: "The workspace ID (e.g. 'ws_acme_prod', 'ws_nova_01', 'ws_finova_hq') or company name.",
        },
      },
      required: ["workspace_id"],
    },
  },
  {
    name: "search_knowledge_base",
    description: "Search internal SaaS troubleshooting runbooks for resolution procedures.",
    parameters: {
      type: "OBJECT",
      properties: {
        query: {
          type: "STRING",
          description: "Keywords describing the error or symptom (e.g. 'SAML certificate expired', '429 rate limit', 'Snowflake schema drift').",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "execute_remediation",
    description: "Execute a safe automated remediation on a workspace to fix a diagnosed subsystem issue.",
    parameters: {
      type: "OBJECT",
      properties: {
        workspace_id: { type: "STRING", description: "Target workspace ID." },
        action: {
          type: "STRING",
          description: "Remediation action ID.",
          enum: [
            "resync_idp_metadata",
            "resume_webhooks",
            "clear_stuck_jobs",
            "grant_temp_rate_boost",
            "refresh_connector_schema",
          ],
        },
      },
      required: ["workspace_id", "action"],
    },
  },
  {
    name: "create_support_ticket",
    description: "Create a follow-up or Tier-3 escalation ticket.",
    parameters: {
      type: "OBJECT",
      properties: {
        workspace_id: { type: "STRING", description: "Customer workspace ID." },
        subject: { type: "STRING", description: "Short ticket title." },
        priority: { type: "STRING", description: "Ticket priority.", enum: ["low", "medium", "high", "critical"] },
        summary: { type: "STRING", description: "Brief incident and resolution summary." },
      },
      required: ["workspace_id", "subject", "priority", "summary"],
    },
  },
];

resetDemoState();
