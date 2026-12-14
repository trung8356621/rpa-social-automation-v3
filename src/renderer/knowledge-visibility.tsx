import { useEffect, useState } from "react";
import type { Command, Flow, State, Step } from "../shared/contracts";
import type { DomCollectionPlan, DomLocator, ResearchEvent, SiteKnowledgeVersion } from "../shared/site-knowledge";
import type { LocalRuntimePackage } from "../main/local-runtime";

type Invoke = <T>(command: Command) => Promise<T>;
const eventLabels: Record<ResearchEvent["kind"], string> = {
  discovery: "DOM Discovery", selection: "Confirmed regions", target: "Captured target",
  verification: "Captured verification", step: "Saved DOM Step",
};

export function ResearchHistory({ events }: { events: ResearchEvent[] }) {
  return events.length ? <ol className="knowledge-history">{events.slice().reverse().map((event, index) =>
    <li key={index}>
      <b>{eventLabels[event.kind]}</b> · {new Date(event.at).toLocaleString()} · {event.actor}
      {event.name && <> · {event.name}</>}
      {event.version !== undefined && <> · v{event.version}</>}
      {event.page && <div className="knowledge-path">{event.page}</div>}
      {event.query && <p>Search <q>{event.query}</q></p>}
      {event.observation && <details><summary>Diagnostics</summary><small>Observation {event.observation}
        {event.verificationObservation && <> · verification {event.verificationObservation}</>}</small></details>}
      {event.regions && <details><summary>{event.regions.length} {event.kind === "discovery" ? "discovered" : "recorded"} regions</summary>
        <ul>{event.regions.map((region, i) => <li key={i}>{region.name || region.role} · {region.role}
          {region.scope && <> · in {region.scope.name || region.scope.role}</>}</li>)}</ul>
      </details>}
    </li>)}</ol> : <p className="hint">No research events recorded. Earlier saved versions are listed separately.</p>;
}

export function KnowledgeVersions({ versions }: { versions: SiteKnowledgeVersion[] }) {
  if (!versions.length) return <p className="hint">No confirmed regions saved.</p>;
  return <div className="knowledge-history">{versions.slice().reverse().map(version => <article key={version.version}>
    <h3>Version {version.version}</h3>
    <small>{new Date(version.createdAt).toLocaleString()} · {version.actor}</small>
    <p className="knowledge-path">{version.page}</p>
    <ul>{version.regions.map((region, index) => <li key={index}><b>{region.name || region.role}</b> · {region.role}
      {region.scope && <> · in {region.scope.name || region.scope.role}</>}</li>)}</ul>
  </article>)}</div>;
}

