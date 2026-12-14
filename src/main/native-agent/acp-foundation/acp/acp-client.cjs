'use strict';

const { EventEmitter } = require('node:events');
const { loadSdk, SdkPeer, isRpcError } = require('./sdk-peer.cjs');
const { decidePermission } = require('./permission-policy.cjs');

const ACP_PROTOCOL_VERSION = 1;

/**
 * ACP client for one native agent process (e.g. `agy acp`). Several sessions may share the process.
 * Emits 'session-event' (sessionId, event) with normalized events and 'exit' when the process stops.
 */
class AcpConnection extends EventEmitter {
  /**
   * @param {object} opts
   * @param {() => import('node:child_process').ChildProcess} opts.spawn  starts the native process
   * @param {{name: string, version: string}} opts.clientInfo
   * @param {() => {autoAllowRpaTools: boolean}} opts.policy
   * @param {number} [opts.initTimeoutMs]
   * @param {number} [opts.promptTimeoutMs]
   */
  constructor({ spawn, clientInfo, policy, initTimeoutMs = 30000, promptTimeoutMs = 0, trace = null }) {
    super();
    this.trace = typeof trace === 'function' ? trace : () => {};
    this.spawnFn = spawn;
    this.clientInfo = clientInfo;
    this.policy = policy;
    this.initTimeoutMs = initTimeoutMs;
    this.promptTimeoutMs = promptTimeoutMs;
    this.child = null;
    this.peer = null;
    this.info = null;
    this.sessions = new Map();
    this.stderrTail = '';
    this.starting = null;
  }

  get running() { return this.peer !== null && !this.peer.closed; }

  start() {
    if (this.running) return Promise.resolve(this.info);
    if (!this.starting) {
      this.starting = this.startOnce().finally(() => { this.starting = null; });
    }
    return this.starting;
  }

