import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, appendFile } from "node:fs/promises";
import path from "node:path";
import type { AgentActivity, AgentModel, AgentRequest, AgentSnapshot, ProviderInfo } from "../../shared/native-agent.js";
import { createCreatorAuthoring, type CreatorAuthoringAdapter } from "../qa/embedded-browser-mcp/authoring.js";
import { createQaBridgeSecurity, newBridgeToken, type QaBridgeSecurity } from "../qa/embedded-browser-mcp/security.js";
import { openRunMcp } from "./mcp.js";

const require = createRequire(import.meta.url);
const emptyMetrics = () => ({ toolCalls: 0, requestBytes: 0, responseBytes: 0, permissionDenials: 0 });
type Event = { type: string; text?: string; configOptions?: unknown; used?: number; size?: number };
type Connection = {
  start(): Promise<{ authMethods: { id: string }[] }>;
  authenticate(id: string): Promise<void>;
  newSession(options: { cwd: string; mcpServers: unknown[] }): Promise<{ sessionId: string; configOptions: unknown }>;
  setConfigOption(session: string, id: string, value: string): Promise<unknown>;
  on(event: "session-event", cb: (session: string, event: Event) => void): void;
  prompt(session: string, prompt: string): Promise<{ stopReason?: string }>;
  cancel(session: string): boolean;
  stop(): void;
};
type Provider = {
  id: string; label: string; preferredAuthMethodId?: string;
  connect(detected: object, policy: () => object): Connection;
};
const { buildProviders, AGY_SECURITY, CODEX_SECURITY, OPENCODE_SECURITY } = require("./acp-foundation/providers.cjs");
const { securityGate, STATUS } = require("./acp-foundation/provider-status.cjs");
const { pickModelThought } = require("./acp-foundation/provider-session-config.cjs") as {
  pickModelThought(value: unknown): { model?: { id: string; currentValue?: string; options: AgentModel[] } };
};

type LiveSession = {
  connection: Connection;
  id: string;
  modelId: string;
  close?: () => void;
  guard: () => void;
  wake?: () => void;
};

export class NativeAgentService {
  private providers: Provider[];
  private session?: LiveSession;
  private pendingApproval?: (allow: boolean) => void;
  private startedAt = 0;
  private logWrites = Promise.resolve();
  private choosingModel = false;
  private view: AgentSnapshot;
  constructor(private options: {
    dir: string;
    mockEnabled: boolean;
    adapter: CreatorAuthoringAdapter;
    host: (security: QaBridgeSecurity, evidenceDir: string) => NonNullable<ReturnType<NonNullable<CreatorAuthoringAdapter["host"]>>>;
    emit: (snapshot: AgentSnapshot) => void;
    readModel: () => string;
    writeModel: (value: string) => void;
  }) {
    this.providers = buildProviders({ settings: () => ({}), runtimeDir: options.dir, devMock: options.mockEnabled });
    const findings: Record<string, unknown> = {
      "google-antigravity": AGY_SECURITY, "openai-codex": CODEX_SECURITY, opencode: OPENCODE_SECURITY,
    };
    const providers = this.providers.map((provider): ProviderInfo => {
      if (provider.id === "mock-acp") return { id: provider.id, label: provider.label, status: STATUS.AVAILABLE };
      const gate = findings[provider.id] ? securityGate(findings[provider.id]) : null;
      return { id: provider.id, label: provider.label,
        status: gate?.status ?? (provider.id === "anthropic-claude-code" ? STATUS.POLICY_BLOCKED : STATUS.SECURITY_BLOCKED),
        reason: gate?.reason ?? "Provider chưa được phép chạy trong Creator." };
    });
    this.view = { providers, providerId: "", models: [], model: "", phase: "idle",
      siteKey: "", runId: "", messages: [], activity: [], metrics: emptyMetrics() };
  }

  async request(request: AgentRequest) {
    switch (request.type) {
      case "state": break;
      case "connect": await this.connect(request.providerId, request.siteKey); break;
      case "model": await this.chooseModel(request.value); break;
      case "prompt": this.prompt(request.text); break;
      case "confirm":
        if (request.id === this.view.confirmation?.id && typeof request.allow === "boolean")
          this.pendingApproval?.(request.allow);
        break;
      case "pause":
        if (this.view.phase === "running" && !this.view.confirmation) this.update({ phase: "paused" });
        break;
      case "resume":
        if (this.view.phase === "paused") {
          this.update({ phase: "running" });
          this.session?.wake?.();
        }
        break;
      case "stop": this.stop(); break;
      default: throw Error("INVALID_AGENT_REQUEST");
    }
    return this.view;
  }