export function SiteKnowledgeLibrary({ state, invoke, locked, open, onState }: {
  state: State; invoke: Invoke; locked: boolean; open: (siteKey: string) => void; onState: (state: State) => void;
}) {
  const sites = state.localCatalog?.sites ?? [];
  const [selected, select] = useState("");
  const [versions, setVersions] = useState<SiteKnowledgeVersion[]>([]);
  const [events, setEvents] = useState<ResearchEvent[]>([]);
  const [tab, setTab] = useState<"map" | "history">("map");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const site = sites.find(entry => entry.key === selected) ?? sites[0];
  useEffect(() => {
    if (!site) return;
    let active = true;
    setError("");
    setLoading(true);
    setVersions([]);
    setEvents([]);
    Promise.all([
      invoke<SiteKnowledgeVersion[]>({ type: "readSiteKnowledge", siteKey: site.key }),
      invoke<ResearchEvent[]>({ type: "readSiteResearch", siteKey: site.key }),
    ]).then(([map, history]) => {
      if (active) { setVersions(map); setEvents(history); }
    }).catch(error => { if (active) setError(String(error)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [site?.key, invoke]);

  return <section className="app-page knowledge-library" aria-label="Site Knowledge">
    <header className="page-heading"><h1>Site Knowledge</h1></header>
    <div className="knowledge-library-grid">
      <nav aria-label="Local Sites">{sites.map(entry =>
        <button key={entry.key} aria-pressed={entry.key === site?.key} onClick={() => select(entry.key)}>{entry.name}</button>)}</nav>
      {site ? <main>
        <h2>{site.name}</h2>
        <p className="knowledge-path">{site.url}</p>
        <button disabled={locked || busy} onClick={() => void (async () => {
          setBusy(true);
          setError("");
          try {
            if (site.browserSessionId && site.browserSessionId !== state.activeBrowserSessionId)
              await invoke<State>({ type: "switchBrowserSession", id: site.browserSessionId });
            onState(await invoke<State>({ type: "navigate", url: site.url }));
            open(site.key);
          } catch (error) { setError(String(error)); }
          finally { setBusy(false); }
        })()}>Open live DOM research</button>
        <div className="knowledge-tabs">
          <button aria-pressed={tab === "map"} onClick={() => setTab("map")}>Global DOM Map</button>
          <button aria-pressed={tab === "history"} onClick={() => setTab("history")}>Research History</button>
        </div>
        {loading ? <p role="status">Loading Site Knowledge…</p> : tab === "map"
          ? <KnowledgeVersions versions={versions} /> : <ResearchHistory events={events} />}
      </main> : <p>Create a Local Site in Scripts to start research.</p>}
    </div>
    {error && <p role="alert">{error}</p>}
  </section>;
}

export function LocatorDetails({ locator }: { locator: DomLocator }) {
  return <dl className="locator-details">
    <dt>Role</dt><dd>{locator.role}</dd>
    <dt>Name</dt><dd>{locator.name || "Any name"}</dd>
    <dt>Scope</dt><dd>{locator.scope ? [locator.scope.role, locator.scope.name].filter(Boolean).join(" · ") : "Document"}</dd>
    <dt>Details</dt><dd><details><summary>Advanced locator</summary>
      <p className="creator-address">{locator.page}</p>
      {locator.attribute && <p>{locator.attribute.name} = {locator.attribute.value}</p>}
      {locator.aliases?.length ? <p>Aliases: {locator.aliases.join(", ")}</p> : null}
    </details></dd>
  </dl>;
}

export function DomStepDetails({ step, flow }: { step: Step; flow?: Flow | null }) {
  const dom = step.payload.dom;
  if (!dom) return null;
  const variable = (id?: string) => flow?.variables?.find(item => item.id === id)?.key ?? id;
  return <section className="dom-step-details" aria-label="DOM Target Editor">
    <h2>{step.name}</h2>
    <p>{step.payload.action === "CLICK_TARGET" ? "Click" : step.payload.action === "CLICK_AND_TYPE" ? "Click and type" : "Verify"} · Step v{step.version} · Site Knowledge v{dom.knowledgeVersion}</p>
    <h3>DOM Target</h3>
    <LocatorDetails locator={dom.target} />
    {step.payload.variableId && <p>Input variable <b>{variable(step.payload.variableId)}</b></p>}
    {dom.verify && <><h3>Verification</h3><LocatorDetails locator={dom.verify.locator} />
      {dom.verifyVariableId ? <p>Expected value from <b>{variable(dom.verifyVariableId)}</b></p> :
        dom.verify.text ? <p>Expected text <q>{dom.verify.text}</q></p> : <p>Expected element to be present.</p>}</>}
  </section>;
}

export function CollectionPlanView({ plan }: { plan?: DomCollectionPlan }) {
  return <section className="dom-step-details" aria-label="Collection Plan">
    <h2>Collection Plan</h2>
    {plan ? <><p>Site Knowledge v{plan.knowledgeVersion} · Up to {plan.limit} records</p>
      <h3>Post cards</h3><LocatorDetails locator={plan.cards} />
      {plan.cardSelector && <details><summary>Advanced card locator</summary><code>{plan.cardSelector}</code></details>}
      <h3>Output fields</h3><ul>{plan.fields.map(field => <li key={field.key}>
        <b>{field.key}</b> · {field.mode}{field.required ? " · required" : ""}
        <details><summary>Advanced field locator</summary><code>{field.selector}</code>
        {field.contains && <> · contains <q>{field.contains}</q></>}
        {field.hrefContains && <> · link contains <q>{field.hrefContains}</q></>}
        {field.label && <> · label <q>{field.label}</q></>}</details>
      </li>)}</ul>
    </> : <p>Configure the card locator and output fields in live DOM research.</p>}
  </section>;
}

type RunEntry = { id?: string; runId?: string; stepId?: string; version?: number; status: string; reason?: string; finishedAt?: string; records?: number };
export function RuntimeInspector({ flow, steps, invoke }: { flow: Flow; steps: Step[]; invoke: Invoke }) {
  const [versions, setVersions] = useState<LocalRuntimePackage[]>([]);
  const [events, setEvents] = useState<ResearchEvent[]>([]);
  const [runs, setRuns] = useState<RunEntry[]>([]);
  const [version, setVersion] = useState<number>();
  const [expandedStep, setExpandedStep] = useState<string>();
  const [tab, setTab] = useState<"map" | "history">("map");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!flow.localAction) return;
    let active = true;
    Promise.all([
      invoke<LocalRuntimePackage[]>({ type: "readRuntimeVersions", flowId: flow.id }),
      invoke<ResearchEvent[]>({ type: "readSiteResearch", siteKey: flow.localAction.siteKey }),
      invoke<RunEntry[]>({ type: "readDomStepRuns", flowId: flow.id }),
      invoke<RunEntry[]>({ type: "localRunHistory", flowId: flow.id }),
    ]).then(([saved, research, stepRuns, caseRuns]) => {
      if (!active) return;
      setVersions(saved);
      setEvents(research.filter(event => !event.flowId || event.flowId === flow.id));
      setRuns([...caseRuns, ...stepRuns]);
    }).catch(error => { if (active) setError(String(error)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [flow.id, flow.localAction?.siteKey, invoke]);
  const runtime = versions.find(item => item.version === version) ?? versions.at(-1);
  const nameOf = (id: string, version?: number) => steps.find(step => step.id === id && step.version === version)?.name ?? "Saved Step";
  return <section className="dom-step-details" aria-label="Runtime and History">
    <div className="knowledge-tabs">
      <button aria-pressed={tab === "map"} onClick={() => setTab("map")}>Runtime DOM Map</button>
      <button aria-pressed={tab === "history"} onClick={() => setTab("history")}>Authoring History</button>
    </div>
    {loading && <p role="status">Loading saved data…</p>}
    {error && <p role="alert">{error}</p>}
    {!loading && !error && (tab === "map" ? <>
      {runtime ? <>
        <label>Version <select value={runtime.version} onChange={event => setVersion(Number(event.target.value))}>
          {versions.map(item => <option key={item.version} value={item.version}>v{item.version}</option>)}
        </select></label>
        <p>Compiled {new Date(runtime.createdAt).toLocaleString()}</p>
        <p className="knowledge-path">{runtime.startUrl}</p>
        <details><summary>Advanced package details</summary><p className="knowledge-path">Digest <code>{runtime.digest}</code></p></details>
        {runtime.collection ? <CollectionPlanView plan={runtime.collection} /> :
          runtime.steps.map(entry => {
            const open = entry.id === (expandedStep ?? runtime.steps[0]?.id);
            return <section key={entry.id}>
              <button aria-pressed={open} onClick={() => setExpandedStep(open ? "" : entry.id)}>
                {nameOf(entry.id, entry.version)} · v{entry.version}
              </button>
              {open && <DomStepDetails flow={flow} step={{ id: entry.id, version: entry.version, createdAt: runtime.createdAt,
                name: nameOf(entry.id, entry.version), payload: entry }} />}
            </section>;
          })}
      </> : <p>No compiled Runtime DOM Map has been saved.</p>}
    </> : <>
      <h3>Research and authoring events</h3>
      <ResearchHistory events={events} />
      <h3>Saved Step versions</h3>
      <ul>{steps.filter(step => flow.steps.some(ref => ref.id === step.id)).map(step =>
        <li key={step.id + ":" + step.version}>{step.name} · v{step.version} · {new Date(step.createdAt).toLocaleString()}</li>)}</ul>
      <h3>Recorded test results</h3>
      {runs.length ? <ul>{runs.map((run, i) => <li key={i}>
        {run.stepId ? nameOf(run.stepId, run.version) : "Run"} · {run.status}
        {run.reason && <> · {run.reason}</>}{run.records !== undefined && <> · {run.records} records</>}
        {run.finishedAt && <> · {new Date(run.finishedAt).toLocaleString()}</>}
        <details><summary>Diagnostics</summary><div className="knowledge-path">{run.runId ?? run.id}</div></details>
      </li>)}</ul> : <p>No test results recorded.</p>}
    </>)}
  </section>;
}
export function DomStepEditor({ step, flow, locked, save }: {
  step: Step; flow?: Flow | null; locked: boolean;
  save: (name: string, payload: Step["payload"]) => Promise<void>;
}) {
  const [edit, setEdit] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dom = step.payload.dom;
  if (!dom) return null;
  function fields(prefix: string, locator: DomLocator) {
    return <fieldset disabled={locked || saving}>
      <legend>{prefix === "target" ? "Target locator" : "Verification locator"}</legend>
      <label>Page <input name={prefix + "Page"} type="url" defaultValue={locator.page} required /></label>
      <label>Role <input name={prefix + "Role"} defaultValue={locator.role} required /></label>
      <label>Name <input name={prefix + "Name"} defaultValue={locator.name} /></label>
      <label>Scope role <input name={prefix + "ScopeRole"} defaultValue={locator.scope?.role} /></label>
      <label>Scope name <input name={prefix + "ScopeName"} defaultValue={locator.scope?.name} /></label>
    </fieldset>;
  }
  return <>
    <DomStepDetails step={step} flow={flow} />
    <button aria-pressed={edit} disabled={locked || saving} onClick={() => setEdit(!edit)}>Edit DOM locators</button>
    {edit && <form className="dom-step-details" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const value = (key: string) => String(form.get(key) ?? "").trim();
      const locator = (prefix: string, original: DomLocator): DomLocator => {
        const scopeRole = value(prefix + "ScopeRole");
        return { ...original, page: value(prefix + "Page"), role: value(prefix + "Role"), name: value(prefix + "Name"),
          scope: scopeRole ? { role: scopeRole, name: value(prefix + "ScopeName") } : undefined };
      };
      const payload = { ...step.payload, dom: { ...dom, target: locator("target", dom.target),
        verify: { ...dom.verify, locator: locator("verify", dom.verify.locator) } } };
      setError("");
      setSaving(true);
      void save(value("stepName"), payload).then(() => setEdit(false))
        .catch(error => setError(String(error))).finally(() => setSaving(false));
    }}>
      <label>Step name <input name="stepName" defaultValue={step.name} disabled={locked || saving} required /></label>
      {fields("target", dom.target)}
      {fields("verify", dom.verify.locator)}
      <button disabled={locked || saving}>Save new Step version</button>
    </form>}
    {error && <p role="alert">{error}</p>}
  </>;
}
