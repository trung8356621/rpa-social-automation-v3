'use strict';

async function authorThreads(server, cancelled, turn) {
  if (!server || !/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(server.url)) throw Error('MOCK_MCP_REQUIRED');
  const headers = Object.fromEntries(server.headers.map(({ name, value }) => [name, value]));
  let id = 0;
  async function rpc(method, params = {}) {
    if (cancelled()) throw Error('RUN_STOPPED');
    const response = await fetch(server.url, {
      redirect: 'error', method: 'POST', signal: AbortSignal.timeout(100000),
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    });
    if (!response.ok) throw Error('MCP_HTTP_FAILED');
    const body = await response.json();
    if (body.error) throw Error(body.error.message);
    return body.result;
  }
  async function tool(name, args, expectDenial = false) {
    const result = await rpc('tools/call', { name, arguments: args });
    if (expectDenial) {
      if (!result.isError) throw Error('TOOLS_POLICY_FAILED');
      return;
    }
    if (result.isError) throw Error(result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  await rpc('initialize');
  const { tools } = await rpc('tools/list');
  if (tools.some(entry => /image|capture|ocr|publish/.test(entry.name))) throw Error('TOOLS_LIST_POLICY_FAILED');
  await tool('creator_observe_image', {}, true);
  const siteKey = headers['X-RPA-Site-Key'];
  if (turn > 1) {
    const context = await tool('creator_context', {});
    return `Mock ACP: ${context.script.name} · ${context.steps.length} saved step(s).`;
  }
  await tool('creator_site_discover', { siteKey: 'outside-run' }, true);
  const discovery = await tool('creator_site_discover', { siteKey });
  const target = discovery.regions.find(region => region.visible && region.role === 'heading' && /Threads QA/.test(region.name));
  if (!target) throw Error('MOCK_THREADS_QA_HEADING_REQUIRED');
  await tool('creator_site_inspect', { siteKey, revision: discovery.revision, ref: target.ref, highlight: true });
  const knowledge = await tool('creator_site_save_knowledge', { siteKey, revision: discovery.revision, refs: [target.ref] });
  const { actionKey } = await tool('creator_save_local_action', {
    siteKey, key: 'mock-read-' + Date.now().toString(36), name: 'Verify Threads QA heading', capability: 'automation', create: true,
  });
  const script = await tool('creator_create_local_script', { siteKey, actionKey, name: 'Verify Threads QA heading' });
  const saved = await tool('creator_save_dom_step', {
    flowId: script.script.id, revision: script.revision, name: 'Verify Threads QA heading',
    snapshotRevision: discovery.revision, ref: target.ref, knowledgeVersion: knowledge.version, action: 'WAIT_VERIFY',
    verify: { role: target.role, name: target.name, page: discovery.page, ...(target.scope ? { scope: target.scope } : {}) },
  });
  const test = await tool('creator_test_step', { flowId: saved.script.id, revision: saved.revision, stepId: saved.steps[0].id });
  if (!test.results.length || !test.results.every(result => result.ok === true)) throw Error('MOCK_STEP_TEST_FAILED');
  return 'Mock ACP saved one read-only Action and verified its step in Creator.';
}

module.exports = { authorThreads };