  stop() {
    const session = this.session;
    if (!session) return;
    this.session = undefined;
    session.close?.();
    session.wake?.();
    this.pendingApproval?.(false);
    if (session.id) session.connection.cancel(session.id);
    session.connection.stop();
    this.update({ phase: "stopped", confirmation: undefined,
      ...(this.startedAt ? { elapsedMs: Date.now() - this.startedAt } : {}) });
  }

  private update(patch: Partial<AgentSnapshot>) {
    this.view = { ...this.view, ...patch };
    this.options.emit(this.view);
  }

  private async connect(providerId: string, siteKey: string) {
    if (this.session) throw Error("STOP_CURRENT_SESSION");
    const provider = this.providers.find(item => item.id === providerId);
    const status = this.view.providers.find(item => item.id === providerId)?.status;
    // Real providers stay disabled at the process boundary, even if a UI is modified.
    if (!provider || providerId !== "mock-acp" || !this.options.mockEnabled || status !== STATUS.AVAILABLE)
      throw Error(status?.toUpperCase() ?? "PROVIDER_UNAVAILABLE");
    const { adapter, dir } = this.options;
    const initial = adapter.state();
    const site = initial.localCatalog?.sites.find(item => item.key === siteKey);
    if (!site || initial.appPage !== "agent-workspace" || !initial.visible) throw Error("OPEN_QA_SITE_IN_AGENT_WORKSPACE");
    const page = new URL(initial.url);
    const siteUrl = new URL(site.url);
    if (page.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(page.hostname) ||
        page.username || page.password || page.origin !== siteUrl.origin || (site.browserSessionId && initial.activeBrowserSessionId !== site.browserSessionId))
      throw Error("QA_SITE_SCOPE_REQUIRED");
    const browserKey = adapter.browserKey();
    const runId = randomUUID();
    this.startedAt = 0;
    const connection = provider.connect({}, () => ({}));
    const live: LiveSession = { connection, id: "", modelId: "", guard: () => {
      const state = adapter.state();
      if (this.session !== live) throw Error("RUN_STOPPED");
      if (state.appPage !== "agent-workspace" || !state.visible || adapter.browserKey() !== browserKey)
        throw Error("BROWSER_SCOPE_CHANGED");
    } };
    this.session = live;
    this.update({ providerId, siteKey, runId, phase: "connecting", messages: [], models: [], model: "",
      activity: [], metrics: emptyMetrics(), contextUsage: undefined, error: undefined, elapsedMs: undefined });
    try {
      await mkdir(dir, { recursive: true });
      const security = createQaBridgeSecurity({ enabled: true, token: newBridgeToken(),
        allowlist: [page.origin], auditPath: path.join(dir, "bridge.ndjson") });
      const host = this.options.host(security, path.join(dir, "evidence"));
      const authoring = createCreatorAuthoring({ ...adapter, host: () => host,
        assertWritable: (local) => { live.guard(); adapter.assertWritable(local); },
        confirm: (title, detail) => this.confirm(live, title, detail),
      }, security);
      const mcp = await openRunMcp({ authoring, security, siteKey,
        guard: () => {
          live.guard();
          if (this.view.phase !== "running") throw Error("RUN_NOT_RUNNING");
        },
        wait: async () => {
          if (this.view.phase === "paused") {
            if (live.wake) throw Error("AUTHORING_BUSY");
            await new Promise<void>(resolve => { live.wake = resolve; });
            live.wake = undefined;
          }
        },
        runId: () => runId, emit: activity => this.record(activity),
      });
      live.close = mcp.close;
      live.guard();
      connection.on("session-event", (id, event) => {
        if (this.session !== live || live.id !== id) return;
        if (event.type === "message.delta" && typeof event.text === "string") {
          const messages = [...this.view.messages];
          const last = messages.at(-1);
          if (last?.role === "assistant") messages[messages.length - 1] = { ...last, text: (last.text + event.text).slice(0, 16000) };
          else messages.push({ role: "assistant", text: event.text.slice(0, 16000) });
          this.update({ messages });
        }
        if (event.type === "config.updated") this.applyCatalog(live, event.configOptions);
        if (event.type === "permission.denied") {
          this.update({ metrics: { ...this.view.metrics, permissionDenials: this.view.metrics.permissionDenials + 1 } });
        }
        if (event.type === "usage.updated" && Number.isFinite(event.used) && Number.isFinite(event.size)) {
          this.update({ contextUsage: { used: event.used!, size: event.size! } });
        }
      });
      const info = await connection.start();
      const authId = provider.preferredAuthMethodId;
      if (!authId || authId !== "oauth-personal" || !info.authMethods.some(method => method.id === authId))
        throw Error("APPROVED_AUTH_UNAVAILABLE");
      live.guard();
      await connection.authenticate(authId);
      live.guard();
      const created = await connection.newSession({ cwd: dir, mcpServers: [mcp.entry] });
      live.guard();
      live.id = created.sessionId;
      this.applyCatalog(live, created.configOptions);
      const saved = this.options.readModel();
      if (live.modelId && saved && this.view.models.some(model => model.value === saved)) {
        const options = await connection.setConfigOption(live.id, live.modelId, saved);
        live.guard();
        this.applyCatalog(live, options);
        if (this.view.model !== saved) throw Error("MODEL_SELECTION_UNCONFIRMED");
      }
      this.update({ phase: "ready" });
    } catch {
      live.close?.();
      connection.stop();
      if (this.session === live) {
        this.session = undefined;
        this.update({ phase: "failed", error: "ACP_CONNECT_FAILED" });
      }
    }
  }

