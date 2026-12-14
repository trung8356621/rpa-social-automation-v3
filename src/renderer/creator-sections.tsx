import { useEffect, useRef, useState } from "react";
import type { AppPage, Command, Flow, LocalSite, State } from "../shared/contracts";
import type { ResearchEvent, SiteKnowledgeVersion } from "../shared/site-knowledge";
import { domRectToShellBounds } from "../shared/collector-browser-host";
import { readAdminUiZoom } from "./ui-zoom";
import { CollectionPlanView, DomStepDetails, KnowledgeVersions, ResearchHistory, RuntimeInspector } from "./knowledge-visibility";
import { LocalSites } from "./local-sites";
import { SiteResearch } from "./site-research";

type Invoke = <T>(command: Command) => Promise<T>;
type Shared = { state: State; invoke: Invoke; locked: boolean; onState: (state: State) => void };

export function CreatorSections({ page, navigate, locked }: { page: AppPage; navigate: (page: AppPage) => void; locked: boolean }) {
  const section = page === "site-research" ? page : ["creator", "script-library", "script-authoring", "test-lab", "test-case", "scenarios"].includes(page)
    ? "script-library" : page;
  return <nav className="creator-sections" aria-label="Creator sections">
    <strong>RPA Creator V3</strong>
    <button disabled={locked} aria-current={page === "agent-workspace" ? "page" : undefined} onClick={() => navigate("agent-workspace")}>Agent Workspace</button>
    <button disabled={locked} aria-current={page !== "agent-workspace" && section === "site-knowledge" ? "page" : undefined} onClick={() => navigate("site-knowledge")}>Site Management</button>
    <button disabled={locked} aria-current={section === "site-research" ? "page" : undefined} onClick={() => navigate("site-research")}>Site Research</button>
    <button disabled={locked} aria-current={section === "script-library" ? "page" : undefined} onClick={() => navigate("script-library")}>Script Creator</button>
    <button className="creator-advanced-link" disabled={locked} aria-current={page === "settings" ? "page" : undefined} onClick={() => navigate("settings")}>Advanced</button>
  </nav>;
}

export function SiteManagement({ state, invoke, locked, onState, activeSite, selectSite, research, openScript }: Shared & {
  activeSite: string; selectSite: (key: string) => void; research: (site: LocalSite) => void; openScript: (id: string) => void;
}) {
  const sites = state.localCatalog?.sites ?? [];
  const selected = sites.find(site => site.key === activeSite) ?? sites[0];
  const [manage, setManage] = useState(false);
  const actions = state.localCatalog?.actions.filter(action => action.siteKey === selected?.key) ?? [];
  return <section className="creator-page" aria-label="Site Management">
    <header className="creator-page-heading"><div><h1>Site Management</h1><p>Chọn Site để xem các Action và Script đang có.</p></div>
      <button disabled={locked} aria-pressed={manage} onClick={() => setManage(!manage)}>{manage ? "Xong" : "Quản lý Site và Action"}</button>
    </header>
    {manage ? <div className="creator-card"><LocalSites key={selected?.key ?? ""} initialSiteKey={selected?.key} state={state}
      invoke={invoke} locked={locked} onState={onState} open={openScript} showBrowser={key => {
        const site = sites.find(item => item.key === key);
        if (site) research(site);
      }} /></div> : <div className="creator-overview-grid">
      <nav className="creator-card creator-list" aria-label="Sites">{sites.map(site =>
        <button key={site.key} aria-pressed={site.key === selected?.key} onClick={() => selectSite(site.key)}>{site.name}</button>)}
        {!sites.length && <p>Chưa có Site.</p>}
      </nav>
      {selected && <section className="creator-card">
        <div className="creator-page-heading"><div><h2>{selected.name}</h2><p className="creator-address">{selected.url}</p></div>
          <button className="primary" disabled={locked} onClick={() => research(selected)}>Nghiên cứu Site</button>
        </div>
        <h3>Actions và Scripts</h3>
        {!actions.length && <p>Chưa có Action. Bạn có thể nghiên cứu Site ngay.</p>}
        {actions.map(action => <article className="creator-action" key={action.key}>
          <h4>{action.name} <small>{action.capability === "collection" ? "Collection" : "Automation"}</small></h4>
          {state.flows.filter(flow => flow.localAction?.siteKey === selected.key && flow.localAction.key === action.key)
            .map(flow => <button key={flow.id} disabled={locked} onClick={() => openScript(flow.id)}>{flow.name}</button>)}
        </article>)}
      </section>}
    </div>}
  </section>;
}

