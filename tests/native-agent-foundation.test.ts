import { once } from "node:events";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const require = createRequire(import.meta.url);
const foundation = "../src/main/native-agent/acp-foundation/";
const { AcpProxyConnection } = require(foundation + "acp/acp-proxy.cjs");
const { buildProviders, AGY_SECURITY, CODEX_SECURITY, OPENCODE_SECURITY } = require(foundation + "providers.cjs");
const { securityGate, STATUS } = require(foundation + "provider-status.cjs");
const { decidePermission } = require(foundation + "acp/permission-policy.cjs");
const { pickModelThought } = require(foundation + "provider-session-config.cjs");

function proxy(env: Record<string, string> = {}, promptTimeoutMs = 0) {
  return new AcpProxyConnection({
    clientInfo: { name: "rpa-proxy-test", version: "1" },
    policy: () => ({}),
    requestTimeoutMs: 5000,
    promptTimeoutMs,
    runtime: {
      command: process.execPath,
      args: [require.resolve(foundation + "mock-acp-agent.cjs")],
      cwd: process.cwd(),
      env: { SystemRoot: process.env.SystemRoot, Path: process.env.Path || process.env.PATH, ...env },
    },
  });
}

async function authenticate(conn: ReturnType<typeof proxy>) {
  const info = await conn.start();
  assert.ok(info.authMethods.some((method: { id: string }) => method.id === "oauth-personal"));
  await conn.authenticate("oauth-personal");
  return conn.newSession({ cwd: process.cwd(), mcpServers: [] });
}

test("native provider registry preserves policy and security gates", async () => {
  const config = { settings: () => ({}), runtimeDir: process.cwd() };
  const shipped = buildProviders({ ...config, devMock: false });
  const ids = shipped.map((provider: { id: string }) => provider.id);
  assert.deepEqual(ids, ["google-antigravity", "anthropic-claude-code", "openai-codex", "opencode"]);
  assert.equal((await shipped[1].availability()).status, STATUS.POLICY_BLOCKED);
  for (const policy of [AGY_SECURITY, CODEX_SECURITY, OPENCODE_SECURITY]) {
    assert.equal(securityGate(policy, "win32", "10.0.19045").status, STATUS.SECURITY_BLOCKED);
    assert.equal(securityGate(policy, "win32", "10.0.26100").status, STATUS.SECURITY_BLOCKED);
    assert.equal(securityGate(policy, "linux", "6.8.0").status, STATUS.SECURITY_BLOCKED);
  }
  assert.equal(shipped[2].preferredAuthMethodId, "chat-gpt");
  for (const provider of [shipped[0], shipped[2], shipped[3]]) {
    assert.throws(() => provider.connect({}, () => ({})), /SECURITY_BLOCKED/);
  }
  assert.equal(buildProviders({ ...config, devMock: true }).at(-1).id, "mock-acp");
});

test("ACP cannot grant a built-in tool using a matching business tool name", () => {
  const result = decidePermission({ toolCall: { title: "creator_site_discover", kind: "execute" },
    options: [{ kind: "allow_once", optionId: "yes" }, { kind: "reject_once", optionId: "no" }] });
  assert.equal(result.optionId, "no");
  assert.equal(result.decision, "reject");
});

test("isolated ACP proxy checks authentication, discovers models and applies a discovered choice", async (t) => {
  const conn = proxy();
  t.after(() => conn.stop());
  await conn.start();
  const session = { cwd: process.cwd(), mcpServers: [] };
  await assert.rejects(conn.newSession(session), (error: { kind: string }) => error.kind === "auth_required");
  await assert.rejects(conn.authenticate("api-key"));
  const { sessionId, configOptions } = await authenticate(conn);
  assert.equal(pickModelThought(configOptions).model.currentValue, "mock-model-high");
  const changed = await conn.setConfigOption(sessionId, "model", "mock-model-max");
  assert.equal(pickModelThought(changed).model.currentValue, "mock-model-max");
  await assert.rejects(conn.setConfigOption(sessionId, "model", "outside-catalog"));
});

test("parent times out a hung ACP prompt and releases the proxy", async (t) => {
  const conn = proxy({ MOCK_HANG_PROMPT: "1" }, 120);
  t.after(() => conn.stop());
  const { sessionId } = await authenticate(conn);
  await assert.rejects(conn.prompt(sessionId, "hang"), (error: { kind: string }) => error.kind === "timeout");
  assert.equal(conn.running, false);
});

test("parent cancels a pending prompt without waiting for a hung provider", async (t) => {
  const conn = proxy({ MOCK_HANG_PROMPT: "1" });
  t.after(() => conn.stop());
  const { sessionId } = await authenticate(conn);
  const pending = conn.prompt(sessionId, "hang");
  const rejected = assert.rejects(pending, (error: { kind: string }) => error.kind === "cancelled");
  await delay(40);
  assert.equal(conn.cancel(sessionId), true);
  await rejected;
});

test("provider crash releases the prompt and a new proxy can authenticate", async (t) => {
  const conn = proxy({ MOCK_CRASH_ON_PROMPT: "1" });
  t.after(() => conn.stop());
  const { sessionId } = await authenticate(conn);
  const exited = once(conn, "exit", { signal: AbortSignal.timeout(5000) });
  await assert.rejects(conn.prompt(sessionId, "crash"), (error: { kind: string }) => error.kind === "offline");
  await exited;
  assert.equal(conn.running, false);
  const fresh = proxy();
  t.after(() => fresh.stop());
  const recovered = await authenticate(fresh);
  assert.ok(recovered.sessionId);
});
