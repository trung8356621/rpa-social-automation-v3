import { createServer } from "node:http";
import { once } from "node:events";
import { performance } from "node:perf_hooks";
import type { AgentActivity } from "../../shared/native-agent.js";
import type { createCreatorAuthoring } from "../qa/embedded-browser-mcp/authoring.js";
import type { QaBridgeSecurity } from "../qa/embedded-browser-mcp/security.js";

type Authoring = ReturnType<typeof createCreatorAuthoring>;
type Args = Record<string, unknown>;

const siteTools = new Set([
  "creator_site_discover", "creator_site_inspect", "creator_site_knowledge",
  "creator_site_save_knowledge", "creator_site_research_history",
]);
const scriptTools = new Set([
  "creator_save_dom_step", "creator_configure_dom_collection", "creator_local_runtime",
  "creator_local_run_history", "creator_validate_script", "creator_test_step",
]);
const setupTools = new Set([
  "creator_save_local_action", "creator_create_local_script", "creator_context",
]);

function resultDetail(tool: string, result: unknown): string {
  const data = result as Record<string, unknown> | null;
  if (tool === "creator_test_step" && Array.isArray(data?.results)) {
    const results = data.results as { status?: string; ok?: boolean }[];
    return results.map(row => {
      if (row.status && /^[A-Z_]{1,50}$/i.test(row.status)) return row.status;
      return row.ok === true ? "OK" : "FAILED";
    }).join(", ") || "No test results";
  }
  if (tool === "creator_site_save_knowledge" && typeof data?.version === "number") return `Knowledge v${data.version}`;
  if (Array.isArray(data?.regions)) return `${data.regions.length} DOM regions`;
  if (tool === "creator_save_dom_step" && Array.isArray(data?.steps)) return `${data.steps.length} saved step(s)`;
  return "Completed";
}

function displayLabel(tool: string, args: Args, result?: unknown) {
  const output = result as { region?: { name?: string }; regions?: { name?: string }[] } | undefined;
  const value = tool === "creator_site_inspect" ? output?.region?.name
    : tool === "creator_site_save_knowledge" ? output?.regions?.map(region => region.name).join(", ")
    : tool === "creator_site_discover" ? args.text : args.name;
  return typeof value === "string" ? value.slice(0, 180) : undefined;
}

