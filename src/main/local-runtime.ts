import { createHash } from "node:crypto";
import type { Flow, Step } from "../shared/contracts.js";
import { validateDomCollection } from "../shared/site-knowledge.js";
import { validatePayload } from "./storage.js";

export function compileLocalRuntime(flow: Flow, steps: Step[]) {
  if (!flow.localAction || !flow.startUrl || (!steps.length && !flow.domCollection) || steps.some(step => !step.payload.dom))
    throw new Error("LOCAL_RUNTIME_DOM_STEPS_REQUIRED");
  if (flow.domCollection) validateDomCollection(flow.domCollection);
  const usedVariables = new Set<string>();
  const entries = steps.map(step => {
    validatePayload(step.payload);
    const { action, variableId, inputMethod, timeoutMs, dom } = step.payload;
    if (variableId) usedVariables.add(variableId);
    if (dom?.verifyVariableId) usedVariables.add(dom.verifyVariableId);
    return { id: step.id, version: step.version, action, variableId, inputMethod, timeoutMs, dom };
  });
  const variables = (flow.variables ?? []).filter(variable => usedVariables.has(variable.id))
    .map(({ id, key, type }) => ({ id, key, type }));
  if (variables.length !== usedVariables.size) throw new Error("LOCAL_RUNTIME_VARIABLE_MISSING");
  const manifest = {
    schema: 1,
    scriptId: flow.id,
    localAction: flow.localAction,
    startUrl: flow.startUrl,
    variables,
    steps: entries,
    ...(flow.domCollection ? { collection: flow.domCollection } : {}),
  };
  return { ...manifest, digest: createHash("sha256").update(JSON.stringify(manifest)).digest("hex") };
}

export type LocalRuntimePackage = ReturnType<typeof compileLocalRuntime> & { version: number; createdAt: string };
