import { useEffect, useState } from "react";
import type { Command, Flow, State } from "../shared/contracts";
import type { Discovery, DiscoveryRegion, DomCollectionPlan, DomCollectionResult, DomLocator, SiteKnowledgeVersion } from "../shared/site-knowledge";

import { KnowledgeVersions } from "./knowledge-visibility";

type Props = { siteKey: string; invoke: <T>(command: Command) => Promise<T>; locked: boolean; openInitially?: boolean; workspace?: boolean; flow?: Flow | null; onState: (state: State) => void };

export function SiteResearch({ siteKey, invoke, locked, flow, onState, openInitially = false, workspace = false }: Props) {
  const [expanded, setExpanded] = useState(openInitially);
  const [edit, setEdit] = useState(false);
  const [query, setQuery] = useState("");
  const [snapshot, setSnapshot] = useState<Discovery>();
  const [refs, setRefs] = useState<string[]>([]);
  const [history, setHistory] = useState<SiteKnowledgeVersion[]>([]);
  const [focused, setFocused] = useState<DiscoveryRegion>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [target, setTarget] = useState<DomLocator>();
  const [verification, setVerification] = useState<DomLocator>();
  const [targetObservation, setTargetObservation] = useState<string>();
  const [verificationObservation, setVerificationObservation] = useState<string>();
  const [action, setAction] = useState<"CLICK_TARGET" | "CLICK_AND_TYPE" | "WAIT_VERIFY">("CLICK_TARGET");
  const [message, setMessage] = useState("");
  const [collection, setCollection] = useState<DomCollectionResult>();
  const disabled = locked || busy;
  const authoring = flow?.localAction?.siteKey === siteKey;
  const version = history.at(-1);
  const groups = new Map<string, DiscoveryRegion[]>();
  for (const region of snapshot?.regions ?? []) {
    const scope = region.scope ? [region.scope.name, region.scope.role].filter(Boolean).join(" · ") : "Page";
    if (!groups.has(scope)) groups.set(scope, []);
    groups.get(scope)!.push(region);
  }

  useEffect(() => {
    if (!expanded) return;
    let active = true;
    invoke<SiteKnowledgeVersion[]>({ type: "readSiteKnowledge", siteKey })
      .then(versions => { if (active) setHistory(versions); })
      .catch(error => { if (active) setError(String(error)); });
    return () => { active = false; };
  }, [expanded, siteKey, invoke]);

  async function capture(ref: string, purpose: "target" | "verification") {
    if (!snapshot) return;
    const { page, region } = await invoke<{ page: string; region: DiscoveryRegion }>({
      type: "inspectSiteDom", siteKey, revision: snapshot.revision, ref, highlight: true, purpose,
    });
    const testId = region.attributes["data-testid"];
    const locator: DomLocator = { page, role: region.role, name: region.name, scope: region.scope,
      ...(testId ? { attribute: { name: "data-testid", value: testId } } : {}) };
    if (purpose === "target") { setTarget(locator); setTargetObservation(snapshot.revision); }
    else { setVerification(locator); setVerificationObservation(snapshot.revision); }
  }

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  function discover(scope?: { revision: string; ref: string }) {
    void run(async () => {
      setSnapshot(await invoke<Discovery>({ type: "discoverSiteDom", siteKey, text: query, scope }));
      setRefs([]);
      setFocused(undefined);
    });
  }

  return <section className="site-knowledge">
    {!workspace && <button type="button" aria-pressed={expanded} onClick={() => {
      setExpanded(!expanded);
      setError("");
    }}>Site Knowledge</button>}
    {expanded && <>
    <form className="creator-discovery-search" onSubmit={event => { event.preventDefault(); discover(); }}>
      <label>Find text <input value={query} onChange={event => setQuery(event.target.value)} maxLength={96} /></label>
      <button disabled={disabled}>{query.trim() ? "Find" : "Discover regions"}</button>
    </form>
    {snapshot && <>
      {snapshot.truncated && <p>Showing a bounded snapshot.</p>}
      {snapshot.regions.length === 0 && <p>No matching visible regions.</p>}
      <h3>Discovered regions</h3>
      {[...groups].map(([scope, regions]) => <section key={scope} className="discovery-group">
      <h4>{scope}</h4>
      <ul>{regions.map(region => <li key={region.ref}>
        <label><input type="checkbox" disabled={disabled} checked={refs.includes(region.ref)}
          onChange={event => setRefs(event.target.checked ? [...refs, region.ref] : refs.filter(ref => ref !== region.ref))} />
          {region.name || region.role}</label>
        <button type="button" disabled={disabled} onClick={() => void run(async () => {
          const result = await invoke<{region: DiscoveryRegion}>({ type: "inspectSiteDom", siteKey,
            revision: snapshot.revision, ref: region.ref, highlight: true });
          setFocused(result.region);
        })}>Highlight</button>
        {authoring && <>
          <button type="button" aria-label={`Capture target ${region.name || region.role}`}
            disabled={disabled} onClick={() => void run(() => capture(region.ref, "target"))}>Capture target</button>
          <button type="button" aria-label={`Capture verification ${region.name || region.role}`}
            disabled={disabled} onClick={() => void run(() => capture(region.ref, "verification"))}>Verify with this</button>
        </>}
        <button type="button" disabled={disabled} onClick={() => discover({ revision: snapshot.revision, ref: region.ref })}>Inspect inside</button>
      </li>)}</ul></section>)}
      {focused?.ancestors && <details><summary>Advanced: DOM structure</summary>
        <p>Selected tag: {focused.attributes.tag}</p>
        <ul>{focused.ancestors.map(({ tag, role, attributes }, index) => <li key={index}>
          {tag} · {role} {Object.entries(attributes).map(([key, value]) => key + (value ? "=" + value : "")).join(" ")}
        </li>)}</ul></details>}
      {focused && <p>{focused.role} · {focused.actionable ? "Actionable" : "Not actionable"} · {Math.round(focused.bounds.width)} × {Math.round(focused.bounds.height)}</p>}
      <button disabled={disabled || !refs.length || refs.length > 20} onClick={() => void run(async () => {
        await invoke<SiteKnowledgeVersion>({ type: "saveSiteKnowledge", siteKey, revision: snapshot.revision, refs });
        setHistory(await invoke<SiteKnowledgeVersion[]>({ type: "readSiteKnowledge", siteKey }));
      })}>Save selected regions</button>
    </>}
    {authoring && flow?.resultType === "collection" && <div>
      <form onSubmit={event => {
        event.preventDefault();
        if (!flow || !snapshot || !version) return;
        const form = new FormData(event.currentTarget);
        const value = (key: string) => String(form.get(key) || "").trim();
        const fields: DomCollectionPlan["fields"] = [
          { key: "content", selector: value("content"), mode: "text", required: true, contains: value("marker") || undefined },
          { key: "permalink", selector: value("link"), mode: "link", hrefContains: value("linkPath") || undefined },
        ];
        const author = value("author");
        if (author) fields.push({ key: "author", selector: author, mode: "text", contains: value("authorFilter") || undefined });
        void run(async () => {
          onState(await invoke<State>({ type: "configureDomCollection", flowId: flow.id,
            plan: { cards: { page: snapshot.page, role: "region", name: "" }, cardSelector: value("card"),
              fields, limit: 10, knowledgeVersion: version.version, knowledgeDigest: version.digest } }));
          const pack = await invoke<{version: number}>({ type: "localRuntimePackage", flowId: flow.id, save: true });
          setMessage(`Collection Runtime DOM Map v${pack.version} saved.`);
        });
      }}>
        <label>Card selector <input name="card" required defaultValue={flow.domCollection?.cardSelector} /></label>
        <label>Content selector <input name="content" required defaultValue={flow.domCollection?.fields.find(field => field.key === "content")?.selector} /></label>
        <label>Content contains <input name="marker" /></label>
        <label>Permalink selector <input name="link" required defaultValue="a" /></label>
        <label>Permalink path text <input name="linkPath" /></label>
        <label>Author selector <input name="author" /></label>
        <label>Author contains <input name="authorFilter" /></label>
        <button disabled={disabled || !snapshot || !version}>Save collection plan</button>
      </form>
      <button disabled={disabled || !flow.domCollection} onClick={() => void run(async () => {
        const result = await invoke<{runId: string; status: string; result: DomCollectionResult}>({ type: "readLocalCollection", flowId: flow.id });
        setCollection(result.result);
        setMessage(`${result.status} · ${result.result.rows.length} records · ${result.runId}`);
      })}>Run DOM collection</button>
      {collection && <ul>{collection.rows.map((row, index) => <li key={index}>
        {Object.entries(row).map(([key, value]) => <p key={key}>{key}: {value ?? "—"}</p>)}
      </li>)}</ul>}
    </div>}
    {authoring && flow?.resultType !== "collection" && <button type="button" aria-pressed={edit} onClick={() => setEdit(!edit)}>Author DOM step</button>}
    {authoring && edit && <div>
      <p>Target {target?.name || target?.role || "—"} · Verification {verification?.name || verification?.role || "—"}</p>
      <form onSubmit={event => {
        event.preventDefault();
        if (!target || !verification || !version || !flow) return;
        const form = new FormData(event.currentTarget);
        const name = String(form.get("stepName") || "");
        const variableKey = String(form.get("inputKey") || "").trim();
        const value = String(form.get("inputValue") || "");
        void run(async () => {
          const previous = flow.variables?.find(field => field.key === variableKey && field.type === "text");
          const variable = variableKey ? previous ?? { id: crypto.randomUUID(), key: variableKey, type: "text" as const } : undefined;
          if (variable && !value && !flow.defaultPattern?.values[variable.id]) throw new Error("Enter a text variable value.");
          if (variable && (value || !previous)) {
            const variables = previous ? flow.variables ?? [] : [...(flow.variables ?? []), variable];
            const values = { ...flow.defaultPattern?.values, [variable.id]: value };
            await invoke<State>({ type: "variables", variables, values, placeholders: flow.placeholders });
          }
          onState(await invoke<State>({ type: "saveStep", name, research: { targetObservation, verificationObservation }, payload: {
            action, variableId: action === "CLICK_AND_TYPE" ? variable?.id : undefined,
            dom: { target, verify: { locator: verification }, verifyVariableId: variable?.id,
              knowledgeVersion: version.version, knowledgeDigest: version.digest },
          }}));
          setTarget(undefined);
          setVerification(undefined);
          setMessage("DOM step saved.");
        });
      }}>
        <label>Step name <input name="stepName" required /></label>
        <div aria-label="Action">
          <button type="button" aria-pressed={action === "CLICK_TARGET"} onClick={() => setAction("CLICK_TARGET")}>Click</button>
          <button type="button" aria-pressed={action === "CLICK_AND_TYPE"} onClick={() => setAction("CLICK_AND_TYPE")}>Click and type</button>
          <button type="button" aria-pressed={action === "WAIT_VERIFY"} onClick={() => setAction("WAIT_VERIFY")}>Verify</button>
        </div>
        <label>Text variable key <input name="inputKey" required={action === "CLICK_AND_TYPE"} /></label>
        <label>Test input <input name="inputValue" /></label>
        <button disabled={disabled || !target || !verification || !version}>Save DOM step</button>
      </form>
      <button disabled={disabled} onClick={() => void run(async () => {
        if (!flow) return;
        const pack = await invoke<{ version: number; digest: string }>({ type: "localRuntimePackage", flowId: flow.id, save: true });
        setMessage(`Runtime DOM Map v${pack.version} · ${pack.digest}`);
      })}>Save Runtime DOM Map</button>
    </div>}
    {message && <p role="status">{message}</p>}
    {!workspace && history.length > 0 && <details><summary>Confirmed Global DOM Map ({history.length})</summary>
      <KnowledgeVersions versions={history} />
    </details>}
    {error && <p role="alert">{error}</p>}
    </>}
  </section>;
}
