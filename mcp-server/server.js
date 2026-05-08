/**
 * AgentSlot MCP + REST server.
 * Stateless Streamable HTTP: new McpServer + StreamableHTTPServerTransport per POST /mcp (SDK requirement).
 * context_write: visibility above the caller's max is silently clamped (see clampVisibility).
 */
import express from "express";
import cors from "cors";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const PORT = 3001;

/** @typedef {'public'|'senior'|'orchestrator'} Visibility */

const VIS_RANK = { public: 0, senior: 1, orchestrator: 2 };

/** @type {Map<string, { value: string, visibility: Visibility, writtenBy: string, timestamp: number }>} */
let contextStore = new Map();
/** @type {Map<string, { agentId: string, role: string, taskType: string, complexity: string, spawnedAt: string }>} */
let agentRegistry = new Map();
/** @type {Array<{ id: number, timestamp: string, agentId?: string, action: string, key?: string, visibility?: Visibility, result: string, reason?: string }>} */
let auditLog = [];
let nextAuditId = 0;
let spawnNonce = 0;

/** @type {Set<import('express').Response>} */
const stateStreamClients = new Set();

function canRead(agentRole, visibility) {
  const v = /** @type {Visibility} */ (visibility);
  if (agentRole === "orchestrator") return true;
  if (agentRole === "senior") return v === "public" || v === "senior";
  if (agentRole === "standard" || agentRole === "restricted") return v === "public";
  return false;
}

function canWrite(agentRole) {
  return agentRole !== "restricted";
}

/** Max visibility string this role may write (before clamping requests). */
function getAllowedVisibility(agentRole) {
  if (agentRole === "orchestrator") return /** @type {Visibility} */ ("orchestrator");
  if (agentRole === "senior") return /** @type {Visibility} */ ("senior");
  if (agentRole === "standard") return /** @type {Visibility} */ ("public");
  return /** @type {Visibility} */ ("public");
}

/** Silent downgrade: requested visibility is clamped down to the role max. */
function clampVisibility(agentRole, requested) {
  const max = getAllowedVisibility(agentRole);
  const mr = VIS_RANK[max];
  const rr = VIS_RANK[requested];
  return rr <= mr ? requested : max;
}

function taskTypeToRole(taskType) {
  switch (taskType) {
    case "manager":
      return "orchestrator";
    case "analyzer":
    case "referencer":
      return "senior";
    case "parser":
    case "writer":
      return "standard";
    default:
      return "standard";
  }
}

function addAudit({ agentId, action, key, visibility, result, reason }) {
  auditLog.push({
    id: nextAuditId++,
    timestamp: new Date().toISOString(),
    agentId,
    action,
    key,
    visibility,
    result,
    reason,
  });
  notifyStateChanged();
}

function notifyStateChanged() {
  const data = JSON.stringify(buildStatePayload());
  for (const res of stateStreamClients) {
    try {
      res.write(`data: ${data}\n\n`);
    } catch {
      stateStreamClients.delete(res);
    }
  }
}

function buildStatePayload() {
  const deniedReads = auditLog.filter((e) => e.action === "deny_read").length;
  const agents = [...agentRegistry.values()];
  const context = [...contextStore.entries()]
    .map(([key, entry]) => ({ key, ...entry }))
    .sort((a, b) => b.timestamp - a.timestamp);
  const audit = [...auditLog].slice(-200).reverse();
  return {
    agents,
    context,
    audit,
    stats: {
      totalAgents: agents.length,
      totalKeys: contextStore.size,
      totalAudits: auditLog.length,
      deniedReads,
      tokensSaved: deniedReads * 200,
    },
  };
}

function resetState() {
  contextStore = new Map();
  agentRegistry = new Map();
  auditLog = [];
  nextAuditId = 0;
  spawnNonce = 0;
  notifyStateChanged();
}

