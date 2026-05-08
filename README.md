# agentslot

Visual MCP (Model Context Protocol) demo: shared **context vault** with visibility levels, role-based ACL, audit logging, and a scripted multi-agent simulation.

## Quick Start

```bash
cd agentslot
npm run install:all
npm run dev
```

Open [http://localhost:5173](http://localhost:5173)

## Connecting to Cursor

1. Make sure the dev server is running (`npm run dev`).
2. Open Cursor → Settings → MCP.
3. Click **Add MCP Server** (or edit your MCP config JSON).
4. Paste the contents of `cursor-mcp-config.json`, **or** add a server that points at `http://localhost:3001/mcp` using the **Streamable HTTP** transport (stateless; no session stickiness).
5. Cursor should discover three tools: `context_read`, `context_write`, and `agent_spawn`.
6. In any Cursor chat, invoke the server (e.g. `@agentslot`) and call tools, for example:

   ```text
   agent_spawn taskType="parser" complexity="low"
   ```

If your Cursor build expects a slightly different JSON shape, keep the URL `http://localhost:3001/mcp` and choose **Streamable HTTP** / HTTP transport in the UI when prompted.

## MCP Tools Reference

### `agent_spawn`

Registers a synthetic agent. Role is derived from `taskType`:

- `manager` → `orchestrator`
- `analyzer`, `referencer` → `senior`
- `parser`, `writer`, and anything else → `standard`

**Input (JSON):**

| Field        | Type   | Required | Description                          |
| ------------ | ------ | -------- | ------------------------------------ |
| `taskType`   | string | yes      | e.g. `parser`, `analyzer`, `writer` |
| `complexity` | enum   | yes      | `low` \| `medium` \| `high`          |

**Example:**

```json
{ "taskType": "parser", "complexity": "low" }
```

**Returns:** `{ agentId, role, taskType, complexity }`

---

### `context_read`

Reads one key from the vault; enforced by ACL and logged.

**Input:**

| Field     | Type   | Required | Description              |
| --------- | ------ | -------- | ------------------------ |
| `agentId` | string | yes      | From `agent_spawn`       |
| `key`     | string | yes      | Context key to read      |

**Example:**

```json
{ "agentId": "parser-mabc123", "key": "task.brief" }
```

**Returns:** `{ value, writtenBy, visibility }` on success, or an error string if missing agent/key or access denied.

---

### `context_write`

Writes one key. **Visibility is silently clamped** to the writer’s maximum allowed level (e.g. `standard` cannot persist above `public`; excess clearance is downgraded without failing the call).

**Input:**

| Field        | Type   | Required | Description                                    |
| ------------ | ------ | -------- | ---------------------------------------------- |
| `agentId`    | string | yes      | From `agent_spawn`                             |
| `key`        | string | yes      | Context key                                    |
| `value`      | string | yes      | Payload                                        |
| `visibility` | enum   | yes      | `public` \| `senior` \| `orchestrator`       |

**Example:**

```json
{
  "agentId": "manager-mxyz789",
  "key": "task.brief",
  "value": "Summarize Q3 financial report",
  "visibility": "public"
}
```

**Returns:** `{ success: true, key, visibility }` with `visibility` reflecting any downgrade.

## Architecture

- **Visibility:** Each vault entry is labeled `public`, `senior`, or `orchestrator`.
- **Read ACL:** `orchestrator` reads all; `senior` reads `public` + `senior`; `standard` and `restricted` read `public` only.
- **Write ACL:** `restricted` cannot write; others can write subject to a **maximum visibility** (`orchestrator` → any, `senior` → up to `senior`, `standard` → `public` only). Requests above that cap are **clamped**, not rejected.
- **Audit:** Every successful read/write/spawn and every denied read/write is appended with a monotonic numeric `id` (from `0`) and an ISO timestamp. The dashboard and `GET /state` expose the latest slice for inspection.

The HTTP MCP endpoint uses **stateless** Streamable HTTP: each `POST /mcp` uses a fresh SDK transport + server instance so Cursor and the browser dashboard never share a locked session.
