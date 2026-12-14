import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const electron = process.argv[2];
if (!electron) throw Error("Usage: node scripts/native-agent-smoke.mjs <Electron executable>");
const host = "127.0.0.1";
const fixture = createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "text/html; charset=UTF-8", "Content-Security-Policy": "default-src 'none'" });
  res.end("<!doctype html><title>Threads QA</title><main><h1>Threads QA feed</h1><article>Synthetic post</article></main>");
});
fixture.listen(0, host);
await once(fixture, "listening");
const page = `http://${host}:${fixture.address().port}/threads`;
const port = createServer();
port.listen(0, host);
await once(port, "listening");
const debug = port.address().port;
await new Promise(resolve => port.close(resolve));
const profile = "native-" + randomUUID().slice(0, 8);
const child = spawn(electron, [".", `--qa-profile=${profile}`, "--native-agent-mock",
  `--remote-debugging-address=${host}`, `--remote-debugging-port=${debug}`],
{ env: { ...process.env, RPA_EMBEDDED_BROWSER_MCP: "0" }, stdio: ["ignore", "pipe", "pipe"] });
let output = "";
for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output = (output + chunk).slice(-6000); });
let ws;
let sequence = 0;
const pending = new Map();
async function waitFor(label, fn, timeout = 15000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { const result = await fn(); if (result) return result; } catch (error) { last = error; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error(`Timed out: ${label}${last ? " " + last.message : ""}`);
}
function evalPage(expression) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(Error("CDP timeout")); }, 5000);
    pending.set(id, message => {
      clearTimeout(timer);
      if (message.error || message.result?.exceptionDetails) {
        reject(Error(message.result?.exceptionDetails?.exception?.description ?? message.error?.message ?? "CDP error"));
      } else resolve(message.result.result.value);
    });
    ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  });
}
const call = command => evalPage(`window.creator.invoke(${JSON.stringify(command)})`);
const agent = request => evalPage(`window.creatorAgent.request(${JSON.stringify(request)})`);
function press(text) {
  return evalPage(`(() => {
    const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)} && !b.disabled);
    if (!button) return false;
    button.click();
    return true;
  })()`);
}
function change(label, value) {
  return evalPage(`(() => {
    const element = [...document.querySelectorAll('select')].find(s => s.getAttribute('aria-label') === ${JSON.stringify(label)} || s.parentElement.firstChild.textContent.trim() === ${JSON.stringify(label)});
    if (!element || element.disabled || ![...element.options].some(o => o.value === ${JSON.stringify(value)})) return false;
    element.value = ${JSON.stringify(value)};
    element.dispatchEvent(new Event('change', { bubbles:true }));
    return true;
  })()`);
}
async function prompt() {
  return evalPage(`(() => {
    const box = document.querySelector('textarea[aria-label="Yêu cầu cho Agent"]');
    if (!box || box.disabled) return false;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'Create one read-only Threads Action and test its Step.');
    box.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
}

try {
  const target = await waitFor("Creator renderer", async () => {
    const targets = await (await fetch(`http://${host}:${debug}/json/list`)).json();
    return targets.find(row => row.url.includes("/renderer/index.html") && !row.url.includes("?panel="));
  }, 25000);
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await once(ws, "open");
  ws.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  const state = await waitFor("Creator initial navigation", async () => {
    const current = await call({ type: "state" });
    return current.url?.startsWith("http://127.0.0.1:") && current;
  });
  // Fixture setup is performed by the harness through Creator's standard API.
  // Agent authoring below goes through the UI and the run-scoped MCP endpoint.
  await call({ type: "saveLocalSite", site: { key: "threads-qa", name: "Threads QA", url: page,
    browserSessionId: state.activeBrowserSessionId }, create: true });
  await waitFor("site management navigation", () => press("Site Management"));
  await waitFor("site management UI", () => evalPage(`Boolean(document.querySelector('[aria-label="Site Management"]'))`));
  await waitFor("workspace navigation", () => press("Agent Workspace"));
  await waitFor("Agent Workspace UI", () => evalPage('Boolean(document.querySelector(\'[aria-label="Agent Workspace"]\'))'));
  await waitFor("site selection", () => change("Agent Site", "threads-qa"));
  await waitFor("embedded browser", async () => {
    const current = await call({ type: "state" });
    return current.visible && current.url === page && current.browserBounds.width > 0 && current.browserBounds.height > 0;
  });
  const providers = (await agent({ type: "state" })).providers;
  assert.equal(providers.find(provider => provider.id === "openai-codex").status, "security_blocked");
  assert.equal(providers.find(provider => provider.id === "google-antigravity").status, "security_blocked");
  assert.equal(providers.find(provider => provider.id === "anthropic-claude-code").status, "policy_blocked");
  await assert.rejects(agent({ type: "connect", providerId: "openai-codex", siteKey: "threads-qa" }), /SECURITY_BLOCKED/);
  await waitFor("connect via UI", () => press("Kết nối"));
  const ready = await waitFor("ACP authenticated and ready", async () => {
    const snapshot = await agent({ type: "state" });
    if (snapshot.phase === "failed") throw Error(snapshot.error);
    return snapshot.phase === "ready" && snapshot;
  });
  assert.equal(ready.models.length, 3);
  await waitFor("select discovered model", () => change("Model", "mock-model-low"));
  await waitFor("model confirmed by ACP", async () => (await agent({ type: "state" })).model === "mock-model-low");
  await waitFor("chat prompt", prompt);
  await waitFor("send prompt via UI", () => press("Gửi"));
  await waitFor("pause via UI", () => press("Tạm dừng"));
  const paused = await agent({ type: "state" });
  assert.equal(paused.phase, "paused");
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal((await agent({ type: "state" })).metrics.toolCalls, paused.metrics.toolCalls);
  await waitFor("resume via UI", () => press("Tiếp tục"));
  const confirmations = [];
  const result = await waitFor("Mock authored and tested the action", async () => {
    const snapshot = await agent({ type: "state" });
    if (snapshot.phase === "failed") throw Error(JSON.stringify(snapshot));
    if (snapshot.confirmation && !confirmations.includes(snapshot.confirmation.id) && await press("Xác nhận"))
      confirmations.push(snapshot.confirmation.id);
    return snapshot.phase === "completed" && snapshot;
  }, 35000);
  assert.equal(confirmations.length, 2);
  assert.equal(result.metrics.permissionDenials, 1);
  assert.equal(result.messages.at(-1).text, "Mock ACP saved one read-only Action and verified its step in Creator.");
  assert.equal(JSON.stringify(result).includes("mock-private-sentinel"), false);
  const finished = result.activity.filter(row => row.status !== "started");
  assert.equal(finished.filter(row => row.status === "denied").length, 2);
  assert.ok(finished.some(row => row.tool === "creator_test_step" && row.status === "completed"));
  assert.ok(finished.some(row => row.tool === "creator_site_inspect" && row.status === "completed"));
  assert.ok(await evalPage('document.querySelector(\'[aria-label="Tool calls"]\').textContent.includes("Test Step")'));
  const current = await call({ type: "state" });
  const actions = current.localCatalog.actions.filter(action => action.siteKey === "threads-qa");
  assert.equal(actions.length, 1);
  assert.equal(current.flow.localAction.key, actions[0].key);
  assert.equal(current.steps.find(step => step.id === current.flow.steps[0].id).payload.action, "WAIT_VERIFY");
  const knowledge = await call({ type: "readSiteKnowledge", siteKey: "threads-qa" });
  const expected = "Threads QA feed";
  const fixtureHtml = await (await fetch(page)).text();
  const fixtureHeading = /<h1>([^<]+)<\/h1>/.exec(fixtureHtml)?.[1];
  assert.equal(fixtureHeading, expected);
  assert.equal(knowledge.at(-1).regions[0].name, fixtureHeading);
  const diskLog = await waitFor("Run ID audit log", async () => {
    const log = await readFile(`.local/qa-profile-${profile}/native-agent/${result.runId}.ndjson`, "utf8");
    const entries = log.trim().split("\n").map(line => JSON.parse(line));
    return entries.length === result.activity.length && entries;
  });
  assert.ok(diskLog.every(entry => entry.runId === result.runId && entry.requestBytes > 0));
  assert.ok(await press("Dừng"));
  await waitFor("stopped", async () => (await agent({ type: "state" })).phase === "stopped");
  await waitFor("reconnect", () => press("Kết nối"));
  await waitFor("session ready after reconnect", async () => (await agent({ type: "state" })).phase === "ready");
  await waitFor("chat prompt after reconnect", prompt);
  await waitFor("second prompt", () => press("Gửi"));
  const outstanding = await waitFor("second run confirmation", async () => (await agent({ type: "state" })).confirmation);
  assert.ok(await press("Dừng"));
  await waitFor("stopped during confirmation", async () => (await agent({ type: "state" })).phase === "stopped");
  await agent({ type: "confirm", id: outstanding.id, allow: true });
  assert.equal((await call({ type: "state" })).localCatalog.actions.filter(action => action.siteKey === "threads-qa").length, 1);
  console.log(JSON.stringify({ result: "PASS", runId: result.runId, model: result.model, confirmations: confirmations.length,
    actionKey: actions[0].key, flowId: current.flow.id, stepVersion: current.flow.steps[0].version,
    expected, actual: knowledge.at(-1).regions[0].name, elapsedMs: result.elapsedMs, screenshots: 0, metrics: result.metrics, pauseResume: true, stopDuringConfirmation: true,
    activity: finished, viewport: current.browserBounds }, null, 2));
} catch (error) {
  let view;
  try { view = ws && await agent({ type: "state" }); } catch {}
  console.error(error, view, output);
  process.exitCode = 1;
} finally {
  ws?.close();
  if (child.pid && child.exitCode === null) {
    if (process.platform === "win32") {
      try { execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); } catch {}
    } else child.kill();
  }
  fixture.closeAllConnections();
  fixture.close();
}
