'use strict';

/**
 * Minimal, dependency-free LSP stdio JSON-RPC transport.
 * Uses Buffer.byteLength framing (Content-Length counts bytes, not characters).
 */
class StdioConnection {
  constructor(options = {}) {
    this.onRequest = options.onRequest || (async () => null);
    this.onNotification = options.onNotification || (() => {});
    this.onClose = options.onClose || (() => {});
    this.input = options.input || process.stdin;
    this.output = options.output || process.stdout;
    this.buffer = Buffer.alloc(0);
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    this.log = options.log || (() => {});

    this._onData = (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this._drain();
    };
    this._onEnd = () => {
      this.close();
      this.onClose();
    };

    this.input.on('data', this._onData);
    this.input.on('end', this._onEnd);
    this.input.on('close', this._onEnd);
    if (this.input.resume) this.input.resume();
  }

  _drain() {
    while (this.buffer.length > 0) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) {
        // Guard against malformed headers growing unbounded.
        if (this.buffer.length > 64 * 1024) {
          this.buffer = this.buffer.subarray(this.buffer.length - 1024);
        }
        return;
      }
      const header = this.buffer.subarray(0, headerEnd).toString('ascii');
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const length = parseInt(match[1], 10);
      const total = headerEnd + 4 + length;
      if (this.buffer.length < total) return;
      const body = this.buffer.subarray(headerEnd + 4, total).toString('utf8');
      this.buffer = this.buffer.subarray(total);

      let message;
      try {
        message = JSON.parse(body);
      } catch (err) {
        this.log(`Invalid JSON-RPC payload: ${err.message}`);
        continue;
      }
      this._dispatch(message);
    }
  }

  _dispatch(msg) {
    if (!msg || typeof msg !== 'object') return;
    // Response to a server-initiated request.
    if (msg.method === undefined && msg.id !== undefined) {
      const entry = this.pending.get(msg.id);
      if (entry) {
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(Object.assign(new Error(msg.error.message || 'RPC error'), { code: msg.error.code }));
        else entry.resolve(msg.result);
      }
      return;
    }
    if (!msg.method) return;

    if (msg.id !== undefined && msg.id !== null) {
      Promise.resolve()
        .then(() => this.onRequest(msg.method, msg.params || {}))
        .then(
          (result) => {
            this.send({ jsonrpc: '2.0', id: msg.id, result: result === undefined ? null : result });
          },
          (err) => {
            const code = err && typeof err.code === 'number' ? err.code : -32603;
            this.log(`Request ${msg.method} failed: ${err && err.stack ? err.stack : err}`);
            this.send({
              jsonrpc: '2.0',
              id: msg.id,
              error: { code, message: (err && err.message) || String(err) },
            });
          }
        );
    } else {
      try {
        Promise.resolve(this.onNotification(msg.method, msg.params || {})).catch((err) => {
          this.log(`Notification ${msg.method} failed: ${err && err.stack ? err.stack : err}`);
        });
      } catch (err) {
        this.log(`Notification ${msg.method} threw: ${err && err.stack ? err.stack : err}`);
      }
    }
  }

  send(payload) {
    if (this.closed) return;
    const json = JSON.stringify(payload);
    const body = Buffer.from(json, 'utf8');
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii');
    try {
      this.output.write(header);
      this.output.write(body);
    } catch (err) {
      this.log(`Write failed: ${err.message}`);
    }
  }

  notify(method, params) {
    this.send({ jsonrpc: '2.0', method, params });
  }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ jsonrpc: '2.0', id, method, params });
      // Never hang forever on a client that ignores a request.
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`Request timeout: ${method}`));
      }, 30000);
      if (timer.unref) timer.unref();
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const { reject } of this.pending.values()) reject(new Error('Connection closed'));
    this.pending.clear();
  }
}

module.exports = { StdioConnection };