export function ResearchWorkspace({ state, invoke, locked, onState, activeSite, research, opening, authoring = false }: Shared & {
  activeSite: string; research: (site: LocalSite) => void; opening: boolean; authoring?: boolean;
}) {
  const sites = state.localCatalog?.sites ?? [];
  const site = sites.find(item => item.key === activeSite);
  const flow = authoring ? state.flow : null;
  const [panel, setPanel] = useState<"discovery" | "map" | "history">("discovery");
  const [versions, setVersions] = useState<SiteKnowledgeVersion[]>([]);
  const [events, setEvents] = useState<ResearchEvent[]>([]);
  const [error, setError] = useState("");
  const host = useRef<HTMLDivElement>(null);
  const visible = !!site && panel === "discovery" && !opening;
  useEffect(() => {
    if (!visible || !host.current) {
      void invoke({ type: "researchBrowserHost", host: null }).catch(() => undefined);
      return;
    }
    const node = host.current;
    let frame = 0;
    let last = "";
    const publish = () => {
      frame = 0;
      const rect = node.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) return;
      const bounds = domRectToShellBounds(rect, readAdminUiZoom());
      const key = JSON.stringify(bounds);
      if (last === key) return;
      last = key;
      void invoke<State>({ type: "researchBrowserHost", host: bounds }).then(next => {
        if (node.isConnected && last === key) onState(next);
      }).catch(error => {
        if (node.isConnected && last === key) { last = ""; setError(String(error)); }
      });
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

  useEffect(() => {
    if (!site || panel === "discovery") return;
    let active = true;
    setError("");
    void Promise.all([invoke<SiteKnowledgeVersion[]>({type:"readSiteKnowledge",siteKey:site.key}),
      invoke<ResearchEvent[]>({type:"readSiteResearch",siteKey:site.key})]).then(([map, log]) => {
      if (active) { setVersions(map); setEvents(log); }
    }).catch(error => { if (active) setError(String(error)); });
    return () => { active = false; };
  }, [site?.key, panel, invoke]);

  return <section className="creator-page creator-research" aria-label={authoring ? "DOM Authoring" : "Site Research"}>
    <header className="creator-page-heading">
      <div><h1>{authoring ? "DOM Authoring" : "Site Research"}</h1><p>{authoring ? flow?.name : "Khảo sát giao diện trước khi tạo Script."}</p></div>
      {!authoring && <label>Site <select aria-label="Site nghiên cứu" value={site?.key ?? ""} disabled={locked || opening}
        onChange={event => { const next = sites.find(site => site.key === event.target.value); if (next) research(next); }}>
        <option value="" disabled>Chọn Site</option>
        {sites.map(site => <option key={site.key} value={site.key}>{site.name}</option>)}
      </select></label>}
    </header>
    <nav className="creator-local-tabs" aria-label="Research views">
      <button aria-pressed={panel === "discovery"} onClick={() => setPanel("discovery")}>DOM Discovery</button>
      <button aria-pressed={panel === "map"} onClick={() => setPanel("map")}>Global DOM Map</button>
      <button aria-pressed={panel === "history"} onClick={() => setPanel("history")}>Research History</button>
    </nav>
    {!site ? <p>Chọn Site đã lưu để bắt đầu.</p> : opening ? <p role="status">Đang mở {site.name}…</p> :
      panel === "discovery" ? <div className="creator-research-stage">
        <div className="creator-research-browser">
          <header><b>{site.name}</b><span className="creator-address">{state.url || site.url}</span></header>
          <div className="creator-browser-surface" ref={host} aria-label="Embedded Browser" />
        </div>
        <div className="creator-research-discovery" aria-label="Discovery workspace">
          {!state.visible && <p role="status">Đang gắn Embedded Browser…</p>}
          <SiteResearch key={site.key + (flow?.id ?? "")} siteKey={site.key} invoke={invoke} locked={locked || !state.visible}
            flow={flow} onState={onState} openInitially workspace />
        </div>
      </div> : <section className="creator-card creator-research-records">
        {panel === "map" ? <KnowledgeVersions versions={versions} /> : <ResearchHistory events={events} />}
      </section>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

export function ScriptLibrary({ state, invoke, locked, activeId, select, edit, author, testLab }: {
  state: State; invoke: Invoke; locked: boolean; activeId: string; select: (id: string) => void;
  edit: (id: string) => void; author: (flow: Flow) => void; testLab: () => void;
}) {
  const [tab, setTab] = useState<"overview" | "runtime">("overview");
  const scripts = state.flows.filter(flow => !!flow.localAction);
  const flow = scripts.find(item => item.id === activeId) ?? scripts.find(item => item.id === state.flow?.id) ?? scripts[0];
  const sites = state.localCatalog?.sites ?? [];
  const site = sites.find(site => site.key === flow?.localAction?.siteKey);
  const action = state.localCatalog?.actions.find(action => action.siteKey === site?.key && action.key === flow?.localAction?.key);
  const automation = flow?.resultType !== "collection";
  return <section className="creator-page" aria-label="Script Creator">
    <header className="creator-page-heading"><div><h1>Script Creator</h1><p>Chọn Script để xem quy trình, phiên bản và lịch sử.</p></div>
      <button disabled={locked} onClick={testLab}>Test Lab</button></header>
    <div className="creator-overview-grid">
      <nav className="creator-card creator-list" aria-label="Local Scripts">
        {sites.map(site => {
          const items = scripts.filter(flow => flow.localAction?.siteKey === site.key);
          return items.length > 0 && <section key={site.key}><h3>{site.name}</h3>
            {items.map(item => <button key={item.id} aria-pressed={flow?.id === item.id}
              onClick={() => { select(item.id); setTab("overview"); }}>{item.name}</button>)}
          </section>;
        })}
      </nav>
      {flow ? <div className="creator-card">
        <div className="creator-page-heading"><div><h2>{flow.name}</h2><p>{site?.name} · {action?.name} · {automation ? "Automation" : "Collection"}</p></div>
          <div className="creator-actions">
            <button className="primary" disabled={locked} onClick={() => edit(flow.id)}>{automation ? "Mở Step Editor" : "Mở workspace chạy"}</button>
            <button disabled={locked} onClick={() => author(flow)}>{automation ? "DOM Authoring" : "Chỉnh Collection Plan"}</button>
          </div>
        </div>
        <nav className="creator-local-tabs" aria-label="Script views">
          <button aria-pressed={tab === "overview"} onClick={() => setTab("overview")}>{automation ? "Automation Steps" : "Collection Plan"}</button>
          <button aria-pressed={tab === "runtime"} onClick={() => setTab("runtime")}>Runtime, Version &amp; History</button>
        </nav>
        {tab === "runtime" ? <RuntimeInspector key={flow.id} flow={flow} steps={state.steps} invoke={invoke} /> :
          automation ? <ol className="creator-step-overview">{flow.steps.map(ref => {
            const step = state.steps.find(step => step.id === ref.id && step.version === ref.version);
            return step && <li key={step.id}>
              <details><summary>{step.name} <small>v{step.version}</small></summary>
                {step.payload.dom ? <DomStepDetails step={step} flow={flow} /> :
                  <p>{step.payload.target ? "Visual / OCR target. Mở Step Editor để xem capture." : step.payload.action}</p>}
              </details>
            </li>;
          })}</ol> : <CollectionPlanView plan={flow.domCollection} />}
      </div> : <p>Chưa có Script. Tạo Action và Script từ Site Management.</p>}
    </div>
  </section>;
}