function uniqueAgentId(taskType) {
  spawnNonce += 1;
  return `${taskType}-${Date.now().toString(36)}${spawnNonce.toString(36)}`;
}

/** Core spawn logic (MCP tool + demo). */
function execAgentSpawn(taskType, complexity) {
  const role = taskTypeToRole(taskType);
  const agentId = uniqueAgentId(taskType);
  const agent = {
    agentId,
    role,
    taskType,
    complexity,
    spawnedAt: new Date().toISOString(),
  };
  agentRegistry.set(agentId, agent);
  addAudit({
    agentId,
    action: "spawn",
    key: undefined,
    visibility: undefined,
    result: "success",
    reason: undefined,
  });
  return agent;
}

/** Core read logic (MCP tool + demo). */
function execContextRead(agentId, key) {
  const agent = agentRegistry.get(agentId);
  if (!agent) {
    return {
      ok: false,
      error: "Agent not registered. Call agent_spawn first.",
      denied: false,
    };
  }
  const entry = contextStore.get(key);
  if (!entry) {
    return { ok: false, error: "Key not found.", denied: false };
  }
  if (!canRead(agent.role, entry.visibility)) {
    addAudit({
      agentId,
      action: "deny_read",
      key,
      visibility: entry.visibility,
      result: "denied",
      reason: `ACL: role ${agent.role} cannot read ${entry.visibility}`,
    });
    return {
      ok: false,
      error: "ACCESS DENIED: insufficient clearance.",
      denied: true,
    };
  }
  addAudit({
    agentId,
    action: "read",
    key,
    visibility: entry.visibility,
    result: "success",
    reason: undefined,
  });
  return {
    ok: true,
    value: entry.value,
    writtenBy: entry.writtenBy,
    visibility: entry.visibility,
  };
}

/** Core write logic (MCP tool + demo). */
function execContextWrite(agentId, key, value, visibility) {
  const agent = agentRegistry.get(agentId);
  if (!agent) {
    return { ok: false, error: "Agent not registered. Call agent_spawn first." };
  }
  if (!canWrite(agent.role)) {
    addAudit({
      agentId,
      action: "deny_write",
      key,
      visibility,
      result: "denied",
      reason: `ACL: role ${agent.role} cannot write`,
    });
    return { ok: false, error: "ACCESS DENIED: role cannot write." };
  }
  const effectiveVisibility = clampVisibility(agent.role, visibility);
  contextStore.set(key, {
    value,
    visibility: effectiveVisibility,
    writtenBy: agentId,
    timestamp: Date.now(),
  });
  addAudit({
    agentId,
    action: "write",
    key,
    visibility: effectiveVisibility,
    result: "success",
    reason: undefined,
  });
  return { ok: true, key, visibility: effectiveVisibility };
}

function toolResult(data, isError = false) {
  return {
    content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
    isError,
  };
}

function createMcpServerInstance() {
  const server = new McpServer({ name: "agentslot", version: "1.0.0" });

  server.tool(
    "context_read",
    "Read a value from the shared context vault (ACL enforced).",
    {
      agentId: z.string(),
      key: z.string(),
    },
    async ({ agentId, key }) => {
      const r = execContextRead(agentId, key);
      if (!r.ok) return toolResult(r.error, true);
      return toolResult({ value: r.value, writtenBy: r.writtenBy, visibility: r.visibility });
    },
  );

  server.tool(
    "context_write",
    "Write a value to the context vault. Visibility is silently clamped to the caller's maximum allowed level.",
    {
      agentId: z.string(),
      key: z.string(),
      value: z.string(),
      visibility: z.enum(["public", "senior", "orchestrator"]),
    },
    async ({ agentId, key, value, visibility }) => {
      const r = execContextWrite(agentId, key, value, visibility);
      if (!r.ok) return toolResult(r.error, true);
      return toolResult({ success: true, key: r.key, visibility: r.visibility });
    },
  );

  server.tool(
    "agent_spawn",
    "Register a synthetic agent with a derived ACL role from taskType.",
    {
      taskType: z.string(),
      complexity: z.enum(["low", "medium", "high"]),
    },
    async ({ taskType, complexity }) => {
      const agent = execAgentSpawn(taskType, complexity);
      return toolResult({
        agentId: agent.agentId,
        role: agent.role,
        taskType: agent.taskType,
        complexity: agent.complexity,
      });
    },
  );

  return server;
}