  private applyCatalog(live: LiveSession, raw: unknown) {
    const { model } = pickModelThought(raw);
    live.modelId = model?.id ?? "";
    this.update({ models: model?.options.map(({ value, name }) => ({ value, name })) ?? [],
      model: model?.currentValue ?? "" });
  }

  private async chooseModel(value: string) {
    const live = this.session;
    if (!live?.modelId || !["ready", "completed"].includes(this.view.phase) || this.choosingModel ||
        !this.view.models.some(model => model.value === value)) throw Error("MODEL_UNAVAILABLE");
    live.guard();
    this.choosingModel = true;
    try {
      const options = await live.connection.setConfigOption(live.id, live.modelId, value);
      live.guard();
      this.applyCatalog(live, options);
      if (this.view.model !== value) throw Error("MODEL_SELECTION_UNCONFIRMED");
      this.options.writeModel(value);
    } finally { this.choosingModel = false; }
  }

  private prompt(text: string) {
    const live = this.session;
    if (!live || !["ready", "completed"].includes(this.view.phase) || this.choosingModel) throw Error("SESSION_NOT_READY");
    if (typeof text !== "string" || !text.trim() || text.length > 4000) throw Error("INVALID_PROMPT");
    live.guard();
    this.startedAt = Date.now();
    this.update({ phase: "running", error: undefined, elapsedMs: undefined,
      messages: [...this.view.messages, { role: "user", text }] });
    void this.runPrompt(live, text);
  }

  private async runPrompt(live: LiveSession, text: string) {
    try {
      const result = await live.connection.prompt(live.id, text);
      live.guard();
      this.update({ phase: result.stopReason === "cancelled" ? "stopped" : "completed", elapsedMs: Date.now() - this.startedAt });
    } catch {
      if (this.session === live) {
        this.stop();
        this.update({ phase: "failed", error: "ACP_RUN_FAILED" });
      }
    }
  }

  private confirm(live: LiveSession, title: string, detail: string) {
    live.guard();
    if (this.view.phase !== "running" || this.pendingApproval) return Promise.resolve(false);
    return new Promise<boolean>(resolve => {
      const timer = setTimeout(() => this.pendingApproval?.(false), 90000);
      this.pendingApproval = allow => {
        clearTimeout(timer);
        this.pendingApproval = undefined;
        this.update({ confirmation: undefined });
        resolve(allow && this.session === live && this.view.phase === "running");
      };
      this.update({ confirmation: { id: randomUUID(), title, detail } });
    });
  }

  private record(entry: AgentActivity) {
    const { label: _displayOnly, ...audit } = entry;
    this.logWrites = this.logWrites.then(() => appendFile(path.join(this.options.dir, `${entry.runId}.ndjson`), JSON.stringify(audit) + "\n"))
      .catch(() => { if (entry.runId === this.view.runId) this.update({ error: "ACTIVITY_LOG_WRITE_FAILED" }); });
    if (entry.runId !== this.view.runId) return;
    const metrics = this.view.metrics;
    this.update({ activity: [...this.view.activity, entry].slice(-300), metrics: entry.status === "started" ? metrics : {
      toolCalls: metrics.toolCalls + 1,
      requestBytes: metrics.requestBytes + entry.requestBytes,
      responseBytes: metrics.responseBytes + (entry.responseBytes ?? 0),
      permissionDenials: metrics.permissionDenials,
    } });
  }
}
