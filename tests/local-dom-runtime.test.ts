import test from "node:test";
import assert from "node:assert/strict";
import type { Flow, Payload, Step } from "../src/shared/contracts.js";
import { resolvePayload } from "../src/shared/flow-model.js";
import { validateDomCollection } from "../src/shared/site-knowledge.js";
import { compileLocalRuntime } from "../src/main/local-runtime.js";
import { validatePayload } from "../src/main/storage.js";

const page = "http://127.0.0.1:4183/threads";
const knowledge = { knowledgeVersion: 1, knowledgeDigest: "a".repeat(64) };
const payload: Payload = {
  action: "CLICK_TARGET",
  dom: { ...knowledge, target: { page, role: "button", name: "Publish", scope: { role: "dialog", name: "New thread" } },
    verify: { locator: { page, role: "article", name: "" } }, verifyVariableId: "post" },
};
const step: Step = { id: "publish", name: "Publish", version: 1, payload, createdAt: "2026-12-14T00:00:00Z" };
const flow: Flow = { id: "thread", name: "Thread", steps: [step], zoom: 1, startUrl: page,
  localAction: { siteKey: "threads", key: "create_post" },
  variables: [{ id: "post", key: "post_text", type: "text" }], defaultPattern: { values: { post: "fixture marker" } } };

test("a local DOM step validates independently of image assets and binds its verification variable", () => {
  assert.doesNotThrow(() => validatePayload(payload));
  const resolved = resolvePayload(payload, flow);
  assert.equal(resolved.dom?.verify.text, "fixture marker");
  assert.equal(payload.dom?.verify.text, undefined);
  assert.throws(() => resolvePayload(payload, { ...flow, defaultPattern: { values: {} } }), /DOM_VERIFY_VARIABLE_REQUIRED/);
  assert.throws(() => validatePayload({ ...payload, dom: { ...payload.dom!, verify: {
    locator: { page: "http://127.0.0.1:4184/threads", role: "article", name: "" },
  }} }), /INVALID_DOM_POSTCONDITION/);
});

test("a local Runtime DOM Map hashes pinned steps and excludes live test content", () => {
  const release = compileLocalRuntime(flow, [step]);
  assert.equal(release.steps.length, 1);
  assert.equal(release.variables[0].key, "post_text");
  assert.ok(!JSON.stringify(release).includes("fixture marker"));
  assert.equal(release.digest, compileLocalRuntime(structuredClone(flow), [structuredClone(step)]).digest);
  assert.notEqual(release.digest, compileLocalRuntime(flow, [{ ...step, version: 2 }]).digest);
});

test("Collection field selectors must stay bounded within their DOM card", () => {
  const plan = { ...knowledge, cards: { page, role: "article", name: "" }, limit: 8,
    fields: [{ key: "content", selector: ".post-text", mode: "text" as const, required: true }] };
  assert.doesNotThrow(() => validateDomCollection(plan));
  assert.throws(() => validateDomCollection({ ...plan,
    fields: [{ ...plan.fields[0], selector: "body > *" }] }), /INVALID_DOM_COLLECTION/);
  assert.throws(() => validateDomCollection({ ...plan, fields: [plan.fields[0], plan.fields[0]] }), /INVALID_DOM_COLLECTION/);
});
