import { useEffect, useRef, useState } from "react";

const API = "http://localhost:3001";

const initialState = {
  agents: [],
  context: [],
  audit: [],
  stats: { deniedReads: 0, tokensSaved: 0, totalAgents: 0, totalKeys: 0, totalAudits: 0 },
};

function formatTime(iso) {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString(undefined, { hour12: false });
  } catch {
    return iso;
  }
}

function roleBadgeColor(role) {
  switch (role) {
    case "orchestrator":
      return { background: "var(--purple)", color: "#fff" };
    case "senior":
      return { background: "var(--amber)", color: "#0d0d0f" };
    case "standard":
      return { background: "var(--blue)", color: "#fff" };
    case "restricted":
      return { background: "var(--muted)", color: "var(--text)" };
    default:
      return { background: "var(--muted)", color: "var(--text)" };
  }
}

function visBadgeStyle(visibility) {
  const c =
    visibility === "public"
      ? "var(--green)"
      : visibility === "senior"
        ? "var(--amber)"
        : "var(--purple)";
  return { color: c, border: `1px solid ${c}` };
}

function actionBadgeStyle(action) {
  if (action === "read") return { color: "var(--green)", borderColor: "var(--green)" };
  if (action === "write") return { color: "var(--amber)", borderColor: "var(--amber)" };
  if (action === "spawn") return { color: "var(--blue)", borderColor: "var(--blue)" };
  return { color: "var(--red)", borderColor: "var(--red)" };
}

function formatDemoLine(ev) {
  const { type, payload } = ev;
  if (type === "spawn") {
    const p = payload;
    return {
      text: `▶ SPAWN ${p.taskType} as ${p.role} [${p.agentId}]`,
      color: "var(--blue)",
      align: "left",
    };
  }
  if (type === "write") {
    const p = payload;
    const val = typeof p.value === "string" ? p.value : "";
    return {
      text: `✎ WRITE ${p.key} = "${val}" [${p.visibility}]`,
      color: "var(--amber)",
      align: "left",
    };
  }
  if (type === "read") {
    const p = payload;
    return {
      text: `✓ READ  ${p.key} by ${p.agentId}`,
      color: "var(--green)",
      align: "left",
    };
  }
  if (type === "deny") {
    const p = payload;
    return {
      text: `✗ DENY  ${p.key} by ${p.agentId} (${p.reason})`,
      color: "var(--red)",
      align: "left",
    };
  }
  if (type === "complete") {
    const p = payload;
    return {
      text: `═══ DEMO COMPLETE — ${p.tokensSaved} tokens saved ═══`,
      color: "var(--purple)",
      align: "center",
    };
  }
  if (type === "reset") {
    return { text: `◆ ${payload}`, color: "var(--dim)", align: "left" };
  }
  return {
    text: `[${type}] ${JSON.stringify(payload)}`,
    color: "var(--dim)",
    align: "left",
  };
}

async function fetchState() {
  const r = await fetch(`${API}/state`);
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}

