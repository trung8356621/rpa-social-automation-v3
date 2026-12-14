import type { WebContents } from "electron";
import { validateDomLocator, validateDomCollection, type Discovery, type DomCollectionPlan, type DomCollectionResult, type DomCondition, type DomDescription, type DomLocator } from "../shared/site-knowledge.js";

type Query =
  | { kind: "collect"; plan: DomCollectionPlan }
  | { kind: "discover"; text?: string; scope?: { revision: string; ref: string } }
  | { kind: "highlight" | "inspect"; revision: string; ref: string }
  | { kind: "resolve" | "focused" | "verify"; condition: DomCondition };

type DomResolution = { ok: true; x: number; y: number } | { ok: false; reason: string };

// Runs in an isolated Chromium world scoped to the main document.
// The query is data. The page never supplies executable selectors or code.
function inspectDocument(query: Query) {
  const selector = [
    "button", "a[href]", "input:not([type=hidden]):not([type=password])", "textarea", "select", "[contenteditable=true]",
    "[role]", "h1", "h2", "h3", "main", "nav", "dialog", "article", "section[aria-label]",
  ].join(",");
  const clean = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
  const short = (text: string | null | undefined) => clean(text).slice(0, 96);
  const role = (node: Element) => {
    const explicit = node.getAttribute("role");
    if (explicit) return explicit.split(/\s+/)[0];
    switch (node.localName) {
      case "a": return "link";
      case "button": return "button";
      case "select": return "combobox";
      case "input": {
        const type = node.getAttribute("type");
        if (type === "submit" || type === "button" || type === "file" || type === "reset") return "button";
        if (type === "radio" || type === "checkbox") return type;
        return "textbox";
      }
      case "textarea": return "textbox";
      case "nav": return "navigation";
      case "h1": case "h2": case "h3": return "heading";
      case "main": case "article": case "dialog": return node.localName;
      default: return node.getAttribute("contenteditable") === "true" ? "textbox" : "region";
    }
  };
  const name = (node: Element, includeText = query.kind === "discover" && !!query.text) => {
    const labelledBy = (node.getAttribute("aria-labelledby") ?? "").split(/\s+/).slice(0, 4)
      .map(id => id && document.getElementById(id)?.textContent).filter(Boolean).join(" ");
    const label = node.getAttribute("aria-label") || labelledBy || node.getAttribute("placeholder") ||
      (node as HTMLInputElement).labels?.[0]?.textContent || node.getAttribute("title");
    if (label) return short(label);
    if (["link", "button", "heading"].includes(role(node)) ||
        (includeText && node.matches("p,[dir]")))
      return short((node as HTMLElement).innerText);
    return "";
  };
  const descriptor = (node: Element, includeText?: boolean) => ({ role: role(node), name: name(node, includeText) });
  const landmarks = "dialog,[role=dialog],[role=alertdialog],nav,[role=navigation],main,[role=main],article,[role=article],section[aria-label]";
  const page = location.origin + location.pathname;
  const documentState = globalThis as typeof globalThis & {
    __rpaDiscovery?: { revision: string; url: string; host: Element; nodes: Element[]; descriptions: string[]; includeText: boolean };
  };
  function getNode(revision: string, ref: string) {
    const previous = documentState.__rpaDiscovery;
    const index = Number(ref.match(/^dom-(\d+)$/)?.[1]) - 1;
    const node = previous?.nodes[index];
    if (!previous || previous.revision !== revision || previous.url !== location.href ||
      previous.host !== document.documentElement || !node?.isConnected ||
      previous.descriptions[index] !== JSON.stringify(descriptor(node, previous.includeText))) throw new Error("STALE_DOM_REFERENCE");
    return node;
  }
  const bounds = (node: Element) => {
    const rect = node.getBoundingClientRect();
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  };
  const visible = (node: Element) => {
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 &&
      rect.top < innerHeight && rect.left < innerWidth && style.visibility === "visible" &&
      style.display !== "none" && Number(style.opacity) > 0 && !node.closest("[inert],[aria-hidden=true]");
  };
  const hit = (node: Element) => {
    const rect = node.getBoundingClientRect();
    const x = (Math.max(0, rect.left) + Math.min(innerWidth - 1, rect.right)) / 2;
    const y = (Math.max(0, rect.top) + Math.min(innerHeight - 1, rect.bottom)) / 2;
    const top = visible(node) ? document.elementFromPoint(x, y) : null;
    return top && (top === node || node.contains(top)) &&
      !node.closest(":disabled,[aria-disabled=true]") ? { x, y } : null;
  };
  const structuralAttributes = (node: Element) => Object.fromEntries(
    node.getAttributeNames().filter(key => key === "role" || key === "dir" || key === "data-testid" ||
      (/^data-[a-z0-9-]+$/.test(key) && ["true", "false", ""].includes(node.getAttribute(key) ?? "other")))
      .slice(0, 10).map(key => [key, short(node.getAttribute(key))]),
  );
  const describe = (node: Element, ref: string, includeText?: boolean) => {
    const scope = node.parentElement?.closest(landmarks);
    const attributes: Record<string, string> = { tag: node.localName };
    for (const key of ["type", "data-testid", "aria-haspopup"]) {
      const value = node.getAttribute(key);
      if (value) attributes[key] = short(value);
    }
    return { ...descriptor(node, includeText), ref, bounds: bounds(node), visible: visible(node),
      actionable: Boolean(hit(node)), attributes, ...(scope ? { scope: descriptor(scope) } : {}) };
  };
  const matches = (node: Element, expected: DomDescription, aliases: string[] = []) =>
    role(node) === expected.role && (!expected.name || [expected.name, ...aliases].includes(name(node)));
  const inScope = (node: Element, expected?: DomDescription) => {
    if (!expected) return true;
    for (let parent = node.parentElement; parent; parent = parent.parentElement)
      if (matches(parent, expected)) return true;
    return false;
  };
  if (query.kind === "collect") {
    const { cards, fields, limit } = query.plan;
    if (cards.page !== page) throw new Error("DOM_PAGE_CHANGED");
    const candidates = document.querySelectorAll(query.plan.cardSelector ?? selector);
    if (candidates.length > 5000) throw new Error("DOM_SCAN_LIMIT");
    const picked = Array.from(candidates).filter(node => (!query.plan.cardSelector || cards.name ? matches(node, cards, cards.aliases) : true) &&
      inScope(node, cards.scope) && node.getClientRects().length > 0 && !node.closest("[inert],[aria-hidden=true]"));
    const missing = Object.fromEntries(fields.map(field => [field.key, 0]));
    const rows = picked.slice(0, limit).map(card => Object.fromEntries(fields.map(field => {
      const values = new Set<string>();
      for (const node of card.querySelectorAll(field.selector)) {
        if (field.label !== undefined && name(node) !== field.label) continue;
        if (field.mode === "text") {
          const value = clean((node as HTMLElement).innerText).slice(0, 2000);
          if (value && (field.contains === undefined || value.includes(field.contains))) values.add(value);
        } else {
          const raw = node.getAttribute("href");
          if (!raw) continue;
          const url = new URL(raw, location.href);
          if (url.origin === location.origin && !url.username && !url.password &&
              (field.hrefContains === undefined || url.pathname.includes(field.hrefContains))) values.add(url.origin + url.pathname);
        }
      }
      // A single card on an explicitly identified detail route can render its
      // timestamp as text or link to several views of the same post.
      const isDetailRoute = field.mode === "link" && picked.length === 1 &&
        field.hrefContains && field.hrefContains !== "/" && location.pathname.endsWith(field.hrefContains);
      const value = isDetailRoute ? page : values.size === 1 ? [...values][0] : null;
      if (value === null) missing[field.key]++;
      return [field.key, value];
    })));
    return { page, rows, missing, truncated: picked.length > limit };
  }
  if ("condition" in query) {
    const { locator, text } = query.condition;
    if (locator.page !== page) return { ok: false, reason: "DOM_PAGE_CHANGED" };
    const elements = document.querySelectorAll(selector);
    // A bounded incomplete scan cannot establish uniqueness.
    if (elements.length > 5000) return { ok: false, reason: "DOM_SCAN_LIMIT" };
    const candidates = Array.from(elements).filter(node => matches(node, locator, locator.aliases) &&
      (!locator.attribute || node.getAttribute(locator.attribute.name) === locator.attribute.value) &&
      inScope(node, locator.scope) &&
      (text === undefined || (role(node) === "textbox"
        ? clean((node as HTMLInputElement).value ?? (node as HTMLElement).innerText) === clean(text)
        : clean((node as HTMLElement).innerText).includes(clean(text)))) &&
      (query.kind === "verify" && locator.role === "article" && text !== undefined
        ? node.getClientRects().length > 0 && !node.closest("[inert],[aria-hidden=true]")
        : visible(node)));
    if (query.kind === "verify")
      return { ok: candidates.length === 1, reason: candidates.length > 1 ? "DOM_TARGET_AMBIGUOUS" : "DOM_POSTCONDITION_MISSING" };
    if (candidates.length !== 1) return { ok: false, reason: candidates.length ? "DOM_TARGET_AMBIGUOUS" : "DOM_TARGET_MISSING" };
    const target = candidates[0];
    if (query.kind === "focused" && (document.activeElement !== target && !target.contains(document.activeElement)))
      return { ok: false, reason: "DOM_FOCUS_CHANGED" };
    const point = hit(target);
    return point ? { ok: true, ...point } : { ok: false, reason: "DOM_TARGET_NOT_ACTIONABLE" };
  }
  if (query.kind === "inspect" || query.kind === "highlight") {
    const node = getNode(query.revision, query.ref);
    if (query.kind === "highlight" && visible(node)) {
      const area = bounds(node);
      const overlay = document.createElement("div");
      const styles = { position: "fixed", pointerEvents: "none", zIndex: "2147483647", boxSizing: "border-box",
        border: "3px solid #22c55e", left: area.x + "px", top: area.y + "px",
        width: area.width + "px", height: area.height + "px" };
      Object.assign(overlay.style, styles);
      document.documentElement.append(overlay);
      setTimeout(() => overlay.remove(), 1200);
    }
    const ancestors = [];
    for (let parent = node.parentElement; parent && ancestors.length < 12; parent = parent.parentElement)
      ancestors.push({ role: role(parent), tag: parent.localName, attributes: structuralAttributes(parent) });
    return { page, region: { ...describe(node, query.ref, documentState.__rpaDiscovery?.includeText), ancestors } };
  }
  if (query.kind !== "discover") throw new Error("INVALID_DOM_QUERY");
  const root = query.scope ? getNode(query.scope.revision, query.scope.ref) : document.body;
  const filter = query.text?.trim().slice(0, 96).toLowerCase();
  const candidates = root?.querySelectorAll(filter ? selector + ",p,[dir]" : selector);
  const nodes: Element[] = [];
  for (let index = 0; candidates && index < Math.min(2000, candidates.length) && nodes.length < 64; index++) {
    const node = candidates[index];
    if (!visible(node) || (filter && !name(node).toLowerCase().includes(filter))) continue;
    if (!filter && node.closest("article,[role=article]") && root === document.body && role(node) !== "article") continue;
    if (role(node) === "article" && root === document.body) continue;
    if (name(node) || node.matches(landmarks)) nodes.push(node);
  }
  const revision = Array.from(crypto.getRandomValues(new Uint32Array(4))).map(value => value.toString(16)).join("-");
  documentState.__rpaDiscovery = { revision, url: location.href, host: document.documentElement,
    nodes, includeText: Boolean(filter), descriptions: nodes.map(node => JSON.stringify(descriptor(node, Boolean(filter)))) };
  return { page, revision, regions: nodes.map((node, index) => describe(node, "dom-" + (index + 1))),
    truncated: nodes.length === 64 || (candidates?.length ?? 0) > 2000 };
}