  async startOnce() {
    // Load the ESM SDK before spawning so no process event can be missed while the module loads.
    const sdk = await loadSdk();
    const child = this.spawnFn();
    this.child = child;
    child.stderr && child.stderr.on('data', (d) => {
      this.stderrTail = (this.stderrTail + d.toString('utf8')).slice(-4000);
    });
    const peer = new SdkPeer(sdk, child.stdout, child.stdin, {
      name: this.clientInfo && this.clientInfo.name,
      notifications: { 'session/update': (params) => this.onSessionUpdate(params) },
      requests: { 'session/request_permission': (params) => this.onPermissionRequest(params) },
    });
    this.peer = peer;
    child.on('exit', (code, signal) => {
      peer.close(new Error(`agent exited (${code ?? signal})`));
      for (const [sessionId, s] of this.sessions) {
        if (s.running) this.emitSession(sessionId, { type: 'run.failed', error: { kind: 'offline', message: 'Native runtime stopped.' } });
        s.running = false;
      }
      this.peer = null;
      this.emit('exit', { code, signal });
    });
    child.on('error', (err) => {
      peer.close(err);
      this.emit('spawn-error', err);
    });

    const result = await peer.request('initialize', {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false }, terminal: false,
        auth: { terminal: false },
      },
      clientInfo: this.clientInfo,
    }, { timeoutMs: this.initTimeoutMs });
    if (!result || result.protocolVersion !== ACP_PROTOCOL_VERSION) {
      this.stop();
      throw new ProviderError('unsupported', `Agent speaks ACP protocol ${result && result.protocolVersion}, client needs ${ACP_PROTOCOL_VERSION}.`);
    }
    const caps = result.agentCapabilities || {};
    this.trace({ event: 'initialize', agentInfo: result.agentInfo || null, agentCapabilities: caps, authMethods: (result.authMethods || []).map((m) => m.id) });
    this.info = {
      agentInfo: result.agentInfo || null,
      protocolVersion: result.protocolVersion,
      loadSession: caps.loadSession === true,
      resume: !!(caps.sessionCapabilities && caps.sessionCapabilities.resume),
      close: !!(caps.sessionCapabilities && caps.sessionCapabilities.close),
      mcpHttp: !!(caps.mcpCapabilities && caps.mcpCapabilities.http),
      authMethods: Array.isArray(result.authMethods) ? result.authMethods.map((m) => ({
        id: m.id, name: m.name, type: m.type || 'agent', description: m.description || null,
        args: Array.isArray(m.args) ? m.args.map(String) : [],
      })) : [],
    };
    return this.info;
  }

  /** @returns {Promise<{sessionId: string, configOptions: Array, modes: object|null}>} */
  async newSession({ cwd, mcpServers }) {
    this.assertRunning();
    this.assertHttpMcp(mcpServers);
    try {
      const result = await this.peer.request('session/new', { cwd, mcpServers });
      const s = this.trackSession(result.sessionId);
      s.configOptions = Array.isArray(result.configOptions) ? result.configOptions : [];
      s.modes = result.modes || null;
      return { sessionId: result.sessionId, configOptions: s.configOptions, modes: s.modes };
    } catch (err) {
      throw classify(err);
    }
  }

  /**
   * Re-opens a stored provider session (resume preferred: no history replay).
   * @returns {Promise<{status: string, configOptions: Array, modes: object|null}>}
   */
  async openSession({ sessionId, cwd, mcpServers }) {
    this.assertRunning();
    this.assertHttpMcp(mcpServers);
    if (this.sessions.has(sessionId)) {
      const s = this.sessions.get(sessionId);
      return { status: 'active', configOptions: s.configOptions || [], modes: s.modes || null };
    }
    try {
      if (this.info.resume) {
        const result = await this.peer.request('session/resume', { sessionId, cwd, mcpServers }) || {};
        const s = this.trackSession(sessionId);
        s.configOptions = Array.isArray(result.configOptions) ? result.configOptions : (s.configOptions || []);
        s.modes = result.modes || s.modes || null;
        return { status: 'resumed', configOptions: s.configOptions, modes: s.modes };
      }
      if (this.info.loadSession) {
        const s = this.trackSession(sessionId);
        s.replaying = true;
        try {
          const result = await this.peer.request('session/load', { sessionId, cwd, mcpServers }) || {};
          s.configOptions = Array.isArray(result.configOptions) ? result.configOptions : (s.configOptions || []);
          s.modes = result.modes || s.modes || null;
        } finally {
          s.replaying = false;
        }
        return { status: 'loaded', configOptions: s.configOptions || [], modes: s.modes || null };
      }
    } catch (err) {
      this.sessions.delete(sessionId);
      throw classify(err);
    }
    throw new ProviderError('unsupported', 'Agent cannot resume or load sessions.');
  }

  /**
   * Sets one ACP session config option (model / thought_level / …). Value shape follows ACP v1:
   * select → `{ sessionId, configId, value }`; boolean → `{ sessionId, configId, type: 'boolean', value }`.
   */
  async setConfigOption(sessionId, configId, value) {
    this.assertRunning();
    const s = this.sessions.get(sessionId);
    if (!s) throw new ProviderError('unsupported', 'Unknown session.');
    const params = typeof value === 'boolean'
      ? { sessionId, configId, type: 'boolean', value }
      : { sessionId, configId, value: String(value) };
    try {
      const result = await this.peer.request('session/set_config_option', params);
      if (result && Array.isArray(result.configOptions)) s.configOptions = result.configOptions;
      return s.configOptions || [];
    } catch (err) {
      throw classify(err);
    }
  }

  sessionConfigOptions(sessionId) {
    const s = this.sessions.get(sessionId);
    return s && Array.isArray(s.configOptions) ? s.configOptions : [];
  }

  /**
   * ACP `authenticate` with a method advertised at initialize (e.g. Codex `chat-gpt`).
   * Never used for API-key methods — callers must pick ChatGPT / provider-owned login only.
   */
  async authenticate(methodId) {
    this.assertRunning();
    const id = String(methodId || '').trim();
    if (!id) throw new ProviderError('unsupported', 'Thiếu auth method id.');
    // Desktop never selects paid API / gateway auth — only Provider-owned ChatGPT/Google login.
    if (/api[_-]?key|gateway/i.test(id)) {
      throw new ProviderError('unsupported', 'Không dùng API Key / gateway — chỉ đăng nhập ChatGPT/Google chính thức.');
    }
    const allowed = (this.info && this.info.authMethods) || [];
    if (allowed.length && !allowed.some((m) => m.id === id)) {
      throw new ProviderError('unsupported', `Auth method không được Provider quảng bá: ${id}`);
    }
    try {
      return await this.peer.request('authenticate', { methodId: id }, { timeoutMs: Math.max(this.initTimeoutMs, 120000) });
    } catch (err) {
      throw classify(err);
    }
  }

  /** Sends one user prompt; resolves with the stop reason. Events stream through 'session-event'. */
  async prompt(sessionId, text) {
    this.assertRunning();
    const s = this.sessions.get(sessionId);
    if (!s) throw new ProviderError('unsupported', 'Unknown session.');
    if (s.running) throw new ProviderError('busy', 'A turn is already running in this conversation.');
    s.running = true;
    s.cancelled = false;
    this.emitSession(sessionId, { type: 'run.started' });
    try {
      const result = await this.peer.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }, { timeoutMs: this.promptTimeoutMs });
      const stopReason = result && result.stopReason;
      if (stopReason === 'cancelled' || s.cancelled) {
        this.emitSession(sessionId, { type: 'run.cancelled' });
      } else if (stopReason === 'refusal') {
        this.emitSession(sessionId, { type: 'run.failed', error: { kind: 'refusal', message: 'The agent refused this request.' } });
      } else {
        this.emitSession(sessionId, { type: 'run.completed', stopReason });
      }
      return stopReason;
    } catch (err) {
      const e = classify(err);
      if (e.kind === 'timeout') {
        s.cancelled = true;
        this.peer.notify('session/cancel', { sessionId });
        this.sessions.delete(sessionId);
      }
      this.emitSession(sessionId, { type: 'run.failed', error: { kind: e.kind, message: e.message } });
      throw e;
    } finally {
      s.running = false;
    }
  }

  cancel(sessionId) {
    const s = this.sessions.get(sessionId);
    if (!s || !s.running || !this.running) return false;
    s.cancelled = true;
    this.peer.notify('session/cancel', { sessionId });
    return true;
  }

  stop() {
    if (this.child && this.child.exitCode === null) {
      try { this.child.stdin.end(); } catch { /* ignore */ }
      const child = this.child;
      setTimeout(() => { if (child.exitCode === null) child.kill(); }, 1500).unref();
    }
  }

  // --- internals -------------------------------------------------------------------------------------

  trackSession(sessionId) {
    const s = {
      running: false, cancelled: false, replaying: false,
      configOptions: [], modes: null,
    };
    this.sessions.set(sessionId, s);
    return s;
  }

  assertRunning() {
    if (!this.running || !this.info) throw new ProviderError('offline', 'Native runtime is not running.');
  }

  assertHttpMcp(mcpServers) {
    if (mcpServers.some((m) => m.type === 'http') && !this.info.mcpHttp) {
      throw new ProviderError('unsupported', 'Agent does not advertise HTTP MCP support (mcpCapabilities.http).');
    }
  }

  emitSession(sessionId, event) { this.emit('session-event', sessionId, event); }

  onSessionUpdate(params) {
    const sessionId = params.sessionId;
    const s = this.sessions.get(sessionId);
    if (!s || s.replaying) return;
    const u = params.update || {};
    switch (u.sessionUpdate) {
      case 'agent_message_chunk':
        if (u.content && u.content.type === 'text') this.emitSession(sessionId, { type: 'message.delta', text: u.content.text });
        break;
      case 'agent_thought_chunk':
        // Private reasoning is discarded.
        break;
      case 'usage_update':
        this.emitSession(sessionId, { type: 'usage.updated', used: u.used, size: u.size });
        break;
      case 'config_option_update':
        if (Array.isArray(u.configOptions)) {
          s.configOptions = u.configOptions;
          this.emitSession(sessionId, { type: 'config.updated', configOptions: u.configOptions });
        }
        break;
      default:
        break;
    }
  }

  onPermissionRequest(params) {
    const { optionId } = decidePermission(params);
    this.emitSession(params.sessionId, { type: 'permission.denied' });
    return { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } };
  }
}

class ProviderError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

/** Maps runtime/protocol failures to the provider error kinds of the Native Agent contract. */
function classify(err) {
  if (err instanceof ProviderError) return err;
  const message = String(err && err.message || err);
  if (isRpcError(err)) {
    if (err.code === -32000) return new ProviderError('auth_required', 'Sign in to the native runtime first.');
    if (err.data && err.data.timeout) return new ProviderError('timeout', message);
    if (/quota|resource[_ ]exhausted|rate.?limit|429/i.test(message)) return new ProviderError('quota_exhausted', message);
    if (/connection closed/i.test(message)) return new ProviderError('offline', 'Native runtime stopped.');
    if (err.code === -32601) return new ProviderError('unsupported', message);
    if (/permission|forbidden|403/i.test(message)) return new ProviderError('permission_denied', message);
  }
  if (/quota|resource[_ ]exhausted|429/i.test(message)) return new ProviderError('quota_exhausted', message);
  if (/connection closed|agent exited/i.test(message)) return new ProviderError('offline', 'Native runtime stopped.');
  return new ProviderError('provider_error', message);
}

module.exports = { AcpConnection, ProviderError, classify, ACP_PROTOCOL_VERSION };
