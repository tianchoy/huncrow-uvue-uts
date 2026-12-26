'use strict';

const { spawn } = require('child_process');
const path = require('path');

const SERVER_PATH = process.env.HUNCROW_UTS_TEST_SERVER
  ? path.resolve(process.env.HUNCROW_UTS_TEST_SERVER)
  : path.resolve(__dirname, '..', 'src', 'server.js');

class LspTestClient {
  constructor(options = {}) {
    this.proc = spawn(process.execPath, [SERVER_PATH, '--stdio'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: Object.assign({}, process.env, options.env || {}),
    });
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = Buffer.alloc(0);
    this.notifications = [];
    this.diagnosticsByUri = new Map();
    this.diagWaiters = [];
    this.stderrText = '';
    this.exitCode = null;
    this.onExit = null;

    this.proc.stdout.on('data', (chunk) => this._onData(chunk));
    this.proc.stderr.on('data', (chunk) => { this.stderrText += chunk.toString('utf8'); });
    this.proc.on('exit', (code, signal) => {
      this.exitCode = code;
      for (const p of this.pending.values()) p.reject(new Error('LSP server exited: code=' + code + ' stderr=' + this.stderrText));
      this.pending.clear();
      if (this.onExit) this.onExit(code, signal);
    });
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const he = this.buffer.indexOf('\r\n\r\n');
      if (he === -1) return;
      const header = this.buffer.subarray(0, he).toString('ascii');
      const m = /Content-Length:\s*(\d+)/i.exec(header);
      if (!m) { this.buffer = this.buffer.subarray(he + 4); continue; }
      const len = parseInt(m[1], 10);
      if (this.buffer.length < he + 4 + len) return;
      const body = this.buffer.subarray(he + 4, he + 4 + len).toString('utf8');
      this.buffer = this.buffer.subarray(he + 4 + len);
      const msg = JSON.parse(body);
      this._handle(msg);
    }
  }

  _handle(msg) {
    if (msg.method !== undefined && msg.id !== undefined) {
      // Server -> client request (e.g. workspace/semanticTokens/refresh).
      // Reply null just like Huncrow's rpc.go replyTo.
      this._write({ jsonrpc: '2.0', id: msg.id, result: null });
      return;
    }
    if (msg.id !== undefined && msg.method === undefined) {
      const p = this.pending.get(msg.id);
      if (p) {
        this.pending.delete(msg.id);
        if (msg.error) p.reject(Object.assign(new Error(msg.error.message), { rpcError: msg.error }));
        else p.resolve(msg.result);
      }
      return;
    }
    if (msg.method) {
      this.notifications.push(msg);
      if (msg.method === 'textDocument/publishDiagnostics') {
        const { uri, version, diagnostics } = msg.params;
        this.diagnosticsByUri.set(uri, { version, diagnostics, at: Date.now() });
        for (const w of this.diagWaiters.slice()) {
          if (w.uri === uri && (w.minVersion === undefined || (version !== undefined && version >= w.minVersion))) {
            clearTimeout(w.timer);
            this.diagWaiters = this.diagWaiters.filter((x) => x !== w);
            w.resolve({ version, diagnostics });
          }
        }
      }
    }
  }

  _write(payload) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii');
    this.proc.stdin.write(header);
    this.proc.stdin.write(body);
  }

  notify(method, params) {
    this._write({ jsonrpc: '2.0', method, params });
  }

  request(method, params, timeoutMs = 20000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`Timeout waiting for ${method} (stderr: ${this.stderrText.slice(-500)})`));
      }, timeoutMs);
      if (timer.unref) timer.unref();
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this._write({ jsonrpc: '2.0', id, method, params });
    });
  }

  waitForDiagnostics(uri, minVersion, timeoutMs = 8000) {
    const existing = this.diagnosticsByUri.get(uri);
    if (existing && (minVersion === undefined || (existing.version !== undefined && existing.version >= minVersion))) {
      return Promise.resolve({ version: existing.version, diagnostics: existing.diagnostics });
    }
    return new Promise((resolve, reject) => {
      const w = { uri, minVersion, resolve, reject };
      w.timer = setTimeout(() => {
        this.diagWaiters = this.diagWaiters.filter((x) => x !== w);
        reject(new Error(`Timed out waiting for diagnostics of ${uri} >= v${minVersion}; got ${JSON.stringify(this.diagnosticsByUri.get(uri))}`));
      }, timeoutMs);
      if (w.timer.unref) w.timer.unref();
      this.diagWaiters.push(w);
    });
  }

  // Build the exact initialize capabilities Huncrow v0.15.0 sends.
  initializeParams(rootUri, initOptions, settings) {
    const symbolKinds = [];
    for (let i = 1; i <= 26; i++) symbolKinds.push(i);
    return {
      processId: process.pid,
      rootUri,
      workspaceFolders: rootUri ? [{ uri: rootUri, name: 'test-project' }] : null,
      capabilities: {
        general: { positionEncodings: ['utf-8', 'utf-16'] },
        workspace: {
          configuration: true,
          workspaceFolders: true,
          diagnostics: { refreshSupport: true },
          semanticTokens: { refreshSupport: true },
          workspaceEdit: { documentChanges: true },
        },
        window: { workDoneProgress: true },
        textDocument: {
          synchronization: { didSave: true },
          publishDiagnostics: { versionSupport: true, tagSupport: { valueSet: [1] } },
          diagnostic: { dynamicRegistration: false, relatedDocumentSupport: true, tagSupport: { valueSet: [1] } },
          completion: { completionItem: { snippetSupport: true, insertReplaceSupport: true, documentationFormat: ['markdown', 'plaintext'] } },
          hover: { contentFormat: ['markdown', 'plaintext'] },
          definition: { linkSupport: true },
          implementation: { dynamicRegistration: false, linkSupport: true },
          rename: { prepareSupport: true, prepareSupportDefaultBehavior: 1 },
          references: { dynamicRegistration: false },
          formatting: { dynamicRegistration: false },
          rangeFormatting: { dynamicRegistration: false },
          documentSymbol: { hierarchicalDocumentSymbolSupport: true, symbolKind: { valueSet: symbolKinds } },
          semanticTokens: {
            dynamicRegistration: false,
            requests: { full: true, range: true },
            tokenTypes: [
              'namespace', 'type', 'class', 'enum', 'interface', 'struct', 'typeParameter', 'parameter', 'variable',
              'property', 'enumMember', 'event', 'function', 'method', 'macro', 'keyword', 'modifier', 'comment',
              'string', 'number', 'regexp', 'operator', 'decorator',
            ],
            tokenModifiers: ['declaration', 'definition', 'readonly', 'static'],
            formats: ['relative'],
            overlappingTokenSupport: false,
            multilineTokenSupport: false,
            augmentsSyntaxTokens: true,
          },
          codeAction: {
            dynamicRegistration: false,
            codeActionLiteralSupport: { codeActionKind: { valueSet: ['', 'quickfix', 'source.organizeImports', 'source.fixAll'] } },
            isPreferredSupport: true,
            disabledSupport: true,
            dataSupport: true,
            resolveSupport: { properties: ['edit'] },
          },
        },
      },
      initializationOptions: initOptions || undefined,
      _testSettings: settings,
    };
  }

  async kill() {
    try { this.proc.kill('SIGKILL'); } catch { /* ignore */ }
  }
}

module.exports = { LspTestClient };
