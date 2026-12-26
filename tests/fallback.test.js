'use strict';

/**
 * Verifies the plugin works on machines WITHOUT HBuilderX installed
 * (useHBuilderXTypes: false -> bundled fallback .d.ts types).
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const { LspTestClient } = require('./client');
const M = require('./huncrow-mirror');
const { positionAt } = require('../src/util');

function uriOf(p) { return pathToFileURL(p).href; }

test('Fallback mode (no HBuilderX types): UTS types, uni API, Vue ref and lifecycle work', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'huncrow-fallback-')));
  const file = path.join(dir, 'main.uts');
  const src = [
    'import { ref } from "vue"',
    'const n: Int = 1',
    'const obj = new UTSJSONObject()',
    'obj.set("k", "v")',
    'uni.showToast({ title: "ok" })',
    'onLoad((opts) => { console.log(opts) })',
    'const r = ref(0)',
    'const v: number = r.value',
    '',
  ].join('\n');
  fs.writeFileSync(file, src);

  const client = new LspTestClient();
  try {
    await client.request('initialize', client.initializeParams(uriOf(dir), { useHBuilderXTypes: false }));
    client.notify('initialized', {});
    client.notify('textDocument/didOpen', {
      textDocument: { uri: uriOf(file), languageId: 'uts', version: 1, text: src },
    });
    const d = await client.waitForDiagnostics(uriOf(file), 1);
    assert.deepEqual(d.diagnostics, [], `fallback mode produced false diagnostics: ${JSON.stringify(d.diagnostics)}`);

    // `uni.` member completion still offers showToast from fallback types.
    const pos = positionAt(src, src.indexOf('showToast') + 2);
    const comp = M.decodeCompletion(await client.request('textDocument/completion', {
      textDocument: { uri: uriOf(file) }, position: pos, context: { triggerKind: 1 },
    }), src, 'utf-16');
    assert.ok(comp.some((i) => i.label === 'showToast'), 'fallback uni completions include showToast');

    // Semantic tokens decode with zero drops in fallback mode.
    const raw = await client.request('textDocument/semanticTokens/full', { textDocument: { uri: uriOf(file) } });
    const legend = [
      'namespace', 'type', 'class', 'enum', 'interface', 'typeParameter', 'parameter', 'variable',
      'property', 'enumMember', 'function', 'method', 'keyword', 'modifier', 'comment',
    ];
    const dec = M.decodeSemanticTokens(raw, legend, src, 'utf-16');
    assert.equal(dec.length, raw.data.length / 5);
    assert.ok(dec.some((t) => t.text === 'Int' && t.kind === 1), 'Int colored as type in fallback mode');
  } finally {
    try {
      await client.request('shutdown', null, 3000);
      client.notify('exit', {});
    } catch { /* ignore */ }
    await client.kill();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
