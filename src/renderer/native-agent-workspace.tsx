import { useEffect, useRef, useState } from "react";
import type { Command, LocalSite, State } from "../shared/contracts";
import { domRectToShellBounds } from "../shared/collector-browser-host";
import type { AgentRequest, AgentSnapshot } from "../shared/native-agent";
import { readAdminUiZoom } from "./ui-zoom";
import "./native-agent-workspace.css";

declare global {
  interface Window {
    creatorAgent?: {
      request: (request: AgentRequest) => Promise<AgentSnapshot>;
      subscribe: (callback: (snapshot: AgentSnapshot) => void) => () => void;
    };
  }
}

const toolLabels: Record<string, string> = {
  creator_site_discover: "DOM Discovery",
  creator_site_inspect: "DOM Inspection",
  creator_site_save_knowledge: "Save Site Knowledge",
  creator_save_local_action: "Create Action",
  creator_create_local_script: "Create Script",
  creator_save_dom_step: "Create DOM Target and Step",
  creator_test_step: "Test Step",
  unknown: "Tool outside allowlist",
};

export function NativeAgentWorkspace({ state, invoke, onState, activeSite, opening, openSite }: {
  state: State;
  invoke: <T>(command: Command) => Promise<T>;
  onState: (state: State) => void;
  activeSite: string;
  opening: boolean;
  openSite: (site: LocalSite) => void;
}) {
  const api = window.creatorAgent;
  const [snapshot, setSnapshot] = useState<AgentSnapshot>();
  const [providerId, setProviderId] = useState("");
  const [prompt, setPrompt] = useState("");
  const [error, setError] = useState("");
  const host = useRef<HTMLDivElement>(null);
  const sites = state.localCatalog?.sites ?? [];
  const site = sites.find(item => item.key === activeSite);
  const visible = !!site && !opening;

  useEffect(() => {
    if (!api) return;
    let active = true;
    const unsubscribe = api.subscribe(setSnapshot);
    void api.request({ type: "state" }).then(next => { if (active) setSnapshot(next); })
      .catch(() => { if (active) setError("Không đọc được trạng thái Agent Workspace."); });
    return () => { active = false; unsubscribe(); };
  }, [api]);

  useEffect(() => {
    const node = host.current;
    if (!node || !visible) {
      void invoke({ type: "researchBrowserHost", host: null }).catch(() => undefined);
      return;
    }
    let frame = 0;
    let last = "";
    const publish = () => {
      frame = 0;
      const rect = node.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) return;
      const bounds = domRectToShellBounds(rect, readAdminUiZoom());
      const key = JSON.stringify(bounds);
      if (key === last) return;
      last = key;
      void invoke<State>({ type: "researchBrowserHost", host: bounds }).then(next => {
        if (node.isConnected && key === last) onState(next);
      }).catch(() => { if (node.isConnected) setError("Không gắn được Embedded Browser."); });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(publish); };
    const observer = new ResizeObserver(schedule);
    observer.observe(node);
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [visible, invoke, onState]);

  async function send(request: AgentRequest) {
    if (!api) return;
    setError("");
    try {
      // Main emits the authoritative snapshot. Do not race it with a command response.
      await api.request(request);
      if (request.type === "prompt") setPrompt("");
    } catch (failure) { setError(String(failure)); }
  }

  const phase = snapshot?.phase ?? "idle";
  const connected = !["idle", "stopped", "failed"].includes(phase);
  const canPrompt = phase === "ready" || phase === "completed";
  const providers = snapshot?.providers ?? [];
  const provider = providers.find(item => item.id === (connected ? snapshot?.providerId : providerId)) ??
    providers.find(item => item.status === "available") ?? providers[0];
  const activity = snapshot?.activity ?? [];
  return <section className="creator-page creator-research native-agent-workspace" aria-label="Agent Workspace">
    <header className="creator-page-heading">
      <h1>Agent Workspace</h1>
      <label>Site <select aria-label="Agent Site" value={site?.key ?? ""} disabled={connected || opening}
        onChange={event => { const next = sites.find(item => item.key === event.target.value); if (next) openSite(next); }}>
        <option value="">Chọn Site</option>
        {sites.map(item => <option value={item.key} key={item.key}>{item.name}</option>)}
      </select></label>
    </header>
    <div className="creator-research-stage">
      <section className="creator-research-browser">
        <header><b>Embedded Browser</b><span className="creator-address">{site && (opening ? "Đang mở…" : state.url)}</span></header>
        {visible ? <div className="creator-browser-surface" ref={host} aria-label="Embedded Browser" /> :
          <p>Chọn Site đã lưu để mở trình duyệt.</p>}
      </section>
      <section className="native-agent-sidebar" aria-label="Chat và hoạt động">
        {!api && <p>Agent Workspace yêu cầu Creator Electron.</p>}
        <fieldset className="native-agent-settings">
          <legend>Provider Settings</legend>
          <label>Provider <select value={provider?.id ?? ""} disabled={connected}
            onChange={event => setProviderId(event.target.value)}>
            {providers.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
          </select></label>
          <label>Model <select value={snapshot?.model ?? ""} disabled={!canPrompt}
            onChange={event => void send({ type: "model", value: event.target.value })}>
            {!snapshot?.models.length && <option value="">—</option>}
            {snapshot?.models.map(model => <option value={model.value} key={model.value}>{model.name}</option>)}
          </select></label>
          {provider?.status !== "available" && provider &&
            <p>{provider.status.toUpperCase()} · {provider.reason}</p>}
          {!connected && <button disabled={provider?.status !== "available" || !site || !state.visible || opening}
            onClick={() => provider && site && void send({ type: "connect", providerId: provider.id, siteKey: site.key })}>Kết nối</button>}
        </fieldset>
        <div className="native-agent-controls">
          <output aria-label="Trạng thái Agent">{phase}</output>
          {phase === "running" && <button disabled={!!snapshot?.confirmation} onClick={() => void send({ type: "pause" })}>Tạm dừng</button>}
          {phase === "paused" && <button onClick={() => void send({ type: "resume" })}>Tiếp tục</button>}
          {connected && <button onClick={() => void send({ type: "stop" })}>Dừng</button>}
        </div>
        <div aria-label="Agent Chat" className="native-agent-chat" aria-live="polite">
          {snapshot?.messages.map((message, index) => <p key={index}>
            <b>{message.role === "user" ? "Bạn" : "Agent"}</b> {message.text}
          </p>)}
        </div>
        <form className="native-agent-prompt" onSubmit={event => { event.preventDefault(); void send({ type: "prompt", text: prompt }); }}>
          <textarea aria-label="Yêu cầu cho Agent" maxLength={4000} value={prompt}
            disabled={!canPrompt} onChange={event => setPrompt(event.target.value)} />
          <button disabled={!canPrompt || !prompt.trim()}>Gửi</button>
        </form>
        {snapshot?.confirmation && <section className="native-agent-confirmation" aria-label="Confirmation Request">
          <b>{snapshot.confirmation.title}</b>
          <p>{snapshot.confirmation.detail}</p>
          <button onClick={() => void send({ type: "confirm", id: snapshot.confirmation!.id, allow: false })}>Từ chối</button>
          <button onClick={() => void send({ type: "confirm", id: snapshot.confirmation!.id, allow: true })}>Xác nhận</button>
        </section>}
        {(error || snapshot?.error) && <p role="alert">{error || snapshot?.error}</p>}
        <section className="native-agent-activity" aria-label="Activity Timeline">
          <h2>Activity Timeline</h2>
          {snapshot?.runId && <p className="native-agent-metrics">
            Run ID <code>{snapshot.runId}</code><br />
            {snapshot.metrics.toolCalls} lượt gọi · {snapshot.metrics.requestBytes} B gửi · {snapshot.metrics.responseBytes} B nhận · 0 screenshot
            {snapshot.metrics.permissionDenials > 0 && ` · ${snapshot.metrics.permissionDenials} yêu cầu quyền ACP bị từ chối`}
            {snapshot.contextUsage && ` · context ${snapshot.contextUsage.used}/${snapshot.contextUsage.size} token`}
            {snapshot.elapsedMs !== undefined && ` · ${(snapshot.elapsedMs / 1000).toFixed(2)} s`}
          </p>}
          <ol aria-label="Tool calls" aria-live="polite">
            {[...activity].reverse().map(entry => <li key={`${entry.callId}-${entry.status}`}>
              <b>{entry.tool === "creator_site_inspect" && (entry.detail.startsWith("Highlight") || activity.some(row => row.callId === entry.callId && row.detail.startsWith("Highlight"))) ? "DOM Highlight" : toolLabels[entry.tool] ?? entry.tool}</b>
              <span> {entry.status} · {entry.detail}{entry.label && ` · ${entry.label}`}</span>
            </li>)}
          </ol>
        </section>
      </section>
    </div>
  </section>;
}