export class DomInspector {
  constructor(private readonly contents: () => WebContents) {}

  private async read<T>(query: Query): Promise<T> {
    const wc = this.contents();
    const url = wc.getURL();
    if (wc.isDestroyed() || wc.isLoadingMainFrame() || !/^https?:/.test(url)) throw new Error("DOM_DOCUMENT_NOT_READY");
    const result = await wc.executeJavaScriptInIsolatedWorld(1037, [{
      code: `(() => {
        try { return { value: (${inspectDocument.toString()})(${JSON.stringify(query)}) }; }
        catch (error) { return { error: /^[A-Z_]+$/.test(error?.message || "") ? error.message : "DOM_INSPECTION_FAILED" }; }
      })()`,
    }]) as { value?: T; error?: string };
    if (wc.isDestroyed() || wc !== this.contents() || wc.getURL() !== url) throw new Error("DOM_DOCUMENT_CHANGED");
    if (result.error) throw new Error(result.error);
    return result.value as T;
  }

  collect(plan: DomCollectionPlan): Promise<DomCollectionResult> {
    validateDomCollection(plan);
    return this.read({ kind: "collect", plan });
  }

  discover(text?: string, scope?: { revision: string; ref: string }): Promise<Discovery> {
    return this.read({ kind: "discover", text, scope });
  }
  inspect(revision: string, ref: string, highlight = false): Promise<{ page: string; region: Discovery["regions"][number] }> {
    return this.read({ kind: highlight ? "highlight" : "inspect", revision, ref });
  }
  resolve(target: DomLocator, focused = false): Promise<DomResolution> {
    validateDomLocator(target);
    return this.read({ kind: focused ? "focused" : "resolve", condition: { locator: target } });
  }
  verify(condition: DomCondition): Promise<{ ok: boolean; reason: string }> {
    validateDomLocator(condition.locator);
    return this.read({ kind: "verify", condition });
  }
}
