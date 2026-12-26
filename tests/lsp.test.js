'use strict';

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const { LspTestClient } = require('./client');
const M = require('./huncrow-mirror');
const { positionAt, offsetAt } = require('../src/util');
const { SEMANTIC_KINDS_BY_TYPE } = M;

function uriOf(p) {
  return pathToFileURL(p).href;
}

function sliceOfRange(text, range) {
  return text.slice(offsetAt(text, range.start), offsetAt(text, range.end));
}

function findOffsets(text, needle) {
  const out = [];
  let i = 0;
  while (true) {
    const idx = text.indexOf(needle, i);
    if (idx === -1) break;
    out.push(idx);
    i = idx + Math.max(1, needle.length);
  }
  return out;
}

function posOfWord(text, needle, occurrence = 0) {
  const hits = findOffsets(text, needle);
  assert.ok(hits.length > occurrence, `expected to find ${needle} (${occurrence + 1}th) in text`);
  return positionAt(text, hits[occurrence]);
}

describe('Huncrow UTS / UVue Language Server (Huncrow-client protocol mirror)', { timeout: 90000 }, function () {

  let dir;
  let client;
  let mathUtsPath, indexUvuePath, otherUvuePath, badUtsPath, messyUtsPath, unicodeUtsPath;
  let indexText, mathText, otherText;

  const mathSrc = [
    'export interface UserInfo {',
    '  name: string',
    '  age: number',
    '}',
    '',
    'export function add(a: number, b: number): number {',
    '  return a + b',
    '}',
    '',
    'export function sharedUtil(value: string): string {',
    '  return value.trim()',
    '}',
    '',
  ].join('\n');

  const indexSrc = [
    '<template>',
    '  <!-- #ifdef APP-ANDROID -->',
    '  <view class="wrap" :style="wrapStyle">',
    '    <text>{{ msg }}</text>',
    '    <text>{{ msg + suffix }}</text>',
    '    <button @click="onTap">确定</button>',
    '  </view>',
    '</template>',
    '<script setup lang="uts">',
    "import Context from 'android.content.Context'",
    "import { add } from '@/utils/math.uts'",
    '',
    'const msg: string = "你好 UTS"',
    'const suffix: string = "!"',
    'const count: Int = add(1, 2)',
    'const jsonObj = new UTSJSONObject()',
    '',
    'function onTap(): void {',
    '  uni.showToast({ title: msg, icon: "none" })',
    '  console.log(count, jsonObj)',
    '}',
    '</script>',
    '<style>',
    '.wrap { padding: 10px; }',
    '</style>',
    '',
  ].join('\n');

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'huncrow-uts-e2e-'));
    fs.mkdirSync(path.join(dir, 'utils'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'pages', 'index'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        target: 'ES2020', module: 'ESNext', moduleResolution: 'Bundler',
        strict: false, baseUrl: '.', paths: { '@/*': ['./*'] },
      },
      include: ['**/*.uts', '**/*.uvue'],
    }, null, 2));

    mathUtsPath = path.join(dir, 'utils', 'math.uts');
    indexUvuePath = path.join(dir, 'pages', 'index', 'index.uvue');
    otherUvuePath = path.join(dir, 'pages', 'other.uvue');
    badUtsPath = path.join(dir, 'bad.uts');
    messyUtsPath = path.join(dir, 'messy.uts');
    unicodeUtsPath = path.join(dir, 'unicode.uts');

    fs.writeFileSync(mathUtsPath, mathSrc);
    fs.writeFileSync(indexUvuePath, indexSrc);
    mathText = mathSrc;
    indexText = indexSrc;

    otherText = [
      '<script lang="uts">',
      "import { sharedUtil } from '@/utils/math.uts'",
      'const res: string = sharedUtil("  hi  ")',
      'export default { res }',
      '</script>',
      '',
    ].join('\n');
    fs.writeFileSync(otherUvuePath, otherText);

    client = new LspTestClient({ env: { HUNCROW_UTS_DEBUG: '1' } });
    const initRes = await client.request('initialize', client.initializeParams(uriOf(dir), {}));
    client.initResult = initRes;
    client.notify('initialized', {});

    // Open documents exactly as Huncrow does (languageId from lsp.servers `languages`).
    client.notify('textDocument/didOpen', {
      textDocument: { uri: uriOf(indexUvuePath), languageId: 'uvue', version: 1, text: indexText },
    });
    client.notify('textDocument/didOpen', {
      textDocument: { uri: uriOf(otherUvuePath), languageId: 'uvue', version: 1, text: otherText },
    });
    client.notify('textDocument/didOpen', {
      textDocument: { uri: uriOf(mathUtsPath), languageId: 'uts', version: 1, text: mathText },
    });

    await Promise.all([
      client.waitForDiagnostics(uriOf(indexUvuePath), 1),
      client.waitForDiagnostics(uriOf(mathUtsPath), 1),
    ]);
  });

  after(async () => {
    if (client) await client.kill();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  test('1. initialize capabilities match Huncrow client decoders', () => {
    const cap = client.initResult.capabilities;
    assert.equal(cap.positionEncoding, 'utf-16');
    assert.equal(cap.textDocumentSync.openClose, true);
    assert.equal(cap.textDocumentSync.change, 1);
    assert.equal(cap.diagnosticProvider, undefined, 'server uses push diagnostics, not pull');
    assert.equal(cap.completionProvider && typeof cap.completionProvider, 'object');
    assert.equal(cap.hoverProvider, true);
    assert.equal(cap.definitionProvider, true);
    assert.equal(cap.referencesProvider, true);
    assert.equal(cap.renameProvider.prepareProvider, true);
    assert.equal(cap.documentSymbolProvider, true);
    assert.equal(cap.documentFormattingProvider, true);
    assert.equal(cap.codeActionProvider.resolveProvider, false);
    assert.equal(cap.semanticTokensProvider.full, true);
    // Every legend token type must be in Huncrow's semanticTokenKinds map (never SemanticNone).
    for (const t of cap.semanticTokensProvider.legend.tokenTypes) {
      assert.ok(SEMANTIC_KINDS_BY_TYPE[t] !== undefined, `legend token "${t}" is dropped by Huncrow`);
    }
  });

  test('2. UTS & UVue push diagnostics: clean code has 0 false errors, real bugs reported', async () => {
    const dIndex = await client.waitForDiagnostics(uriOf(indexUvuePath), 1);
    assert.deepEqual(dIndex.diagnostics, [], `unexpected diagnostics on clean index.uvue: ${JSON.stringify(dIndex.diagnostics)}`);

    // Introduce a real bug in .uts and verify it is reported at exact identifier range.
    const badText = 'import { add } from "./utils/math.uts"\nconst a: Int = 1\nconst b = notDefinedAnywhere(a)\n';
    client.notify('textDocument/didOpen', {
      textDocument: { uri: uriOf(badUtsPath), languageId: 'uts', version: 1, text: badText },
    });
    const dBad = await client.waitForDiagnostics(uriOf(badUtsPath), 1);
    const undefDiag = dBad.diagnostics.find((d) => d.code === 2304);
    assert.ok(undefDiag, `expected TS2304 for notDefinedAnywhere, got ${JSON.stringify(dBad.diagnostics)}`);
    assert.equal(sliceOfRange(badText, undefDiag.range), 'notDefinedAnywhere');
  });

  test('3. UTS completion: uni.showToast + standard TS items decode cleanly in Huncrow mirror', async () => {
    const filePath = mathUtsPath;
    const text = mathSrc + '\nuni.\n';
    client.notify('textDocument/didChange', {
      textDocument: { uri: uriOf(filePath), version: 2 },
      contentChanges: [{ text }],
    });
    await client.waitForDiagnostics(uriOf(filePath), 2);

    try {
      const pos = positionAt(text, text.lastIndexOf('uni.') + 4);
      const raw = await client.request('textDocument/completion', {
        textDocument: { uri: uriOf(filePath) },
        position: pos,
        context: { triggerKind: 1 },
      });
      const items = M.decodeCompletion(raw, text, 'utf-16');
      assert.ok(items.length > 50, `expected many uni API completions, got ${items.length}`);
      assert.ok(items.some((i) => i.label === 'showToast'), 'expected showToast in uni completions');
    } finally {
      // Always restore original math.uts content, even on assertion failure.
      client.notify('textDocument/didChange', {
        textDocument: { uri: uriOf(filePath), version: 3 },
        contentChanges: [{ text: mathSrc }],
      });
      await client.waitForDiagnostics(uriOf(filePath), 3);
    }
  });

  test('4. UVue auto-import completion: inserts import INSIDE <script> and symbol at cursor', async () => {
    // Start without importing sharedUtil, type `sharedUtil` reference.
    let text = indexText.replace(
      "const count: Int = add(1, 2)",
      "const count: Int = add(1, 2)\nconst trimmed = sh"
    );
    client.notify('textDocument/didChange', {
      textDocument: { uri: uriOf(indexUvuePath), version: 2 },
      contentChanges: [{ text }],
    });
    await client.waitForDiagnostics(uriOf(indexUvuePath), 2);

    const pos = positionAt(text, text.indexOf('const trimmed = sh') + 'const trimmed = sh'.length);
    const raw = await client.request('textDocument/completion', {
      textDocument: { uri: uriOf(indexUvuePath) },
      position: pos,
      context: { triggerKind: 1 },
    });
    const items = M.decodeCompletion(raw, text, 'utf-16');
    const autoItem = items.find((i) => i.label === 'sharedUtil');
    assert.ok(autoItem, `expected sharedUtil auto-import completion, got: ${items.slice(0, 10).map((i) => i.label).join(', ')}`);
    assert.ok(autoItem.additionalTextEdits.length > 0, 'expected auto-import additionalTextEdits');

    // Apply LSP textEdit (or insertText) + additionalTextEdits like Huncrow.
    const mainEdit = autoItem.replace
      ? { start: autoItem.replace.start, end: autoItem.replace.end, newText: autoItem.insertText }
      : { start: pos === 0 ? 0 : offsetAt(text, pos), end: offsetAt(text, pos), newText: autoItem.insertText };
    let cursorStart = mainEdit.start;
    let cursorEnd = mainEdit.end;
    if (!autoItem.replace) {
      // No textEdit -> Huncrow replaces current word prefix; our word is `sh`.
      const wordStart = text.lastIndexOf('sh', offsetAt(text, pos)) ;
      cursorStart = wordStart >= 0 && wordStart >= offsetAt(text, pos) - 2 ? wordStart : offsetAt(text, pos);
      cursorEnd = offsetAt(text, pos);
    }
    const allEdits = [{ start: cursorStart, end: cursorEnd, newText: mainEdit.newText }, ...autoItem.additionalTextEdits];
    const next = M.applyTextEdits(text, allEdits);

    // Verify import landed inside <script ...> ... </script> and before usage.
    const scriptOpenEnd = next.indexOf('>', next.indexOf('<script')) + 1;
    const scriptClose = next.indexOf('</script>');
    const importIdx = next.indexOf('sharedUtil', 0);
    assert.ok(importIdx > scriptOpenEnd && importIdx < scriptClose, `auto-import must be inside <script>: \n${next}`);

    // Verify completion applied and no diagnostics on new text after apply (version 3).
    client.notify('textDocument/didChange', {
      textDocument: { uri: uriOf(indexUvuePath), version: 3 },
      contentChanges: [{ text: next }],
    });
    const d3 = await client.waitForDiagnostics(uriOf(indexUvuePath), 3);
    assert.ok(!d3.diagnostics.some((d) => d.message.includes('Cannot find name \'sharedUtil\'')), `sharedUtil still unresolved: ${JSON.stringify(d3.diagnostics)}`);

    // Restore clean indexText for subsequent tests.
    client.notify('textDocument/didChange', {
      textDocument: { uri: uriOf(indexUvuePath), version: 4 },
      contentChanges: [{ text: indexText }],
    });
    await client.waitForDiagnostics(uriOf(indexUvuePath), 4);
  });

  test('5. UVue template completions: {{ }} expressions, tag names, directives, CSS', async () => {
    const uri = uriOf(indexUvuePath);

    // (a) Inside {{ msg + suffix }} complete after 'm' -> finds msg/suffix from script.
    const exprOffset = indexText.indexOf('msg + suffix') + 1; // after `m`? choose position right after `msg`
    const exprPos = positionAt(indexText, indexText.indexOf('msg + suffix') + 2);
    const exprComp = M.decodeCompletion(await client.request('textDocument/completion', {
      textDocument: { uri }, position: exprPos, context: { triggerKind: 1 },
    }), indexText, 'utf-16');
    assert.ok(exprComp.some((i) => i.label === 'msg' || i.label === 'suffix'), `expected script vars in {{ }} completion, got ${exprComp.slice(0, 5).map((i) => i.label)}`);
    assert.ok(exprOffset > 0);

    // (b) Tag completion for `<vi`
    const tagSnippet = '<template>\n  <vi\n</template>\n<script setup lang="uts">\nconst a = 1\n</script>\n';
    const tagPath = path.join(dir, 'pages', 'TagTest.uvue');
    fs.writeFileSync(tagPath, tagSnippet);
    client.notify('textDocument/didOpen', {
      textDocument: { uri: uriOf(tagPath), languageId: 'uvue', version: 1, text: tagSnippet },
    });
    await client.waitForDiagnostics(uriOf(tagPath), 1);
    const tagPos = positionAt(tagSnippet, tagSnippet.indexOf('<vi') + 3);
    const tagComp = M.decodeCompletion(await client.request('textDocument/completion', {
      textDocument: { uri: uriOf(tagPath) }, position: tagPos, context: { triggerKind: 1 },
    }), tagSnippet, 'utf-16');
    const viewItem = tagComp.find((i) => i.label === 'view');
    assert.ok(viewItem && viewItem.replace, 'expected <view> snippet item with textEdit (decoded as replace)');
    assert.equal(viewItem.snippet, true);
    const appliedTag = M.applyTextEdits(tagSnippet, [{ start: viewItem.replace.start, end: viewItem.replace.end, newText: viewItem.insertText }]);
    assert.ok(appliedTag.includes('<view>'), `tag snippet not applied cleanly: ${appliedTag}`);
    assert.ok(!appliedTag.includes('<vi>') && !appliedTag.includes('<v<view>'), `tag prefix not replaced cleanly: ${appliedTag}`);
    client.notify('textDocument/didClose', { textDocument: { uri: uriOf(tagPath) } });

    // (c) Directive completion `@cl` -> @click
    const dirSnippet = '<template>\n  <button @cl>ok</button>\n</template>\n<script setup lang="uts">\nfunction onC() {}\n</script>\n';
    const dirPath = path.join(dir, 'pages', 'DirTest.uvue');
    fs.writeFileSync(dirPath, dirSnippet);
    client.notify('textDocument/didOpen', {
      textDocument: { uri: uriOf(dirPath), languageId: 'uvue', version: 1, text: dirSnippet },
    });
    await client.waitForDiagnostics(uriOf(dirPath), 1);
    const dirPos = positionAt(dirSnippet, dirSnippet.indexOf('@cl') + 3);
    const dirComp = M.decodeCompletion(await client.request('textDocument/completion', {
      textDocument: { uri: uriOf(dirPath) }, position: dirPos, context: { triggerKind: 1 },
    }), dirSnippet, 'utf-16');
    assert.ok(dirComp.some((i) => i.label === '@click'), `expected @click directive completion, got ${dirComp.slice(0, 8).map((i) => i.label)}`);
    client.notify('textDocument/didClose', { textDocument: { uri: uriOf(dirPath) } });

    // (d) CSS property completion inside <style>
    const cssPos = positionAt(indexText, indexText.indexOf('padding: 10px') + 3);
    const cssComp = M.decodeCompletion(await client.request('textDocument/completion', {
      textDocument: { uri }, position: cssPos, context: { triggerKind: 1 },
    }), indexText, 'utf-16');
    assert.ok(cssComp.some((i) => i.label === 'padding'), `expected padding CSS completion, got ${cssComp.slice(0, 5).map((i) => i.label)}`);
  });

  test('6. Hover: script type info, template {{ }} variable hover, tag hover', async () => {
    const uri = uriOf(indexUvuePath);
    // Template {{ msg }} hover -> `msg` from script (`string`).
    const msgInTemplatePos = positionAt(indexText, indexText.indexOf('{{ msg }}') + 4);
    const hover = await client.request('textDocument/hover', { textDocument: { uri }, position: msgInTemplatePos });
    assert.ok(hover && hover.contents && hover.contents.value, 'expected hover on {{ msg }}');
    assert.ok(hover.contents.value.includes('msg'), `unexpected hover content: ${hover.contents.value}`);
    assert.ok(hover.contents.value.includes('string'), `expected string type in hover: ${hover.contents.value}`);

    // Tag <view> hover -> component doc.
    const viewTagPos = positionAt(indexText, indexText.indexOf('<view') + 2);
    const tagHover = await client.request('textDocument/hover', { textDocument: { uri }, position: viewTagPos });
    assert.ok(tagHover && tagHover.contents.value.includes('<view>'), 'expected tag documentation hover on <view>');

    // Script hover on `onTap` call site `@click="onTap"`.
    const onTapPos = positionAt(indexText, indexText.indexOf('@click="onTap"') + 10);
    const fnHover = await client.request('textDocument/hover', { textDocument: { uri }, position: onTapPos });
    assert.ok(fnHover && fnHover.contents.value.includes('onTap'), `expected hover on onTap, got ${JSON.stringify(fnHover)}`);
  });

  test('7. Definition: template expression -> <script>, .uvue -> cross-file .uts function', async () => {
    const uri = uriOf(indexUvuePath);

    // (a) Definition of `msg` inside `{{ msg }}` must jump to `const msg` inside <script> (offset > script start).
    const defInTpl = await client.request('textDocument/definition', {
      textDocument: { uri },
      position: positionAt(indexText, indexText.indexOf('{{ msg }}') + 3),
    });
    assert.ok(Array.isArray(defInTpl) && defInTpl.length >= 1, `expected definition from template {{ msg }}, got ${JSON.stringify(defInTpl)}`);
    const target0 = defInTpl[0];
    assert.equal(target0.uri, uri);
    assert.equal(sliceOfRange(indexText, target0.range), 'msg');
    const targetOffset = offsetAt(indexText, target0.range.start);
    const scriptInnerStart = indexText.indexOf('<script setup lang="uts">') + '<script setup lang="uts">'.length;
    assert.ok(targetOffset > scriptInnerStart, `definition must point into <script> (got offset ${targetOffset}, script start ${scriptInnerStart})`);

    // (b) Cross-file definition `add` from index.uvue -> math.uts declaration.
    const defAdd = await client.request('textDocument/definition', {
      textDocument: { uri },
      position: positionAt(indexText, indexText.indexOf('add(1, 2)') + 1),
    });
    assert.ok(Array.isArray(defAdd) && defAdd.length >= 1, 'expected definition of imported add');
    assert.equal(defAdd[0].uri, uriOf(mathUtsPath), 'definition of add should jump to math.uts');
    assert.equal(sliceOfRange(mathText, defAdd[0].range), 'add');
  });

  test('8. References & Rename across .uts and .uvue files', async () => {
    // References of sharedUtil at its definition in math.uts (Huncrow passes includeDeclaration: false).
    const mathUri = uriOf(mathUtsPath);
    const sharedDeclPos = positionAt(mathText, mathText.indexOf('function sharedUtil') + 'function '.length);
    const refs = await client.request('textDocument/references', {
      textDocument: { uri: mathUri },
      position: sharedDeclPos,
      context: { includeDeclaration: false },
    });
    assert.ok(Array.isArray(refs) && refs.length >= 2, `expected references in math.uts + other.uvue, got ${JSON.stringify(refs)}`);
    for (const loc of refs) {
      const txt = loc.uri === uriOf(otherUvuePath) ? otherText : mathText;
      assert.equal(sliceOfRange(txt, loc.range), 'sharedUtil', 'reference range must cover exact identifier text');
    }

    // Rename sharedUtil -> sharedHelper via prepareRename + rename, decode with Huncrow mirror.
    const prep = await client.request('textDocument/prepareRename', {
      textDocument: { uri: mathUri },
      position: sharedDeclPos,
    });
    assert.ok(prep && prep.range, 'prepareRename must return range');
    assert.equal(sliceOfRange(mathText, prep.range), 'sharedUtil');

    const wsEdit = await client.request('textDocument/rename', {
      textDocument: { uri: mathUri },
      position: sharedDeclPos,
      newName: 'sharedHelper',
    });
    const decodedFiles = M.decodeWorkspaceEdit(wsEdit, (uri) => {
      const p = uri.startsWith('file:') ? require('url').fileURLToPath(uri) : uri;
      if (p === mathUtsPath) return mathText;
      if (p === otherUvuePath) return otherText;
      return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : undefined;
    }, 'utf-16');

    assert.ok(decodedFiles.length >= 2, 'rename must edit both math.uts and other.uvue');
    for (const f of decodedFiles) {
      const updated = M.applyTextEdits(f.text, f.edits);
      assert.ok(updated.includes('sharedHelper'), 'rename applied must contain new name');
      assert.ok(!updated.includes('sharedUtil'), 'rename applied must not leave old name');
    }
  });

  test('9. DocumentSymbol outline: functions/classes/interfaces + SFC blocks, valid ranges', async () => {
    const utsSyms = await client.request('textDocument/documentSymbol', { textDocument: { uri: uriOf(mathUtsPath) } });
    assert.ok(Array.isArray(utsSyms) && utsSyms.length > 0);
    const names = utsSyms.map((s) => s.name);
    assert.ok(names.includes('UserInfo') && names.includes('add') && names.includes('sharedUtil'), `unexpected outline names: ${names}`);
    for (const s of utsSyms) {
      const r = M.protocolRangeOffsets(s.range, mathText);
      const sel = M.protocolRangeOffsets(s.selectionRange, mathText);
      assert.ok(s.kind >= 1 && s.kind <= 26);
      assert.ok(r.end >= sel.start && sel.end <= r.end || sel.start >= r.start, 'selection inside range');
      assert.ok(s.name.length > 0);
    }

    const uvueSyms = await client.request('textDocument/documentSymbol', { textDocument: { uri: uriOf(indexUvuePath) } });
    const uNames = uvueSyms.map((s) => s.name);
    assert.ok(uNames.includes('onTap'), `expected onTap in uvue outline, got ${uNames}`);
    assert.ok(uNames.some((n) => n.startsWith('template')), `expected template block symbol, got ${uNames}`);
  });

  test('10. Formatting: .uts via TS formatter and .uvue via Prettier keeping lang="uts"', async () => {
    const messy = 'function   foo(  a:number,b:string ):string{\nreturn b+a\n}\nfoo( 1,"x" )\n';
    fs.writeFileSync(messyUtsPath, messy);
    client.notify('textDocument/didOpen', {
      textDocument: { uri: uriOf(messyUtsPath), languageId: 'uts', version: 1, text: messy },
    });
    await client.waitForDiagnostics(uriOf(messyUtsPath), 1);
    const utsEditsRaw = await client.request('textDocument/formatting', {
      textDocument: { uri: uriOf(messyUtsPath) },
      options: { tabSize: 2, insertSpaces: true },
    });
    const utsEdits = M.decodeWireTextEdits(utsEditsRaw, messy, 'utf-16', 'formatting');
    const formattedUts = M.applyTextEdits(messy, utsEdits);
    assert.ok(formattedUts.includes('function foo(a: number, b: string): string {'), `unexpected formatted uts: \n${formattedUts}`);

    const messyUvue = '<template><view><text>hi</text></view></template>\n<script lang="uts">\nfunction   a( ):number{return 1}\n</script>\n<style>\n.a{color:red}\n</style>\n';
    const messyUvuePath = path.join(dir, 'messy.uvue');
    fs.writeFileSync(messyUvuePath, messyUvue);
    client.notify('textDocument/didOpen', {
      textDocument: { uri: uriOf(messyUvuePath), languageId: 'uvue', version: 1, text: messyUvue },
    });
    await client.waitForDiagnostics(uriOf(messyUvuePath), 1);
    const uvRaw = await client.request('textDocument/formatting', {
      textDocument: { uri: uriOf(messyUvuePath) },
      options: { tabSize: 2, insertSpaces: true },
    });
    const uvEdits = M.decodeWireTextEdits(uvRaw, messyUvue, 'utf-16', 'formatting');
    const formattedUv = M.applyTextEdits(messyUvue, uvEdits);
    assert.ok(formattedUv.includes('<script lang="uts">'), `lang="uts" must be preserved after format:\n${formattedUv}`);
    assert.ok(!formattedUv.includes('lang="ts"'), `unexpected leftover lang="ts":\n${formattedUv}`);
    assert.ok(formattedUv.includes('function a(): number'), `script not formatted:\n${formattedUv}`);
  });

  test('11. CodeAction: organize imports returns valid non-overlapping WorkspaceEdit', async () => {
    const impText = [
      "import { add } from './utils/math.uts'",
      "import { onShow } from '@dcloudio/uni-app'",
      'const x = onShow',
      'const y = add(1, 2)',
      '',
    ].join('\n');
    const impPath = path.join(dir, 'imp.uts');
    fs.writeFileSync(impPath, impText);
    client.notify('textDocument/didOpen', {
      textDocument: { uri: uriOf(impPath), languageId: 'uts', version: 1, text: impText },
    });
    await client.waitForDiagnostics(uriOf(impPath), 1);

    const actions = await client.request('textDocument/codeAction', {
      textDocument: { uri: uriOf(impPath) },
      range: { start: { line: 0, character: 0 }, end: { line: 3, character: 0 } },
      context: { diagnostics: [], only: ['source.organizeImports'] },
    });
    assert.ok(Array.isArray(actions), 'codeAction must return array');
    for (const act of actions) {
      assert.ok(typeof act.title === 'string' && act.title.length > 0);
      if (act.edit) {
        const files = M.decodeWorkspaceEdit(act.edit, () => impText, 'utf-16');
        assert.ok(files.length >= 1);
      }
    }
    client.notify('textDocument/didClose', { textDocument: { uri: uriOf(impPath) } });
  });

  test('12. Semantic tokens: ZERO dropped by Huncrow decoder + keywords/tags/types colored', async () => {
    // Re-sync index.uvue and math.uts to known text so this test is self-contained.
    client.notify('textDocument/didChange', {
      textDocument: { uri: uriOf(indexUvuePath), version: 99 },
      contentChanges: [{ text: indexText }],
    });
    client.notify('textDocument/didChange', {
      textDocument: { uri: uriOf(mathUtsPath), version: 99 },
      contentChanges: [{ text: mathText }],
    });
    await Promise.all([
      client.waitForDiagnostics(uriOf(indexUvuePath), 99),
      client.waitForDiagnostics(uriOf(mathUtsPath), 99),
    ]);

    for (const [filePath, text, label] of [
      [indexUvuePath, indexText, 'index.uvue'],
      [mathUtsPath, mathText, 'math.uts'],
    ]) {
      const raw = await client.request('textDocument/semanticTokens/full', { textDocument: { uri: uriOf(filePath) } });
      const legend = client.initResult.capabilities.semanticTokensProvider.legend.tokenTypes;
      const tokens = M.decodeSemanticTokens(raw, legend, text, 'utf-16');
      const serverTokenCount = raw.data.length / 5;
      if (tokens.length !== serverTokenCount) {
        let line = 0, ch = 0;
        const starts = text.split('\n').reduce((acc, l, i) => { acc.push(i === 0 ? 0 : acc[i - 1] + text.split('\n')[i - 1].length + 1); return acc; }, []);
        const dropped = [];
        for (let i = 0; i < raw.data.length; i += 5) {
          line += raw.data[i];
          ch = raw.data[i] === 0 ? ch + raw.data[i + 1] : raw.data[i + 1];
          const st = starts[line] + ch;
          const slice = text.slice(st, st + raw.data[i + 2]);
          const found = tokens.some((t) => t.start === st && t.end === st + raw.data[i + 2]);
          if (!found) dropped.push({ line, ch, len: raw.data[i + 2], type: legend[raw.data[i + 3]], text: slice, nearby: tokens.filter((t) => Math.abs(t.start - st) < 40).map((t) => [t.start, t.end, t.text]) });
        }
        console.error('DROPPED DETAILS for', label, JSON.stringify(dropped, null, 2));
      }
      assert.equal(tokens.length, serverTokenCount, `Huncrow dropped ${serverTokenCount - tokens.length} semantic tokens in ${label}`);

      for (const t of tokens) {
        assert.ok(t.text.length > 0 && !/[\r\n]/.test(t.text), 'tokens must be non-empty single-line slices');
        assert.equal(t.kind !== 0, true, 'every decoded token must have non-none kind');
      }

      const highlighted = M.semanticHighlightPlainText(text, tokens);
      const colorsFor = (needle) => highlighted.filter((s) => s.text === needle).map((s) => s.color);

      if (label === 'math.uts') {
        assert.ok(highlighted.some((s) => s.color === 'keyword' && (s.text === 'export' || s.text === 'function')), 'keywords must be colored');
        assert.ok(highlighted.some((s) => s.color === 'function' && s.text === 'add'), `add must be colored as function: ${JSON.stringify(highlighted.slice(0, 10))}`);
        assert.ok(highlighted.some((s) => s.color === 'type' && s.text === 'UserInfo'), 'interface UserInfo must be colored as type');
      } else {
        assert.ok(highlighted.some((s) => s.color === 'keyword' && s.text === 'import'), 'import keyword in uvue script must be colored');
        assert.ok(highlighted.some((s) => s.color === 'comment' && s.text.includes('#ifdef')), 'conditional compilation comment in template must be colored');
        // `<view` tag name `view` colored as type (Huncrow SemanticType -> TokenType).
        const viewColors = highlighted.filter((s) => s.color === 'type' && s.text === 'view');
        assert.ok(viewColors.length >= 1, `expected template tag view colored as type, got: ${JSON.stringify(highlighted.filter((s) => s.text.includes('view')).slice(0, 5))}`);
        // Template interpolation {{ msg }} -> msg colored as variable/constant (not plain text).
        const msgColored = highlighted.some((s) => (s.color === 'variable' || s.color === 'constant') && s.text === 'msg');
        assert.ok(msgColored, 'identifier inside template {{ msg }} should get semantic variable coloring');
        assert.ok(colorsFor('Int').includes('type'), 'Int type alias must be colored as type');
      }
    }
  });

  test('13. Unicode precision: emoji & Chinese identifiers hover/rename/semantic ranges exact', async () => {
    const uniSrc = 'const s = "😀😀😀" // 😀 注释\nconst 变量甲: Int = 10\nfunction 计算加一(n: Int): Int { return n + 变量甲 }\n计算加一(1)\n';
    fs.writeFileSync(unicodeUtsPath, uniSrc);
    client.notify('textDocument/didOpen', {
      textDocument: { uri: uriOf(unicodeUtsPath), languageId: 'uts', version: 1, text: uniSrc },
    });
    await client.waitForDiagnostics(uriOf(unicodeUtsPath), 1);

    const pVar = positionAt(uniSrc, uniSrc.lastIndexOf('变量甲') + 1); // usage inside 计算加一
    const hover = await client.request('textDocument/hover', {
      textDocument: { uri: uriOf(unicodeUtsPath) },
      position: pVar,
    });
    assert.ok(hover && hover.range, 'expected hover with range on 变量甲 after emoji');
    assert.equal(sliceOfRange(uniSrc, hover.range), '变量甲');

    const raw = await client.request('textDocument/semanticTokens/full', { textDocument: { uri: uriOf(unicodeUtsPath) } });
    const tokens = M.decodeSemanticTokens(raw, client.initResult.capabilities.semanticTokensProvider.legend.tokenTypes, uniSrc, 'utf-16');
    assert.equal(tokens.length, raw.data.length / 5, 'no tokens dropped with emoji/CJK content');
    assert.ok(tokens.some((t) => t.text === '变量甲'), 'semantic token covers exact CJK identifier');
  });

  test('13b. Rapid typing stress & completion latency well under Huncrow 1500ms budget', async () => {
    const fPath = path.join(dir, 'stress.uts');
    let cur = 'import { add } from "./utils/math.uts"\nconst result = \n';
    fs.writeFileSync(fPath, cur);
    client.notify('textDocument/didOpen', {
      textDocument: { uri: uriOf(fPath), languageId: 'uts', version: 1, text: cur },
    });
    await client.waitForDiagnostics(uriOf(fPath), 1);

    const snippet = 'add(10, 20) + UTSJSONObject;';
    let ver = 1;
    for (let i = 1; i <= snippet.length; i++) {
      ver++;
      cur = 'import { add } from "./utils/math.uts"\nconst result = ' + snippet.slice(0, i) + '\n';
      client.notify('textDocument/didChange', {
        textDocument: { uri: uriOf(fPath), version: ver },
        contentChanges: [{ text: cur }],
      });
      // Interleave semanticTokens requests while typing.
      if (i % 4 === 0) {
        const raw = await client.request('textDocument/semanticTokens/full', { textDocument: { uri: uriOf(fPath) } });
        const dec = M.decodeSemanticTokens(raw, client.initResult.capabilities.semanticTokensProvider.legend.tokenTypes, cur, 'utf-16');
        assert.equal(dec.length, raw.data.length / 5);
      }
    }
    await client.waitForDiagnostics(uriOf(fPath), ver);

    // Warm member completion then measure round-trip latency.
    const memberPos = positionAt(cur, cur.indexOf('UTSJSONObject') + 3);
    const t0 = Date.now();
    const comp1 = M.decodeCompletion(await client.request('textDocument/completion', {
      textDocument: { uri: uriOf(fPath) }, position: memberPos, context: { triggerKind: 1 },
    }), cur, 'utf-16');
    const dt1 = Date.now() - t0;
    assert.ok(comp1.length > 0, 'expected completions for UTSJSONObject');

    const uPos = positionAt(cur, cur.lastIndexOf('UTSJSONObject') + 'UTSJSONObject'.length);
    const t1 = Date.now();
    await client.request('textDocument/completion', {
      textDocument: { uri: uriOf(fPath) }, position: uPos, context: { triggerKind: 1 },
    });
    const dt2 = Date.now() - t1;
    console.log(`      latency: completion1=${dt1}ms, completion2=${dt2}ms (Huncrow budget: 1500ms)`);
    assert.ok(dt1 < 1200 && dt2 < 1200, `completion latency must be well below 1500ms budget, got ${dt1}ms / ${dt2}ms`);
    client.notify('textDocument/didClose', { textDocument: { uri: uriOf(fPath) } });
  });

  test('14. didClose clears diagnostics and shutdown/exit terminates server with code 0', async () => {
    // Close bad.uts -> server pushes empty diagnostics for it.
    client.diagnosticsByUri.delete(uriOf(badUtsPath));
    client.notify('textDocument/didClose', { textDocument: { uri: uriOf(badUtsPath) } });
    await new Promise((r) => setTimeout(r, 200));
    const cleared = client.diagnosticsByUri.get(uriOf(badUtsPath));
    assert.ok(cleared && cleared.diagnostics.length === 0, 'didClose must clear published diagnostics');

    const exitPromise = new Promise((resolve) => { client.onExit = (code) => resolve(code); });
    const shutdownRes = await client.request('shutdown', null);
    assert.equal(shutdownRes, null);
    client.notify('exit', {});
    const code = await Promise.race([exitPromise, new Promise((r) => setTimeout(() => r('timeout'), 5000))]);
    assert.equal(code, 0, `server must exit cleanly with code 0, got ${code} (stderr: ${client.stderrText})`);
  });
});
