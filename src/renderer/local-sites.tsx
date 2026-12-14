import { useState, type FormEvent } from "react";
import type { Command, LocalAction, LocalSite, State } from "../shared/contracts";

type Props = {
  state: State;
  locked: boolean;
  invoke: <T>(command: Command) => Promise<T>;
  onState: (state: State) => void;
  open: (flowId: string) => void;
  showBrowser: (siteKey: string) => void;
};

export function LocalSites({ state, locked, invoke, onState, open, showBrowser }: Props) {
  const [siteKey, setSiteKey] = useState("");
  const [actionKey, setActionKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const catalog = state.localCatalog;
  const site = catalog?.sites.find(row => row.key === siteKey);
  const actions = catalog?.actions.filter(row => row.siteKey === siteKey) ?? [];
  const action = actions.find(row => row.key === actionKey);
  const disabled = busy || locked;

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

  function saveSite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const input: LocalSite = {
      key: site?.key ?? String(form.get("key") ?? "").trim(),
      name: String(form.get("name") ?? ""),
      url: String(form.get("url") ?? ""),
      browserSessionId: String(form.get("session") ?? "") || undefined,
    };
    void run(async () => {
      const next = await invoke<State>({ type: "saveLocalSite", site: input, create: !site });
      onState(next);
      setSiteKey(input.key);
    });
  }

  function saveAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!site) return;
    const form = new FormData(event.currentTarget);
    const input: LocalAction = {
      key: action?.key ?? String(form.get("key") ?? "").trim(),
      siteKey: site.key,
      name: String(form.get("name") ?? ""),
      capability: form.get("capability") === "collection" ? "collection" : "automation",
    };
    void run(async () => {
      const next = await invoke<State>({ type: "saveLocalAction", action: input, create: !action });
      onState(next);
      setActionKey(input.key);
    });
  }

  const flows = site && action ? state.flows.filter(flow =>
    flow.localAction?.siteKey === site.key && flow.localAction?.key === action.key,
  ) : [];

  return <section aria-label="Local Sites">
    <h2>Local Sites</h2>
    <label>Site <select value={siteKey} disabled={disabled} onChange={event => {
      setSiteKey(event.target.value);
      setActionKey("");
    }}>
      <option value="">New Site</option>
      {catalog?.sites.map(site => <option key={site.key} value={site.key}>{site.name}</option>)}
    </select></label>
    <form key={siteKey} onSubmit={saveSite}>
      <fieldset disabled={disabled}>
        {!site && <label>Site key <input name="key" required /></label>}
        <label>Site name <input name="name" required defaultValue={site?.name} /></label>
        <label>Site URL <input name="url" type="url" required defaultValue={site?.url} /></label>
        <label>Browser session <select name="session" defaultValue={site?.browserSessionId ?? ""}>
          <option value="">Current session</option>
          {state.browserSessions?.map(session => <option key={session.id} value={session.id}>{session.name}</option>)}
        </select></label>
        <button>Save Site</button>
      </fieldset>
    </form>
    {site && <>
      <button disabled={disabled} onClick={() => void run(async () => {
        if (site.browserSessionId && site.browserSessionId !== state.activeBrowserSessionId) {
          await invoke<State>({ type: "switchBrowserSession", id: site.browserSessionId });
        }
        onState(await invoke<State>({ type: "navigate", url: site.url }));
        showBrowser(site.key);
      })}>Load Site in Browser</button>
      <label>Action <select value={actionKey} disabled={disabled} onChange={event => setActionKey(event.target.value)}>
        <option value="">New Action</option>
        {actions.map(action => <option key={action.key} value={action.key}>{action.name}</option>)}
      </select></label>
      <form key={site.key + "/" + actionKey} onSubmit={saveAction}>
        <fieldset disabled={disabled}>
          {!action && <label>Action key <input name="key" required /></label>}
          <label>Action name <input name="name" required defaultValue={action?.name} /></label>
          <label>Capability <select name="capability" defaultValue={action?.capability ?? "automation"}>
            <option value="automation">Automation</option>
            <option value="collection">Collection</option>
          </select></label>
          <button>Save Action</button>
        </fieldset>
      </form>
    </>}
    {site && action && <>
      <button disabled={disabled} onClick={() => void run(async () => {
        const next = await invoke<State>({ type: "newLocalFlow", siteKey: site.key, actionKey: action.key, name: action.name });
        onState(next);
        if (next.flow) open(next.flow.id);
      })}>Create local Script</button>
      {flows.length > 0 && <ul>{flows.map(flow => <li key={flow.id}>
        <button disabled={disabled} onClick={() => open(flow.id)}>{flow.name}</button>
      </li>)}</ul>}
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
