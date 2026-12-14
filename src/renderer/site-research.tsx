import { useState } from "react";
import type { Command } from "../shared/contracts";
import type { Discovery, DiscoveryRegion, SiteKnowledgeVersion } from "../shared/site-knowledge";

type Props = { siteKey: string; invoke: <T>(command: Command) => Promise<T>; locked: boolean };

export function SiteResearch({ siteKey, invoke, locked }: Props) {
  const [query, setQuery] = useState("");
  const [snapshot, setSnapshot] = useState<Discovery>();
  const [refs, setRefs] = useState<string[]>([]);
  const [history, setHistory] = useState<SiteKnowledgeVersion[]>([]);
  const [focused, setFocused] = useState<DiscoveryRegion>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const disabled = locked || busy;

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

  return <details className="site-knowledge" onToggle={event => {
    if (event.currentTarget.open) void run(async () => setHistory(await invoke<SiteKnowledgeVersion[]>({ type: "readSiteKnowledge", siteKey })));
  }}>
    <summary>Site Knowledge</summary>
    <form onSubmit={event => { event.preventDefault(); discover(); }}>
      <label>Find text <input value={query} onChange={event => setQuery(event.target.value)} maxLength={96} /></label>
      <button disabled={disabled}>{query.trim() ? "Find" : "Discover regions"}</button>
    </form>
    {snapshot && <>
      {snapshot.truncated && <p>Showing a bounded snapshot.</p>}
      {snapshot.regions.length === 0 && <p>No matching visible regions.</p>}
      <ul>{snapshot.regions.map(region => <li key={region.ref}>
        <label><input type="checkbox" disabled={disabled} checked={refs.includes(region.ref)}
          onChange={event => setRefs(event.target.checked ? [...refs, region.ref] : refs.filter(ref => ref !== region.ref))} />
          {region.name || region.role}</label>
        <button type="button" disabled={disabled} onClick={() => void run(async () => {
          const result = await invoke<{region: DiscoveryRegion}>({ type: "inspectSiteDom", siteKey,
            revision: snapshot.revision, ref: region.ref, highlight: true });
          setFocused(result.region);
        })}>Highlight</button>
        <button type="button" disabled={disabled} onClick={() => discover({ revision: snapshot.revision, ref: region.ref })}>Inspect inside</button>
      </li>)}</ul>
      {focused && <p>{focused.role} · {focused.actionable ? "Actionable" : "Not actionable"} · {Math.round(focused.bounds.width)} × {Math.round(focused.bounds.height)}</p>}
      <button disabled={disabled || !refs.length || refs.length > 20} onClick={() => void run(async () => {
        await invoke<SiteKnowledgeVersion>({ type: "saveSiteKnowledge", siteKey, revision: snapshot.revision, refs });
        setHistory(await invoke<SiteKnowledgeVersion[]>({ type: "readSiteKnowledge", siteKey }));
      })}>Save selected regions</button>
    </>}
    {history.length > 0 && <details><summary>History ({history.length})</summary>
      {history.slice().reverse().map(version => <details key={version.version}>
        <summary>Version {version.version} · {new Date(version.createdAt).toLocaleString()} · {version.actor}</summary>
        <ul>{version.regions.map((region, index) => <li key={index}>{region.name || region.role}</li>)}</ul>
      </details>)}
    </details>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