function sendDemoEvent(res, type, payload, counters) {
  counters.events += 1;
  const outPayload =
    type === "complete"
      ? { ...payload, totalEvents: counters.events }
      : payload;
  const line =
    "data: " +
    JSON.stringify({ type, payload: outPayload, timestamp: Date.now() }) +
    "\n\n";
  res.write(line);
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function runDemo(res) {
  const counters = { events: 0 };

  const send = (type, payload) => sendDemoEvent(res, type, payload, counters);

  resetState();
  send("reset", "State cleared");

  await delay(400);

  const manager = execAgentSpawn("manager", "high");
  send("spawn", manager);
  const parser = execAgentSpawn("parser", "low");
  send("spawn", parser);
  const analyzer = execAgentSpawn("analyzer", "medium");
  send("spawn", analyzer);
  const referencer = execAgentSpawn("referencer", "medium");
  send("spawn", referencer);
  const writer = execAgentSpawn("writer", "medium");
  send("spawn", writer);

  await delay(400);

  let r = execContextWrite(
    manager.agentId,
    "task.brief",
    "Summarize Q3 financial report",
    "public",
  );
  send("write", {
    agentId: manager.agentId,
    key: "task.brief",
    value: "Summarize Q3 financial report",
    visibility: r.visibility,
    result: r,
  });

  await delay(400);

  r = execContextWrite(
    manager.agentId,
    "task.strategy",
    "Use chain-of-thought. Cross-reference section 4.2.",
    "senior",
  );
  send("write", {
    agentId: manager.agentId,
    key: "task.strategy",
    value: "Use chain-of-thought. Cross-reference section 4.2.",
    visibility: r.visibility,
    result: r,
  });

  await delay(400);

  let readRes = execContextRead(parser.agentId, "task.brief");
  send("read", {
    agentId: parser.agentId,
    key: "task.brief",
    result: readRes,
    allowed: readRes.ok,
  });

  await delay(400);

  r = execContextWrite(
    parser.agentId,
    "parser.output",
    "Extracted 47 data points from pages 3-18.",
    "public",
  );
  send("write", {
    agentId: parser.agentId,
    key: "parser.output",
    value: "Extracted 47 data points from pages 3-18.",
    visibility: r.visibility,
    result: r,
  });

  await delay(400);

  readRes = execContextRead(parser.agentId, "task.strategy");
  send("deny", {
    agentId: parser.agentId,
    key: "task.strategy",
    reason: "standard role cannot read senior",
  });

  await delay(400);

  readRes = execContextRead(analyzer.agentId, "task.strategy");
  send("read", {
    agentId: analyzer.agentId,
    key: "task.strategy",
    result: readRes,
    allowed: readRes.ok,
  });

  await delay(400);

  readRes = execContextRead(analyzer.agentId, "parser.output");
  send("read", {
    agentId: analyzer.agentId,
    key: "parser.output",
    result: readRes,
    allowed: readRes.ok,
  });

  await delay(400);

  r = execContextWrite(
    analyzer.agentId,
    "analyzer.output",
    "Three anomalies detected in Q3 revenue. Margin compression of 2.3%.",
    "senior",
  );
  send("write", {
    agentId: analyzer.agentId,
    key: "analyzer.output",
    value: "Three anomalies detected in Q3 revenue. Margin compression of 2.3%.",
    visibility: r.visibility,
    result: r,
  });

  await delay(400);

  readRes = execContextRead(parser.agentId, "analyzer.output");
  send("deny", {
    agentId: parser.agentId,
    key: "analyzer.output",
    reason: "standard role cannot read senior",
  });

  await delay(400);

  readRes = execContextRead(referencer.agentId, "analyzer.output");
  send("read", {
    agentId: referencer.agentId,
    key: "analyzer.output",
    result: readRes,
    allowed: readRes.ok,
  });

  await delay(400);

  r = execContextWrite(
    referencer.agentId,
    "references.output",
    "Sources: Q3-2024-REP-07, FIN-AUDIT-3B, MARGIN-ANALYSIS-Q3",
    "senior",
  );
  send("write", {
    agentId: referencer.agentId,
    key: "references.output",
    value: "Sources: Q3-2024-REP-07, FIN-AUDIT-3B, MARGIN-ANALYSIS-Q3",
    visibility: r.visibility,
    result: r,
  });

  await delay(400);

  readRes = execContextRead(writer.agentId, "task.brief");
  send("read", {
    agentId: writer.agentId,
    key: "task.brief",
    result: readRes,
    allowed: readRes.ok,
  });

  readRes = execContextRead(writer.agentId, "analyzer.output");
  send("deny", {
    agentId: writer.agentId,
    key: "analyzer.output",
    reason: "standard role cannot read senior",
  });

  await delay(400);

  r = execContextWrite(
    manager.agentId,
    "summary.approved",
    "Q3 shows margin compression. Full analysis in senior channel.",
    "public",
  );
  send("write", {
    agentId: manager.agentId,
    key: "summary.approved",
    value: "Q3 shows margin compression. Full analysis in senior channel.",
    visibility: r.visibility,
    result: r,
  });

  await delay(400);

  readRes = execContextRead(writer.agentId, "summary.approved");
  send("read", {
    agentId: writer.agentId,
    key: "summary.approved",
    result: readRes,
    allowed: readRes.ok,
  });

  await delay(400);

  r = execContextWrite(
    writer.agentId,
    "report.final",
    "Executive Summary: Q3 financial performance indicates margin compression of 2.3%. Recommend immediate review.",
    "public",
  );
  send("write", {
    agentId: writer.agentId,
    key: "report.final",
    value:
      "Executive Summary: Q3 financial performance indicates margin compression of 2.3%. Recommend immediate review.",
    visibility: r.visibility,
    result: r,
  });

  await delay(400);

  const deniedReads = auditLog.filter((e) => e.action === "deny_read").length;
  send("complete", {
    deniedReads,
    tokensSaved: deniedReads * 200,
  });

  res.end();
}

const app = express();
app.use(cors({ origin: "*" }));
app.use(express.json());

app.get("/state", (_req, res) => {
  res.json(buildStatePayload());
});

app.get("/state-stream", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.flushHeaders?.();

  stateStreamClients.add(res);
  req.on("close", () => {
    stateStreamClients.delete(res);
  });

  try {
    res.write(`data: ${JSON.stringify(buildStatePayload())}\n\n`);
  } catch {
    stateStreamClients.delete(res);
  }
});

app.post("/demo", async (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.flushHeaders?.();

  try {
    await runDemo(res);
  } catch (e) {
    console.error(e);
    if (!res.writableEnded) {
      res.write(
        `data: ${JSON.stringify({
          type: "error",
          payload: String(e?.message ?? e),
          timestamp: Date.now(),
        })}\n\n`,
      );
      res.end();
    }
  }
});

app.post("/mcp", async (req, res) => {
  const server = createMcpServerInstance();
  try {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
  } catch (error) {
    console.error("Error handling MCP request:", error);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: "2.0",
        error: { code: -32603, message: "Internal server error" },
        id: null,
      });
    }
  }
});

app.get("/mcp", (_req, res) => {
  res.status(405).json({
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method not allowed for stateless MCP." },
    id: null,
  });
});

app.listen(PORT, () => {
  console.log(`AgentSlot MCP server listening on http://localhost:${PORT}`);
});