export async function openRunMcp(options: {
  authoring: Authoring;
  security: QaBridgeSecurity;
  siteKey: string;
  guard: () => void;
  wait: () => Promise<void>;
  runId: () => string;
  emit: (activity: AgentActivity) => void;
}) {
  const { authoring, security, siteKey, guard } = options;
  const tools = authoring.tools.filter(tool => siteTools.has(tool.name) || scriptTools.has(tool.name) || setupTools.has(tool.name));
  const catalog = new Set(tools.map(tool => tool.name));
  let actionKey = "";
  let scriptId = "";
  let callId = 0;
  let busy = false;

  async function call(tool: string, args: Args) {
    guard();
    if (!catalog.has(tool)) throw Error("TOOL_DENIED");
    if (siteTools.has(tool) || ["creator_save_local_action", "creator_create_local_script"].includes(tool)) {
      if (args.siteKey !== siteKey) throw Error("SITE_SCOPE_DENIED");
    }
    if (scriptTools.has(tool) && (!scriptId || args.flowId !== scriptId)) throw Error("SCRIPT_SCOPE_DENIED");
    if (tool === "creator_context" && !scriptId) throw Error("SCRIPT_SCOPE_DENIED");
    if (tool === "creator_save_local_action" && (args.create !== true || actionKey)) throw Error("ACTION_SCOPE_DENIED");
    if (tool === "creator_create_local_script" && (!actionKey || args.actionKey !== actionKey || scriptId)) throw Error("ACTION_SCOPE_DENIED");
    if (tool === "creator_save_dom_step" && args.action !== "WAIT_VERIFY") throw Error("READ_ONLY_STEP_REQUIRED");
    if (tool === "creator_context" || tool === "creator_test_step") {
      const context = await authoring.call("creator_context", {}) as {
        script?: { id: string }; steps: { id: string; action: string }[];
      };
      guard();
      if (context.script?.id !== scriptId) throw Error("SCRIPT_SCOPE_DENIED");
      if (tool === "creator_context") return context;
      if (!context.steps.some(step => step.id === args.stepId && step.action === "WAIT_VERIFY")) throw Error("READ_ONLY_STEP_REQUIRED");
    }
    const result = await authoring.call(tool, args);
    if (tool === "creator_save_local_action") {
      actionKey = String(args.key);
      return { actionKey };
    }
    if (tool === "creator_create_local_script") {
      scriptId = (result as { script: { id: string } }).script.id;
    }
    return result;
  }

  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    if (req.url !== "/mcp" || req.method !== "POST" || req.headers.origin) {
      res.writeHead(403).end();
      return;
    }
    try { security.assertAuth(req.headers.authorization); }
    catch { res.writeHead(401).end(); return; }
    let requestBytes = 0;
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of req) {
        requestBytes += chunk.length;
        if (requestBytes > 65536) { res.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (request?.jsonrpc !== "2.0") { res.writeHead(400).end(); return; }
      const base = { jsonrpc: "2.0", id: request.id ?? null };
      if (request.method === "notifications/initialized") { res.writeHead(202).end(); return; }
      if (request.method === "initialize") {
        res.end(JSON.stringify({ ...base, result: { protocolVersion: "2025-03-26",
          serverInfo: { name: "rpa-authoring", version: "1.0.0" }, capabilities: { tools: {} } } }));
        return;
      }
      if (request.method === "tools/list") { res.end(JSON.stringify({ ...base, result: { tools } })); return; }
      if (request.method === "ping") { res.end(JSON.stringify({ ...base, result: {} })); return; }
      if (request.method !== "tools/call") {
        res.end(JSON.stringify({ ...base, error: { code: -32601, message: "Method not found" } }));
        return;
      }
      const requested = request.params?.name;
      const tool = typeof requested === "string" && catalog.has(requested) ? requested : "unknown";
      const input = request.params?.arguments;
      const args = input && typeof input === "object" && !Array.isArray(input) ? input as Args : {};
      const invalid = input !== undefined && args !== input;
      const detail = [args.highlight === true ? "Highlight" : "", args.ref ?? args.snapshotRevision ?? args.stepId ?? ""]
        .filter(value => typeof value === "string" && /^[\w-]{1,100}$/.test(value)).join(" · ");
      const start = performance.now();
      const activity = { runId: options.runId(), callId: ++callId, tool, requestBytes };
      const emit = (status: AgentActivity["status"], text: string, responseBytes?: number, label?: string) =>
        options.emit({ ...activity, status, at: new Date().toISOString(), detail: text, label,
          ...(responseBytes === undefined ? {} : { responseBytes, elapsedMs: Math.round(performance.now() - start) }) });
      let held = false;
      try {
        await options.wait();
        if (busy) throw Error("AUTHORING_BUSY");
        busy = held = true;
        const data = await (async () => {
          emit("started", detail || tool, undefined, displayLabel(tool, args));
          if (invalid) throw Error("INVALID_ARGUMENT");
          return call(tool, args);
        })();
        const body = JSON.stringify({ ...base, result: { content: [{ type: "text", text: JSON.stringify(data) }] } });
        const summary = resultDetail(tool, data);
        const results = (data as { results?: { ok?: boolean; clickSent?: boolean }[] })?.results;
        const failed = tool === "creator_test_step" && !(results?.length && results.every(row => row.ok === true && !row.clickSent));
        emit(failed ? "failed" : "completed", summary, Buffer.byteLength(body), displayLabel(tool, args, data));
        res.end(body);
      } catch (error) {
        const raw = (error as Error).message;
        const code = /^[A-Z_]{3,70}/.exec(raw)?.[0] || "TOOL_FAILED";
        const body = JSON.stringify({ ...base, result: { isError: true, content: [{ type: "text", text: code }] } });
        emit(/DENIED|REQUIRED|STOPPED/.test(code) ? "denied" : "failed", code, Buffer.byteLength(body));
        res.end(body);
      } finally { if (held) busy = false; }
    } catch { if (!res.headersSent) res.writeHead(400); res.end(); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("MCP_LISTEN_FAILED");
  return {
    entry: { type: "http", name: "rpa-authoring", url: `http://127.0.0.1:${address.port}/mcp`,
      headers: [{ name: "Authorization", value: `Bearer ${security.token}` }, { name: "X-RPA-Site-Key", value: siteKey }] },
    close() { security.revoke(); server.close(); server.closeAllConnections(); },
  };
}
