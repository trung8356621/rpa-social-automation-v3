export type DomDescription = { role: string; name: string };
export type DomLocator = DomDescription & {
  page: string;
  aliases?: string[];
  attribute?: { name: "data-testid"; value: string };
  scope?: DomDescription;
};
export type DomCondition = { locator: DomLocator; text?: string };
export type DomStep = {
  target: DomLocator;
  verify: DomCondition;
  verifyVariableId?: string;
  knowledgeVersion: number;
  knowledgeDigest: string;
};
export type DomCollectionPlan = {
  cards: DomLocator;
  cardSelector?: string;
  fields: Array<{ key: string; selector: string; mode: "text" | "link"; label?: string; hrefContains?: string; contains?: string; required?: boolean }>;
  limit: number;
  knowledgeVersion: number;
  knowledgeDigest: string;
};
export type DomCollectionResult = {
  page: string;
  rows: Array<Record<string, string | null>>;
  missing: Record<string, number>;
  truncated: boolean;
};

export function validateDomCollection(plan: DomCollectionPlan): void {
  validateDomLocator(plan.cards);
  const simple = /^(?:[a-z][a-z0-9-]*)?(?:\.[a-z][a-z0-9_-]*){0,2}(?:\[(?:role|dir|data-[a-z0-9-]+)(?:="[a-z0-9_-]+")?\])?$/i;
  const validSelector = (value: string) => typeof value === "string" && value.length > 0 && value.length <= 96 && simple.test(value);
  if (plan.cardSelector !== undefined && !validSelector(plan.cardSelector)) throw new Error("INVALID_DOM_COLLECTION");
  if (!Number.isSafeInteger(plan.limit) || plan.limit < 1 || plan.limit > 20 ||
      !Number.isSafeInteger(plan.knowledgeVersion) || plan.knowledgeVersion < 1 ||
      !/^[a-f0-9]{64}$/.test(plan.knowledgeDigest) ||
      !Array.isArray(plan.fields) || !plan.fields.length || plan.fields.length > 8 ||
      new Set(plan.fields.map(field => field.key)).size !== plan.fields.length ||
      plan.fields.some(field => !/^[a-z][a-z0-9_]{0,31}$/.test(field.key) ||
        !validSelector(field.selector) || !["text", "link"].includes(field.mode) ||
        (field.required !== undefined && typeof field.required !== "boolean") ||
        [field.hrefContains, field.contains].some(value => value !== undefined && (typeof value !== "string" || !value.trim() || value.length > 96)) ||
        (field.label !== undefined && (typeof field.label !== "string" || field.label.length > 96))))
    throw new Error("INVALID_DOM_COLLECTION");
}

export type DiscoveryRegion = DomDescription & {
  ref: string;
  bounds: { x: number; y: number; width: number; height: number };
  visible: boolean;
  actionable: boolean;
  scope?: DomDescription;
  attributes: Record<string, string>;
  ancestors?: Array<{ role: string; tag: string; attributes: Record<string, string> }>;
};
export type Discovery = { page: string; revision: string; regions: DiscoveryRegion[]; truncated: boolean };
export type ResearchEvent = {
  at: string;
  actor: "owner" | "agent";
  kind: "discovery" | "selection" | "target" | "verification" | "step";
  page?: string;
  observation?: string;
  verificationObservation?: string;
  query?: string;
  regions?: Array<DomDescription & { scope?: DomDescription }>;
  version?: number;
  flowId?: string;
  stepId?: string;
  name?: string;
};
export type SiteKnowledgeVersion = {
  siteKey: string;
  version: number;
  digest: string;
  createdAt: string;
  actor: "owner" | "agent";
  page: string;
  regions: Array<DomDescription & { scope?: DomDescription }>;
};

export function validateDomLocator(locator: DomLocator): void {
  function validDescription(value: DomDescription): boolean {
    return typeof value?.role === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(value.role) &&
      typeof value.name === "string" && value.name.trim() === value.name && value.name.length <= 96;
  }
  if (!validDescription(locator) ||
      (locator.attribute && (locator.attribute.name !== "data-testid" ||
        typeof locator.attribute.value !== "string" || !locator.attribute.value || locator.attribute.value.length > 96)) || (locator.scope && !validDescription(locator.scope)) ||
      (locator.aliases && (!Array.isArray(locator.aliases) || locator.aliases.length > 8 ||
        locator.aliases.some(alias => typeof alias !== "string" || !alias.trim() || alias.length > 96)))) {
    throw new Error("INVALID_DOM_LOCATOR");
  }
  const url = new URL(locator.page);
  if (!["http:", "https:"].includes(url.protocol) || locator.page !== url.origin + url.pathname ||
      url.username || url.password) throw new Error("INVALID_DOM_PAGE");
}