export default function App() {
  const [state, setState] = useState(initialState);
  const [demoEvents, setDemoEvents] = useState([]);
  const [demoRunning, setDemoRunning] = useState(false);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState(null);
  const demoEndRef = useRef(null);

  useEffect(() => {
    let es;
    try {
      es = new EventSource(`${API}/state-stream`);
      es.onopen = () => {
        setConnected(true);
        setError(null);
      };
      es.onerror = () => {
        setConnected(false);
        setError("SSE connection lost");
      };
      es.onmessage = (e) => {
        try {
          const data = JSON.parse(e.data);
          setState({
            agents: data.agents ?? [],
            context: data.context ?? [],
            audit: data.audit ?? [],
            stats: {
              deniedReads: data.stats?.deniedReads ?? 0,
              tokensSaved: data.stats?.tokensSaved ?? 0,
              totalAgents: data.stats?.totalAgents ?? 0,
              totalKeys: data.stats?.totalKeys ?? 0,
              totalAudits: data.stats?.totalAudits ?? 0,
            },
          });
          setConnected(true);
          setError(null);
        } catch {
          setError("Bad SSE payload");
        }
      };
    } catch {
      setConnected(false);
      setError("EventSource not available");
    }
    return () => {
      if (es) es.close();
    };
  }, []);

  useEffect(() => {
    demoEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [demoEvents]);

  async function runDemo() {
    setDemoEvents([]);
    setDemoRunning(true);
    try {
      const response = await fetch(`${API}/demo`, { method: "POST" });
      if (!response.ok || !response.body) {
        throw new Error(`Demo HTTP ${response.status}`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() ?? "";

        for (const chunk of parts) {
          const lines = chunk.split("\n");
          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const raw = line.slice(6).trim();
            if (!raw) continue;
            try {
              const ev = JSON.parse(raw);
              setDemoEvents((prev) => [...prev, ev]);
              try {
                const s = await fetchState();
                setState({
                  agents: s.agents ?? [],
                  context: s.context ?? [],
                  audit: s.audit ?? [],
                  stats: {
                    deniedReads: s.stats?.deniedReads ?? 0,
                    tokensSaved: s.stats?.tokensSaved ?? 0,
                    totalAgents: s.stats?.totalAgents ?? 0,
                    totalKeys: s.stats?.totalKeys ?? 0,
                    totalAudits: s.stats?.totalAudits ?? 0,
                  },
                });
              } catch {
                setConnected(false);
              }
            } catch {
              setError("Malformed demo stream");
            }
          }
        }
      }
    } catch (e) {
      setError(String(e.message ?? e));
    } finally {
      setDemoRunning(false);
    }
  }

  const s = state.stats;

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "12px 20px",
          borderBottom: "1px solid var(--border)",
          background: "var(--surface)",
        }}
      >
        <div style={{ fontSize: "16px", fontWeight: 700, color: "var(--purple)" }}>⬡ agentslot</div>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", color: "var(--dim)" }}>
          <span
            style={{
              width: "8px",
              height: "8px",
              borderRadius: "50%",
              background: connected ? "var(--green)" : "var(--red)",
              display: "inline-block",
            }}
          />
          <span>{connected ? "MCP LIVE" : "OFFLINE"}</span>
          {error ? <span style={{ color: "var(--red)", marginLeft: "8px" }}>{error}</span> : null}
        </div>
      </header>

      <main style={{ flex: 1, padding: "16px", display: "flex", flexDirection: "column", gap: "16px" }}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "320px 1fr 380px",
            gap: "16px",
            alignItems: "start",
          }}
        >
          {/* Left */}
          <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            <section
              style={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: "6px",
                padding: "12px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "12px" }}>
                <h2 style={{ fontSize: "11px", letterSpacing: "0.08em", fontWeight: 700 }}>ACTIVE AGENTS</h2>
                <span
                  style={{
                    fontSize: "10px",
                    padding: "2px 6px",
                    borderRadius: "10px",
                    background: "var(--border)",
                    color: "var(--text)",
                  }}
                >
                  {state.agents.length}
                </span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: "8px", maxHeight: "420px", overflowY: "auto" }}>
                {state.agents.length === 0 ? (
                  <div style={{ color: "var(--dim)", fontStyle: "italic" }}>No agents spawned</div>
                ) : (
                  state.agents.map((a) => (
                    <div
                      key={a.agentId}
                      style={{
                        border: "1px solid var(--border)",
                        borderRadius: "4px",
                        padding: "10px",
                        background: "#101012",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "6px" }}>
                        <span
                          style={{
                            ...roleBadgeColor(a.role),
                            fontSize: "10px",
                            textTransform: "uppercase",
                            padding: "4px 6px",
                            borderRadius: "3px",
                            fontWeight: 700,
                          }}
                        >
                          {a.role}
                        </span>
                        <span style={{ fontSize: "11px", color: "var(--text)", wordBreak: "break-all" }}>
                          {a.agentId}
                        </span>
                      </div>
                      <div style={{ fontSize: "11px", color: "var(--dim)" }}>
                        task: {a.taskType}
                        <span style={{ marginLeft: "12px" }}>complexity: {a.complexity}</span>
                      </div>
                      <div style={{ fontSize: "10px", color: "var(--dim)", marginTop: "4px" }}>
                        spawned: {formatTime(a.spawnedAt)}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>

            <section
              style={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: "6px",
                padding: "12px",
              }}
            >
              <h2 style={{ fontSize: "11px", letterSpacing: "0.08em", fontWeight: 700, marginBottom: "12px" }}>
                SESSION STATS
              </h2>
              <div style={{ display: "flex", flexDirection: "column", gap: "8px", fontSize: "12px" }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "var(--dim)" }}>Active Agents</span>
                  <span style={{ color: "var(--blue)" }}>{s.totalAgents}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "var(--dim)" }}>Context Keys</span>
                  <span style={{ color: "var(--amber)" }}>{s.totalKeys}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "var(--dim)" }}>Total Events</span>
                  <span style={{ color: "var(--text)" }}>{s.totalAudits}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "var(--dim)" }}>Denied Reads</span>
                  <span style={{ color: "var(--red)" }}>{s.deniedReads}</span>
                </div>
              </div>
              <div
                style={{
                  marginTop: "14px",
                  padding: "12px",
                  border: "1px solid var(--amber)",
                  background: "rgba(245,158,11,0.05)",
                  borderRadius: "4px",
                }}
              >
                <div style={{ fontSize: "10px", letterSpacing: "0.06em", color: "var(--amber)", marginBottom: "6px" }}>
                  TOKEN SAVINGS ESTIMATE
                </div>
                <div style={{ fontSize: "14px", color: "var(--text)" }}>
                  {Number(s.tokensSaved ?? 0).toLocaleString()} tokens
                </div>
                <div style={{ fontSize: "11px", color: "var(--dim)", marginTop: "4px" }}>
                  {s.deniedReads} denied reads × 200
                </div>
              </div>
            </section>
          </div>

          {/* Middle */}
          <section
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "6px",
              padding: "12px",
              minHeight: "520px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "12px" }}>
              <h2 style={{ fontSize: "11px", letterSpacing: "0.08em", fontWeight: 700 }}>CONTEXT VAULT</h2>
              <span
                style={{
                  fontSize: "10px",
                  padding: "2px 6px",
                  borderRadius: "10px",
                  background: "var(--border)",
                  color: "var(--text)",
                }}
              >
                {state.context.length}
              </span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: "8px", overflowY: "auto", maxHeight: "640px" }}>
              {state.context.length === 0 ? (
                <div style={{ color: "var(--dim)", fontStyle: "italic" }}>Vault is empty</div>
              ) : (
                state.context.map((c) => (
                  <div
                    key={c.key}
                    style={{
                      border: "1px solid var(--border)",
                      borderRadius: "4px",
                      padding: "10px",
                      background: "#101012",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                      <span style={{ fontWeight: 700, color: "var(--text)", wordBreak: "break-all" }}>KEY: {c.key}</span>
                      <span
                        style={{
                          ...visBadgeStyle(c.visibility),
                          fontSize: "10px",
                          textTransform: "uppercase",
                          padding: "2px 8px",
                          borderRadius: "3px",
                          flexShrink: 0,
                        }}
                      >
                        {c.visibility}
                      </span>
                    </div>
                    <div style={{ marginTop: "8px", color: "var(--text)", lineHeight: 1.45 }}>VAL: {c.value}</div>
                    <div style={{ marginTop: "8px", fontSize: "11px", color: "var(--dim)" }}>
                      BY: {c.writtenBy}
                      <span style={{ marginLeft: "16px" }}>AT: {formatTime(new Date(c.timestamp).toISOString())}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Right */}
          <section
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "6px",
              padding: "12px",
            }}
          >
            <h2 style={{ fontSize: "11px", letterSpacing: "0.08em", fontWeight: 700, marginBottom: "12px" }}>
              AUDIT LOG
            </h2>
            <div style={{ height: "500px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "10px" }}>
              {state.audit.map((e) => (
                <div key={e.id} style={{ borderBottom: "1px solid var(--border)", paddingBottom: "8px" }}>
                  <div style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "6px", fontSize: "11px" }}>
                    <span style={{ color: "var(--dim)" }}>[{formatTime(e.timestamp)}]</span>
                    <span
                      style={{
                        ...actionBadgeStyle(e.action),
                        border: `1px solid`,
                        fontSize: "10px",
                        padding: "1px 5px",
                        borderRadius: "3px",
                        textTransform: "uppercase",
                      }}
                    >
                      {e.action === "deny_read" || e.action === "deny_write" ? "DENIED" : e.action}
                    </span>
                    <span style={{ color: "var(--text)" }}>
                      {e.agentId ?? "—"} → {e.key ?? "—"}
                    </span>
                  </div>
                  {(e.action === "deny_read" || e.action === "deny_write") && e.reason ? (
                    <div
                      style={{
                        marginTop: "4px",
                        fontSize: "10px",
                        color: "var(--dim)",
                        wordBreak: "break-word",
                      }}
                      title={e.reason}
                    >
                      {e.reason.length > 60 ? `${e.reason.slice(0, 60)}…` : e.reason}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Demo */}
        <section style={{ marginTop: "8px" }}>
          <button
            type="button"
            disabled={demoRunning}
            onClick={runDemo}
            style={{
              border: "1px solid var(--purple)",
              background: demoRunning ? "rgba(168,85,247,0.05)" : "rgba(168,85,247,0.1)",
              color: "var(--purple)",
              padding: "8px 16px",
              fontFamily: "var(--font)",
              cursor: demoRunning ? "not-allowed" : "pointer",
              marginBottom: "10px",
            }}
            onMouseEnter={(ev) => {
              if (!demoRunning) ev.currentTarget.style.background = "rgba(168,85,247,0.2)";
            }}
            onMouseLeave={(ev) => {
              ev.currentTarget.style.background = demoRunning ? "rgba(168,85,247,0.05)" : "rgba(168,85,247,0.1)";
            }}
          >
            {demoRunning ? <span className="blink">RUNNING...</span> : "RUN DEMO"}
          </button>
          <div
            style={{
              height: "200px",
              overflowY: "auto",
              background: "#0a0a0c",
              border: "1px solid var(--border)",
              borderRadius: "4px",
              padding: "10px 12px",
              fontSize: "11px",
              lineHeight: 1.6,
            }}
          >
            {demoEvents.map((ev, i) => {
              const f = formatDemoLine(ev);
              return (
                <div
                  key={`${ev.timestamp}-${i}`}
                  style={{ color: f.color, textAlign: f.align, marginBottom: "4px", whiteSpace: "pre-wrap" }}
                >
                  {f.text}
                </div>
              );
            })}
            <div ref={demoEndRef} />
          </div>
        </section>
      </main>
    </div>
  );
}
