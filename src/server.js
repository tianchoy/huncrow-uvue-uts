#!/usr/bin/env node
'use strict';

/**
 * huncrow-uvue-uts language server.
 *
 * Speaks LSP over stdio using UTF-16 positions (LSP default, which equals JS
 * string code-unit offsets). Integrates with Huncrow via lsp.servers entries
 * whose `languages` are "uts" and "uvue" and `fileTypes` are [".uts"] / [".uvue"].
 */

const fs = require('fs');
const path = require('path');
const ts = require('typescript');
const prettier = require('prettier');

const { StdioConnection } = require('./jsonrpc');
const {
  uriToPath, pathToUri, canonPath, isFile, lineStarts, positionAt, offsetAt,
  lspRange, spanRange, lspRangeToOffsets, mergeDeep, clampOffset,
} = require('./util');
const { buildVirtual, regionAt } = require('./sfc');
const { ModuleResolver, VIRTUAL_EXT_DIR } = require('./resolver');
const { buildDocumentSymbols } = require('./symbols');
const { TOKEN_TYPES, computeSemanticTokens } = require('./semantic');
const { templateCompletions, cssCompletions, buildTsCompletions, templateHoverDocs } = require('./completions');
const { DEFAULT_PLATFORM_GLOBALS } = require('./keywords');

const VERSION = '1.0.0';
const SKIP_SCAN_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', 'unpackage', 'dist', 'build', '.hbuilderx', '.output', '.cache', '.idea', '.vscode']);

const DEFAULT_SETTINGS = {
  strict: null, // null = use tsconfig or false
  diagnostics: true,
  diagnosticsDelay: 250,
  excludeDiagnosticCodes: [],
  platformGlobals: DEFAULT_PLATFORM_GLOBALS,
  shimUnknownModules: false,
  maxProjectFiles: 2500,
  includeSfcBlocksInOutline: true,
  hbuilderxPath: '',
  useHBuilderXTypes: true,
  suppressUniAppXBridges: true,
  prettierOptions: {},
};

const tsModuleHostCache = new Map();

function readFileUtf8Safe(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return undefined; }
}

function statVersion(p) {
  try {
    const st = fs.statSync(p);
    return String(st.mtimeMs) + ':' + String(st.size);
  } catch {
    return '0';
  }
}

function formatTsDisplay(parts) {
  return parts ? ts.displayPartsToString(parts) : '';
}

class UtsUvueServer {
  constructor() {
    this.rootPath = '';
    this.rootDirs = [];
    this.settings = Object.assign({}, DEFAULT_SETTINGS);
    this.compilerOptions = this.defaultCompilerOptions();
    this.tsconfigPaths = undefined;
    this.tsconfigFileNames = [];
    this.documents = new Map(); // path -> { path, uri, lang, version, text }
    this.virtualCache = new Map(); // path -> { version, virtual }
    this.diagTimers = new Map();
    this.diskMtimeCache = new Map(); // path -> { t, mtime }
    this.scannedFiles = [];
    this.lastScanAt = 0;
    this.scanDirty = true;
    this.shutdownReceived = false;
    this.processId = null;

    this.resolver = new ModuleResolver(
      () => this.settings,
      () => this.rootDirs
    );

    this.conn = new StdioConnection({
      log: (msg) => this.log(msg),
      onRequest: (method, params) => this.handleRequest(method, params),
      onNotification: (method, params) => this.handleNotification(method, params),
      onClose: () => {
        // Client closed stdio -> terminate promptly.
        setTimeout(() => process.exit(0), 50).unref();
      },
    });

    process.on('uncaughtException', (err) => this.log('uncaughtException: ' + (err && err.stack ? err.stack : err)));
    process.on('unhandledRejection', (err) => this.log('unhandledRejection: ' + (err && err.stack ? err.stack : err)));
  }

  log(msg) {
    if (process.env.HUNCROW_UTS_DEBUG === '1') {
      try { process.stderr.write(`[huncrow-uvue-uts] ${msg}\n`); } catch { /* ignore */ }
    }
  }

  defaultCompilerOptions() {
    return {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.Preserve,
      allowJs: true,
      checkJs: false,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true,
      resolveJsonModule: true,
      skipLibCheck: true,
      allowNonTsExtensions: true,
      noEmit: true,
      strict: false,
      noImplicitAny: false,
      types: [],
    };
  }

  loadProjectConfig() {
    const opts = this.defaultCompilerOptions();
    this.tsconfigPaths = undefined;
    this.tsconfigFileNames = [];

    if (this.settings.strict === true) {
      opts.strict = true;
      opts.noImplicitAny = true;
    }

    const root = this.rootPath || process.cwd();
    const tsconfigPath = this.settings.tsconfigPath
      ? path.resolve(root, this.settings.tsconfigPath)
      : ts.findConfigFile(root, ts.sys.fileExists, 'tsconfig.json');

    if (tsconfigPath && isFile(tsconfigPath)) {
      try {
        const read = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
        if (!read.error && read.config) {
          const parsed = ts.parseJsonConfigFileContent(
            read.config,
            ts.sys,
            path.dirname(tsconfigPath),
            {},
            tsconfigPath
          );
          Object.assign(opts, parsed.options || {});
          opts.allowJs = true;
          opts.noEmit = true;
          opts.skipLibCheck = true;
          opts.allowNonTsExtensions = true;
          opts.resolveJsonModule = true;
          if (!opts.types) opts.types = [];
          this.tsconfigPaths = parsed.options && parsed.options.paths ? parsed.options.paths : read.config.compilerOptions && read.config.compilerOptions.paths;
          this.tsconfigFileNames = (parsed.fileNames || []).filter((f) => /\.(uts|uvue|ts|tsx|js|jsx)$/i.test(f));
          this.scanDirty = true;
        }
      } catch (err) {
        this.log('Failed to parse tsconfig: ' + err.message);
      }
    }

    if (Array.isArray(this.settings.types)) opts.types = this.settings.types;
    this.compilerOptions = opts;
  }

  initLanguageService() {
    const self = this;
    this.loadProjectConfig();

    const host = {
      getScriptFileNames() {
        const names = new Set(self.getProjectFiles().map(canonPath));
        for (const f of self.tsconfigFileNames) names.add(canonPath(f));
        for (const p of self.documents.keys()) names.add(canonPath(p));
        for (const f of self.resolver.ambientRootFiles()) names.add(canonPath(f));
        return Array.from(names);
      },
      getScriptVersion(fileName) {
        fileName = canonPath(fileName);
        const doc = self.documents.get(fileName);
        if (doc) return 'doc:' + doc.version + ':' + self.compilerVersionTag();
        if (self.resolver.getVirtualVersion(fileName) !== undefined) return 'virt:' + self.resolver.getVirtualVersion(fileName);
        return statVersion(fileName) + ':' + self.compilerVersionTag();
      },
      getScriptSnapshot(fileName) {
        fileName = canonPath(fileName);
        const doc = self.documents.get(fileName);
        if (doc) return ts.ScriptSnapshot.fromString(self.getVirtual(fileName, doc.text).code);
        const virt = self.resolver.getVirtualContent(fileName);
        if (virt !== undefined) return ts.ScriptSnapshot.fromString(virt);
        const content = readFileUtf8Safe(fileName);
        if (content === undefined) return undefined;
        if (fileName.toLowerCase().endsWith('.uvue')) {
          return ts.ScriptSnapshot.fromString(buildVirtual(fileName, content).code);
        }
        return ts.ScriptSnapshot.fromString(content);
      },
      getCompilationSettings() {
        return self.compilerOptions;
      },
      getDefaultLibFileName(options) {
        return ts.getDefaultLibFilePath(options || self.compilerOptions);
      },
      getCurrentDirectory() {
        return self.rootPath || process.cwd();
      },
      fileExists(fileName) {
        fileName = canonPath(fileName);
        if (self.documents.has(fileName)) return true;
        if (self.resolver.getVirtualContent(fileName) !== undefined) return true;
        return isFile(fileName);
      },
      readFile(fileName) {
        fileName = canonPath(fileName);
        const doc = self.documents.get(fileName);
        if (doc) return doc.text;
        const virt = self.resolver.getVirtualContent(fileName);
        if (virt !== undefined) return virt;
        return readFileUtf8Safe(fileName);
      },
      directoryExists(dirName) {
        if (dirName && dirName.startsWith(VIRTUAL_EXT_DIR)) return true;
        try { return fs.existsSync(dirName) && fs.statSync(dirName).isDirectory(); } catch { return false; }
      },
      getDirectories(dirName) {
        try { return ts.sys.getDirectories(dirName); } catch { return []; }
      },
      readDirectory(rootDir, extensions, excludes, includes, depth) {
        try { return ts.sys.readDirectory(rootDir, extensions, excludes, includes, depth); } catch { return []; }
      },
      realpath(p) {
        return canonPath(p);
      },
      getScriptKind(fileName) {
        const lower = fileName.toLowerCase();
        if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return ts.ScriptKind.JS;
        if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
        // .uts, .uvue, .ts, .tsx, .d.ts all parse as TypeScript.
        return ts.ScriptKind.TS;
      },
      resolveModuleNames(moduleNames, containingFile, reusedNames, redirectedRef, options) {
        const opts = options || self.compilerOptions;
        return self.resolver.resolveModuleNames(moduleNames, containingFile, opts, self.tsconfigPaths);
      },
      resolveTypeReferenceDirectives(typeDirectiveNames, containingFile, reusedNames, redirectedRef, options) {
        const opts = options || self.compilerOptions;
        return typeDirectiveNames.map((name) => {
          const nameText = typeof name === 'string' ? name : name && name.name;
          if (!nameText) return undefined;
          try {
            const res = ts.resolveTypeReferenceDirective(nameText, containingFile, opts, {
              fileExists: (f) => isFile(f),
              readFile: (f) => readFileUtf8Safe(f),
              directoryExists: (d) => fs.existsSync(d),
              getDirectories: (d) => ts.sys.getDirectories(d),
            });
            return res.resolvedTypeReferenceDirective || undefined;
          } catch {
            return undefined;
          }
        });
      },
    };

    this.tsLs = ts.createLanguageService(host);
    this.compilerOptsCacheTag = '0';
    this.compilerOptionsRev = 0;
  }

  compilerVersionTag() {
    return String(this.compilerOptionsRev || 0);
  }

  bumpCompilerOptions() {
    this.compilerOptionsRev = (this.compilerOptionsRev || 0) + 1;
    this.loadProjectConfig();
  }

  getVirtual(filePath, text) {
    filePath = canonPath(filePath);
    const cached = this.virtualCache.get(filePath);
    // If open doc cache matches exact text reference & version, reuse.
    const doc = this.documents.get(filePath);
    if (cached && ((doc && cached.version === doc.version && cached.text === text) || (!doc && cached.text === text))) {
      return cached.virtual;
    }
    const virtual = buildVirtual(filePath, text);
    this.virtualCache.set(filePath, { version: doc ? doc.version : -1, text, virtual });
    return virtual;
  }

  scanWorkspace() {
    const maxFiles = this.settings.maxProjectFiles || 2500;
    const found = [];
    const roots = this.rootDirs.length ? this.rootDirs : (this.rootPath ? [this.rootPath] : []);

    const walk = (dir) => {
      if (found.length >= maxFiles) return;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (found.length >= maxFiles) return;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!SKIP_SCAN_DIRS.has(entry.name) && !entry.name.startsWith('.')) walk(full);
        } else if (entry.isFile()) {
          if (/\.(uts|uvue)$/i.test(entry.name)) found.push(full);
        }
      }
    };
    for (const r of roots) walk(r);
    this.scannedFiles = found;
    this.lastScanAt = Date.now();
    this.scanDirty = false;
  }

  getProjectFiles() {
    if (this.scanDirty || Date.now() - this.lastScanAt > 8000) this.scanWorkspace();
    const out = new Set(this.scannedFiles);
    for (const f of this.tsconfigFileNames) {
      if (/\.(uts|uvue)$/i.test(f)) out.add(f);
    }
    for (const p of this.documents.keys()) out.add(p);
    return Array.from(out);
  }

  getDoc(filePath, uri) {
    let doc = this.documents.get(filePath);
    if (doc) return doc;
    const text = readFileUtf8Safe(filePath);
    if (text === undefined) return null;
    return { path: filePath, uri: uri || pathToUri(filePath), lang: filePath.endsWith('.uvue') ? 'uvue' : 'uts', version: 0, text, readonly: true };
  }

  scriptRanges(virtual) {
    return virtual.scripts.map((s) => ({ start: s.start, end: s.end }));
  }

  isInsideScript(virtual, offset) {
    for (const s of virtual.scripts) {
      if (offset >= s.start && offset < s.end) return true;
    }
    return false;
  }

  // ---------------- LSP lifecycle & routing ----------------

  async handleRequest(method, params) {
    switch (method) {
      case 'initialize': return this.onInitialize(params);
      case 'shutdown':
        this.shutdownReceived = true;
        return null;
      case 'textDocument/completion': return this.onCompletion(params);
      case 'textDocument/hover': return this.onHover(params);
      case 'textDocument/definition': return this.onDefinition(params);
      case 'textDocument/implementation': return this.onImplementation(params);
      case 'textDocument/references': return this.onReferences(params);
      case 'textDocument/prepareRename': return this.onPrepareRename(params);
      case 'textDocument/rename': return this.onRename(params);
      case 'textDocument/documentSymbol': return this.onDocumentSymbol(params);
      case 'textDocument/formatting': return this.onFormatting(params);
      case 'textDocument/codeAction': return this.onCodeAction(params);
      case 'textDocument/semanticTokens/full': return this.onSemanticTokens(params);
      case 'textDocument/semanticTokens/range': return this.onSemanticTokens(params);
      default:
        return null;
    }
  }

  handleNotification(method, params) {
    switch (method) {
      case 'initialized':
        this.scanWorkspace();
        // Tell Huncrow to refresh semantic tokens once server is ready.
        try { this.conn.request('workspace/semanticTokens/refresh', {}); } catch { /* ignore */ }
        for (const doc of this.documents.values()) this.scheduleDiagnostics(doc.path, 50);
        return;
      case 'exit':
        process.exit(this.shutdownReceived ? 0 : 1);
        return;
      case 'textDocument/didOpen': return this.onDidOpen(params);
      case 'textDocument/didChange': return this.onDidChange(params);
      case 'textDocument/didSave': return this.onDidSave(params);
      case 'textDocument/didClose': return this.onDidClose(params);
      case 'workspace/didChangeConfiguration': return this.onDidChangeConfiguration(params);
      case 'workspace/didChangeWatchedFiles':
        this.scanDirty = true;
        for (const d of this.documents.values()) this.scheduleDiagnostics(d.path, 300);
        return;
      case '$/cancelRequest':
      case '$/setTrace':
      default:
        return;
    }
  }

  onInitialize(params) {
    this.processId = params.processId || null;
    const rootUri = params.rootUri;
    const wsFolders = Array.isArray(params.workspaceFolders) ? params.workspaceFolders : [];
    const folders = wsFolders.map((f) => uriToPath(f.uri)).filter(Boolean);
    this.rootPath = canonPath((rootUri && uriToPath(rootUri)) || (params.rootPath ? String(params.rootPath) : '') || folders[0] || process.cwd());
    this.rootDirs = Array.from(new Set((folders.length ? folders : [this.rootPath]).map(canonPath)));

    if (params.initializationOptions && typeof params.initializationOptions === 'object') {
      this.settings = mergeDeep(this.settings, params.initializationOptions);
    }
    this.applyNestedSettings(this.settings);

    this.initLanguageService();

    // Watch parent process so no orphaned LSP servers remain after Huncrow quits.
    if (this.processId) {
      const timer = setInterval(() => {
        try { process.kill(this.processId, 0); } catch { process.exit(0); }
      }, 5000);
      if (timer.unref) timer.unref();
    }

    return {
      serverInfo: { name: 'huncrow-uvue-uts', version: VERSION },
      capabilities: {
        positionEncoding: 'utf-16',
        textDocumentSync: {
          openClose: true,
          change: 1, // Full document sync -> Huncrow sends complete text on every change.
          save: { includeText: true },
        },
        hoverProvider: true,
        completionProvider: {
          triggerCharacters: ['.', '"', "'", '<', ':', '@', '/'],
        },
        definitionProvider: true,
        implementationProvider: true,
        referencesProvider: true,
        renameProvider: { prepareProvider: true },
        documentSymbolProvider: true,
        documentFormattingProvider: true,
        codeActionProvider: {
          codeActionKinds: ['quickfix', 'source.organizeImports', 'source.fixAll'],
          resolveProvider: false,
        },
        semanticTokensProvider: {
          legend: { tokenTypes: TOKEN_TYPES, tokenModifiers: [] },
          full: true,
          range: false,
        },
        // Intentionally NO diagnosticProvider: Huncrow receives push diagnostics
        // via textDocument/publishDiagnostics.
      },
    };
  }

  applyNestedSettings(obj) {
    // Support optional grouping under `uts` or `uvue` keys as well.
    const nested = mergeDeep(obj.uts || {}, obj.uvue || {});
    this.settings = mergeDeep(obj, nested);
    delete this.settings.uts;
    delete this.settings.uvue;
  }

  onDidChangeConfiguration(params) {
    if (params && params.settings && typeof params.settings === 'object') {
      const s = params.settings;
      const picked = {};
      const knownKeys = Object.keys(DEFAULT_SETTINGS).concat(['types', 'tsconfigPath']);
      for (const k of knownKeys) {
        if (k in s) picked[k] = s[k];
      }
      if (s.uts) Object.assign(picked, s.uts);
      if (s.uvue) Object.assign(picked, s.uvue);
      const prevSettings = JSON.stringify(this.settings);
      this.settings = mergeDeep(this.settings, picked);
      this.settings.excludeDiagnosticCodes = Array.isArray(this.settings.excludeDiagnosticCodes)
        ? this.settings.excludeDiagnosticCodes.map(Number).filter((n) => Number.isFinite(n))
        : [];
      this.settings.platformGlobals = Array.isArray(this.settings.platformGlobals)
        ? this.settings.platformGlobals.map(String)
        : DEFAULT_PLATFORM_GLOBALS.slice();
      if (JSON.stringify(this.settings) !== prevSettings) {
        this.resolver.updateLibs();
        this.bumpCompilerOptions();
        for (const d of this.documents.values()) this.scheduleDiagnostics(d.path, 60);
        try { this.conn.request('workspace/semanticTokens/refresh', {}); } catch { /* ignore */ }
      }
    }
  }

  onDidOpen(params) {
    const td = params.textDocument || {};
    const filePath = canonPath(uriToPath(td.uri));
    if (!filePath) return;
    const doc = {
      path: filePath,
      uri: td.uri,
      lang: td.languageId || (filePath.endsWith('.uvue') ? 'uvue' : 'uts'),
      version: typeof td.version === 'number' ? td.version : 1,
      text: typeof td.text === 'string' ? td.text : '',
    };
    this.documents.set(filePath, doc);
    this.resolver.recordImportsInSource(filePath, doc.text);
    this.scheduleDiagnostics(filePath, 80);
  }

  onDidChange(params) {
    const td = params.textDocument || {};
    const filePath = canonPath(uriToPath(td.uri));
    const doc = this.documents.get(filePath);
    if (!doc) return;
    let text = doc.text;
    const changes = Array.isArray(params.contentChanges) ? params.contentChanges : [];
    for (const c of changes) {
      if (!c.range) {
        text = c.text || '';
      } else {
        const s = offsetAt(text, c.range.start);
        const e = offsetAt(text, c.range.end);
        text = text.slice(0, s) + (c.text || '') + text.slice(e);
      }
    }
    doc.text = text;
    doc.version = typeof td.version === 'number' ? td.version : doc.version + 1;
    this.resolver.recordImportsInSource(filePath, doc.text);
    this.scheduleDiagnostics(filePath, this.settings.diagnosticsDelay || 250);
  }

  onDidSave(params) {
    const td = params.textDocument || {};
    const filePath = canonPath(uriToPath(td.uri));
    const doc = this.documents.get(filePath);
    if (!doc) return;
    if (typeof params.text === 'string') doc.text = params.text;
    this.resolver.recordImportsInSource(filePath, doc.text);
    this.scheduleDiagnostics(filePath, 30);
  }

  onDidClose(params) {
    const td = params.textDocument || {};
    const filePath = canonPath(uriToPath(td.uri));
    this.documents.delete(filePath);
    this.virtualCache.delete(filePath);
    const timer = this.diagTimers.get(filePath);
    if (timer) clearTimeout(timer);
    this.diagTimers.delete(filePath);
    this.conn.notify('textDocument/publishDiagnostics', { uri: td.uri || pathToUri(filePath), diagnostics: [] });
  }

  // ---------------- Diagnostics (push) ----------------

  scheduleDiagnostics(filePath, delay) {
    if (!this.settings.diagnostics) return;
    const prev = this.diagTimers.get(filePath);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.diagTimers.delete(filePath);
      try { this.publishDiagnosticsFor(filePath); } catch (err) { this.log('diagnostics error: ' + err.message); }
    }, Math.max(0, delay));
    if (timer.unref) timer.unref();
    this.diagTimers.set(filePath, timer);
  }

  publishDiagnosticsFor(filePath) {
    const doc = this.documents.get(filePath);
    if (!doc) return;
    const diagnostics = this.computeDiagnostics(filePath, doc.text, true);
    this.conn.notify('textDocument/publishDiagnostics', {
      uri: doc.uri || pathToUri(filePath),
      version: doc.version,
      diagnostics,
    });
  }

  computeDiagnostics(filePath, text, isOpenDoc) {
    const exclude = new Set((this.settings.excludeDiagnosticCodes || []).map(Number));
    const platformGlobals = new Set(this.settings.platformGlobals || DEFAULT_PLATFORM_GLOBALS);
    const virtual = this.getVirtual(filePath, text);
    const starts = lineStarts(text);
    const out = [];
    const maxDiags = this.settings.maxDiagnostics || 200;

    let syn = [];
    let sem = [];
    try { syn = this.tsLs.getSyntacticDiagnostics(filePath) || []; } catch (err) { this.log('syn diag: ' + err.message); }
    try { sem = this.tsLs.getSemanticDiagnostics(filePath) || []; } catch (err) { this.log('sem diag: ' + err.message); }

    const all = syn.concat(sem);
    for (const d of all) {
      if (out.length >= maxDiags) break;
      if (typeof d.start !== 'number') continue;
      const len = Math.max(0, d.length || 0);
      const end = Math.min(text.length, d.start + len);
      if (d.start >= text.length) continue;

      // For .uvue only publish diagnostics originating inside <script> blocks.
      if (virtual.isUvue && !this.isInsideScript(virtual, d.start)) continue;
      if (exclude.has(Number(d.code))) continue;

      // Filter known platform / conditional-compilation globals from TS2304.
      if (d.code === 2304) {
        const msg = ts.flattenDiagnosticMessageText(d.messageText, '\n');
        const m = /Cannot find name '([^']+)'/.exec(msg);
        if (m && platformGlobals.has(m[1])) continue;
      }

      // uni-app x compiler bridges: plain object literals are accepted as
      // UTSJSONObject at compile time, and .uvue SFC default exports are
      // transformed into CreateVueAppComponent by the uni-app x compiler.
      // TypeScript's static types cannot model either, so suppress these
      // specific false-positive TS2345/TS2322 diagnostics by default.
      if (this.settings.suppressUniAppXBridges !== false &&
          (d.code === 2345 || d.code === 2322 || d.code === 2352 || d.code === 2740)) {
        const msg = ts.flattenDiagnosticMessageText(d.messageText, '\n');
        if (/(?:parameter of type|to type|from type) '(?:UTSJSONObject|CreateVueAppComponent|CreateVueComponent)'/.test(msg)) {
          continue;
        }
      }

      const severity =
        d.category === ts.DiagnosticCategory.Error ? 1 :
        d.category === ts.DiagnosticCategory.Warning ? 2 :
        d.category === ts.DiagnosticCategory.Suggestion ? 4 : 3;

      out.push({
        range: lspRange(starts, d.start, end),
        severity,
        code: d.code,
        source: virtual.isUvue ? 'uvue' : 'uts',
        message: ts.flattenDiagnosticMessageText(d.messageText, '\n'),
      });
    }
    return out;
  }

  // ---------------- Completion / Hover ----------------

  onCompletion(params) {
    const filePath = canonPath(uriToPath(params.textDocument && params.textDocument.uri));
    if (!filePath) return [];
    const doc = this.getDoc(filePath);
    if (!doc) return [];
    const text = doc.text;
    const offset = clampOffset(text, offsetAt(text, params.position));
    const virtual = this.getVirtual(filePath, text);
    const region = regionAt(virtual, offset);

    const commonOpts = {
      filePath,
      spanRange: (span) => lspRange(text, Math.max(0, span.start), Math.min(text.length, span.start + span.length)),
      lineStarts: lineStarts(text),
      getAutoImportEdits: (actions, compRange) => this.buildAdditionalEdits(filePath, text, virtual, actions, compRange),
    };

    let items = [];
    if (region === 'style') {
      items = cssCompletions(text, offset);
    } else if (region === 'template') {
      items = templateCompletions(text, offset, virtual, this.tsLs, commonOpts);
    } else {
      const trigKind = params.context && params.context.triggerKind === 2 ? 2 : 1;
      const trigChar = params.context && params.context.triggerKind === 2 ? params.context.triggerCharacter : undefined;
      items = buildTsCompletions(filePath, text, offset, this.tsLs, Object.assign({ triggerKind: trigKind, triggerCharacter: trigChar }, commonOpts));
    }
    return Array.isArray(items) ? items : [];
  }

  /** Convert TS codeAction text changes into safe, non-overlapping LSP TextEdit[] for additionalTextEdits. */
  buildAdditionalEdits(filePath, text, virtual, codeActions, compRange) {
    const result = [];
    const starts = lineStarts(text);
    const scriptStarts = virtual.scripts.map((s) => s.start);
    const firstScriptStart = scriptStarts.length ? scriptStarts[0] : -1;
    const compOffsets = compRange ? lspRangeToOffsets(text, compRange) : null;
    const usedStarts = new Set();

    for (const action of codeActions || []) {
      if (action.commands && action.commands.length && (!action.changes || !action.changes.length)) continue;
      for (const fileChange of action.changes || []) {
        const targetFile = canonPath(fileChange.fileName || filePath);
        // Never edit other files via completion additionalTextEdits.
        if (targetFile !== canonPath(filePath)) continue;
        for (const tc of fileChange.textChanges || []) {
          let s = tc.span.start;
          let e = tc.span.start + tc.span.length;
          // Keep auto-import insertions inside <script> (TS virtual insert at 0 maps to <template> otherwise).
          if (virtual.isUvue && !(s >= 0 && scriptRangesContain(virtual, s, e))) {
            if (firstScriptStart === -1) continue;
            s = firstScriptStart;
            e = firstScriptStart;
          }
          if (s < 0 || e > text.length) continue;

          // Check overlap with completion replace range using Huncrow's OverlapsEdit rule:
          // conflict iff compStart == editStart || (compStart < editEnd && editStart < compEnd)
          if (compOffsets) {
            const overlaps =
              compOffsets.start === s ||
              (compOffsets.start < e && s < compOffsets.end);
            if (overlaps) continue;
          }
          // Huncrow forbids two additional edits with identical start offsets.
          const key = s;
          if (usedStarts.has(key)) continue;
          usedStarts.add(key);

          result.push({ range: lspRange(starts, s, e), newText: tc.newText || '' });
        }
      }
    }
    result.sort((a, b) => {
      if (a.range.start.line !== b.range.start.line) return a.range.start.line - b.range.start.line;
      return a.range.start.character - b.range.start.character;
    });
    // Deduplicate identical start positions after sorting (Huncrow strict check).
    const deduped = [];
    for (const r of result) {
      if (deduped.length && offsetAt(text, deduped[deduped.length - 1].range.start) === offsetAt(text, r.range.start)) continue;
      deduped.push(r);
    }
    return deduped;
  }

  onHover(params) {
    const filePath = canonPath(uriToPath(params.textDocument && params.textDocument.uri));
    if (!filePath) return null;
    const doc = this.getDoc(filePath);
    if (!doc) return null;
    const text = doc.text;
    const offset = clampOffset(text, offsetAt(text, params.position));
    const virtual = this.getVirtual(filePath, text);
    const region = regionAt(virtual, offset);

    if (region === 'template') {
      // If cursor is on a template expression identifier, let TS provide hover.
      let inExpr = false;
      for (const r of virtual.templateExprRanges || []) {
        if (offset >= r.start && offset <= r.end) { inExpr = true; break; }
      }
      if (!inExpr) {
        const docHover = templateHoverDocs(text, offset, virtual);
        return docHover || null;
      }
    }

    try {
      const qi = this.tsLs.getQuickInfoAtPosition(filePath, offset);
      if (!qi) return null;
      const display = formatTsDisplay(qi.displayParts);
      const docText = formatTsDisplay(qi.documentation);
      let value = display ? '```typescript\n' + display + '\n```' : '';
      if (docText) value += (value ? '\n\n' : '') + docText;
      if (!value) return null;
      const hover = { contents: { kind: 'markdown', value } };
      if (qi.textSpan && qi.textSpan.length > 0) {
        hover.range = lspRange(text, Math.min(text.length, qi.textSpan.start), Math.min(text.length, qi.textSpan.start + qi.textSpan.length));
      }
      return hover;
    } catch {
      return null;
    }
  }

  // ---------------- Navigation (definition / references / implementation) ----------------

  uriForPath(fileName) {
    const c = canonPath(fileName);
    const doc = this.documents.get(c);
    if (doc) return doc.uri;
    return pathToUri(fileName);
  }

  spanToLocation(fileName, span) {
    const canonFile = canonPath(fileName);
    const targetDoc = this.documents.get(canonFile);
    const targetText = targetDoc ? targetDoc.text : readFileUtf8Safe(canonFile);
    if (targetText === undefined) return null;
    const s = clampOffset(targetText, span.start);
    const e = clampOffset(targetText, Math.max(s, span.start + span.length));
    if (s >= targetText.length && targetText.length > 0) return null;
    return {
      uri: targetDoc ? targetDoc.uri : pathToUri(canonFile),
      range: lspRange(targetText, s, e),
    };
  }

  validDefinitionFile(fileName) {
    if (!fileName) return false;
    if (fileName.startsWith(VIRTUAL_EXT_DIR)) return false;
    if (this.documents.has(canonPath(fileName))) return true;
    return isFile(fileName);
  }

  onDefinition(params) {
    const filePath = canonPath(uriToPath(params.textDocument && params.textDocument.uri));
    const doc = filePath && this.getDoc(filePath);
    if (!doc) return [];
    const offset = clampOffset(doc.text, offsetAt(doc.text, params.position));
    let defs;
    try { defs = this.tsLs.getDefinitionAtPosition(filePath, offset) || []; } catch { defs = []; }
    const out = [];
    const seen = new Set();
    for (const d of defs) {
      if (!d || !this.validDefinitionFile(d.fileName)) continue;
      const loc = this.spanToLocation(d.fileName, d.textSpan);
      if (!loc) continue;
      const key = loc.uri + ':' + loc.range.start.line + ':' + loc.range.start.character;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(loc);
    }
    return out;
  }

  onImplementation(params) {
    const filePath = canonPath(uriToPath(params.textDocument && params.textDocument.uri));
    const doc = filePath && this.getDoc(filePath);
    if (!doc) return [];
    const offset = clampOffset(doc.text, offsetAt(doc.text, params.position));
    let impls;
    try { impls = this.tsLs.getImplementationAtPosition(filePath, offset) || []; } catch { impls = []; }
    const out = [];
    for (const d of impls || []) {
      if (!d || !this.validDefinitionFile(d.fileName)) continue;
      const loc = this.spanToLocation(d.fileName, d.textSpan);
      if (loc) out.push(loc);
    }
    return out;
  }

  onReferences(params) {
    const filePath = canonPath(uriToPath(params.textDocument && params.textDocument.uri));
    const doc = filePath && this.getDoc(filePath);
    if (!doc) return [];
    const offset = clampOffset(doc.text, offsetAt(doc.text, params.position));
    const includeDecl = !!(params.context && params.context.includeDeclaration);
    let refs;
    try {
      refs = this.tsLs.getReferencesAtPosition(filePath, offset) || [];
    } catch {
      try { refs = (this.tsLs.findReferences(filePath, offset) || []).reduce((acc, group) => acc.concat(group.references || []), []); } catch { refs = []; }
    }
    const out = [];
    const seen = new Set();
    for (const r of refs || []) {
      if (!r || !this.validDefinitionFile(r.fileName)) continue;
      if (!includeDecl && r.isDefinition) continue;
      if (!r.textSpan) continue;
      const loc = this.spanToLocation(r.fileName, r.textSpan);
      if (!loc) continue;
      const key = loc.uri + ':' + loc.range.start.line + ':' + loc.range.start.character;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(loc);
    }
    return out;
  }

  // ---------------- Rename ----------------

  onPrepareRename(params) {
    const filePath = canonPath(uriToPath(params.textDocument && params.textDocument.uri));
    const doc = filePath && this.getDoc(filePath);
    if (!doc) return null;
    const text = doc.text;
    const offset = clampOffset(text, offsetAt(text, params.position));
    try {
      const info = this.tsLs.getRenameInfo(filePath, offset, { allowRenameOfImportPath: false });
      const span = info && (info.textSpan || info.triggerSpan);
      if (!info || !info.canRename || !span) {
        this.log('prepareRename not renameable: ' + JSON.stringify(info));
        return null;
      }
      const s = clampOffset(text, span.start);
      const e = clampOffset(text, s + span.length);
      if (e <= s) return null;
      const placeholder = info.displayName || text.slice(s, e);
      return { range: lspRange(text, s, e), placeholder };
    } catch (err) {
      this.log('prepareRename error: ' + (err && err.stack ? err.stack : err));
      return null;
    }
  }

  onRename(params) {
    const filePath = canonPath(uriToPath(params.textDocument && params.textDocument.uri));
    const doc = filePath && this.getDoc(filePath);
    if (!doc) return null;
    const offset = clampOffset(doc.text, offsetAt(doc.text, params.position));
    const newName = params.newName || '';
    if (!newName) return null;

    let locs;
    try {
      locs = this.tsLs.findRenameLocations(filePath, offset, false, false, true) || [];
    } catch {
      return null;
    }

    const grouped = new Map(); // uri -> TextEdit[]
    for (const r of locs) {
      if (!r || !r.textSpan || !this.validDefinitionFile(r.fileName)) continue;
      const canonTarget = canonPath(r.fileName);
      const openDoc = this.documents.get(canonTarget);
      const targetText = openDoc ? openDoc.text : readFileUtf8Safe(canonTarget);
      if (targetText === undefined) continue;
      const s = clampOffset(targetText, r.textSpan.start);
      const e = clampOffset(targetText, s + r.textSpan.length);
      const prefix = r.prefixText || '';
      const suffix = r.suffixText || '';
      const editText = prefix + newName + suffix;
      const uri = openDoc ? openDoc.uri : pathToUri(canonTarget);
      if (!grouped.has(uri)) grouped.set(uri, []);
      grouped.get(uri).push({ range: lspRange(targetText, s, e), newText: editText });
    }

    if (grouped.size === 0) return null;
    const changes = {};
    for (const [uri, edits] of grouped) {
      changes[uri] = edits; // Huncrow sorts edits by byte start before applying.
    }
    return { changes };
  }

  // ---------------- Symbols / Formatting / CodeAction / Semantic ----------------

  onDocumentSymbol(params) {
    const filePath = canonPath(uriToPath(params.textDocument && params.textDocument.uri));
    if (!filePath) return [];
    const doc = this.getDoc(filePath);
    if (!doc) return [];
    const virtual = this.getVirtual(filePath, doc.text);
    try {
      return buildDocumentSymbols(doc.text, virtual, this.settings.includeSfcBlocksInOutline !== false, filePath);
    } catch (err) {
      this.log('documentSymbol error: ' + err.message);
      return [];
    }
  }

  async onFormatting(params) {
    const filePath = canonPath(uriToPath(params.textDocument && params.textDocument.uri));
    if (!filePath) return [];
    const doc = this.documents.get(filePath) || this.getDoc(filePath);
    if (!doc) return [];
    const text = doc.text;
    const options = params.options || {};
    const tabSize = options.tabSize || 2;
    const insertSpaces = options.insertSpaces !== undefined ? options.insertSpaces : true;
    const starts = lineStarts(text);

    const virtual = this.getVirtual(filePath, text);

    if (virtual.isUvue) {
      // Format the entire SFC via Prettier, temporarily presenting lang="uts" as lang="ts"
      // (identical character count -> no offset surprises inside Prettier), then restore.
      const prepared = text.replace(/\blang="uts"/g, 'lang="ts"').replace(/\blang='uts'/g, "lang='ts'");
      const prettierOpts = Object.assign(
        {
          parser: 'vue',
          tabWidth: tabSize,
          useTabs: !insertSpaces,
          htmlWhitespaceSensitivity: 'ignore',
          singleQuote: true,
          semi: false,
          printWidth: 100,
        },
        this.settings.prettierOptions || {}
      );
      try {
        let formatted = await prettier.format(prepared, prettierOpts);
        // Restore UTS lang on <script> blocks (both single and double quoted forms).
        formatted = formatted.replace(/(<script\b[^>]*?\blang=")ts(")/g, '$1uts$2').replace(/(<script\b[^>]*?\blang=')ts(')/g, '$1uts$2');
        // Restore unquoted default script tags where original had no lang or lang="uts".
        // Ensure LF endings to match Huncrow buffers.
        formatted = formatted.replace(/\r\n/g, '\n');
        if (formatted === text || formatted === text + '\n') return formatted === text ? [] : [{ range: lspRange(starts, 0, text.length), newText: formatted }];
        return [{ range: lspRange(starts, 0, text.length), newText: formatted }];
      } catch (err) {
        this.log('prettier uvue format failed: ' + err.message);
        return [];
      }
    }

    // .uts: use TypeScript formatting engine on the exact text (virtual === original).
    const formatSettings = Object.assign({}, ts.getDefaultFormatCodeSettings('\n'), {
      tabSize: tabSize,
      indentSize: tabSize,
      convertTabsToSpaces: insertSpaces,
      semicolonPreference: 'ignore',
      quotePreference: 'double',
      insertSpaceAfterCommaDelimiter: true,
      insertSpaceAfterSemicolonInForStatements: true,
      insertSpaceBeforeAndAfterBinaryOperators: true,
      insertSpaceAfterKeywordsInControlFlowStatements: true,
      insertSpaceAfterFunctionKeywordForAnonymousFunctions: false,
      insertSpaceBeforeFunctionParenthesis: false,
      placeOpenBraceOnNewLineForFunctions: false,
      placeOpenBraceOnNewLineForControlBlocks: false,
    }, this.settings.utsFormatOptions || {});

    try {
      const changes = this.tsLs.getFormattingEditsForDocument(filePath, formatSettings) || [];
      const edits = [];
      for (const c of changes) {
        if (!c.span) continue;
        const s = clampOffset(text, c.span.start);
        const e = clampOffset(text, c.span.start + c.span.length);
        edits.push({ range: lspRange(starts, s, e), newText: c.newText || '' });
      }
      return edits;
    } catch (err) {
      this.log('uts format failed: ' + err.message);
      return [];
    }
  }

  onCodeAction(params) {
    const filePath = canonPath(uriToPath(params.textDocument && params.textDocument.uri));
    if (!filePath) return [];
    const doc = this.documents.get(filePath) || this.getDoc(filePath);
    if (!doc) return [];
    const text = doc.text;
    const virtual = this.getVirtual(filePath, text);
    const ctx = params.context || {};
    const only = Array.isArray(ctx.only) ? ctx.only : null;
    const wantsKind = (kind) => !only || only.some((o) => o === '' || kind === o || kind.startsWith(o + '.'));
    const starts = lineStarts(text);

    const formatSettings = ts.getDefaultFormatCodeSettings('\n');
    formatSettings.tabSize = 2;
    formatSettings.indentSize = 2;
    formatSettings.convertTabsToSpaces = true;

    const actions = [];
    const pushWorkspaceEditAction = (title, kind, fileChanges, isPreferred) => {
      const changes = {};
      for (const fc of fileChanges || []) {
        const target = path.resolve(fc.fileName || filePath);
        if (target !== path.resolve(filePath)) continue;
        const tText = target === filePath ? text : (readFileUtf8Safe(target) || '');
        const tStarts = lineStarts(tText);
        const edits = [];
        for (const tc of fc.textChanges || []) {
          const s = tc.span.start;
          const e = tc.span.start + tc.span.length;
          // For .uvue ensure edits stay inside <script> blocks (or relocate pure import inserts at pos 0).
          if (virtual.isUvue && !scriptRangesContain(virtual, s, e)) {
            const firstScript = virtual.scripts[0];
            if (!firstScript || tc.span.length !== 0) continue;
            const ls = lspRange(tText, firstScript.start, firstScript.start);
            edits.push({ range: ls, newText: tc.newText || '' });
            continue;
          }
          edits.push({ range: lspRange(tStarts, s, e), newText: tc.newText || '' });
        }
        if (edits.length) changes[pathToUri(target)] = edits;
      }
      if (Object.keys(changes).length) {
        const act = { title, kind, edit: { changes } };
        if (isPreferred) act.isPreferred = true;
        actions.push(act);
      }
    };

    if (wantsKind('quickfix')) {
      const startOffset = offsetAt(text, params.range && params.range.start || { line: 0, character: 0 });
      const endOffset = offsetAt(text, params.range && params.range.end || { line: text.length, character: 0 });
      const diags = ctx.diagnostics || [];
      const codes = [];
      for (const d of diags) {
        const n = Number(d.code);
        if (Number.isFinite(n) && !codes.includes(n)) codes.push(n);
      }
      // If diagnostics have no code, try all codes intersecting range.
      const errorCodes = codes.length ? codes : (this.tsLs.getSemanticDiagnostics(filePath) || [])
        .filter((d) => typeof d.start === 'number' && d.start <= endOffset && d.start + (d.length || 0) >= startOffset)
        .map((d) => d.code);
      if (errorCodes.length) {
        try {
          const fixes = this.tsLs.getCodeFixesAtPosition(filePath, startOffset, endOffset, errorCodes, formatSettings, {}) || [];
          for (const fix of fixes) {
            pushWorkspaceEditAction(fix.description, 'quickfix', fix.changes, false);
          }
        } catch { /* ignore */ }
      }
    }

    if (wantsKind('source.organizeImports')) {
      try {
        const changes = this.tsLs.organizeImports({ type: 'file', fileName: filePath }, formatSettings, {}) || [];
        pushWorkspaceEditAction('整理导入 (Organize Imports)', 'source.organizeImports', changes, false);
      } catch { /* ignore */ }
    }

    return actions;
  }

  onSemanticTokens(params) {
    const filePath = canonPath(uriToPath(params.textDocument && params.textDocument.uri));
    if (!filePath) return { data: [] };
    const doc = this.getDoc(filePath);
    if (!doc) return { data: [] };
    const text = doc.text;
    const virtual = this.getVirtual(filePath, text);
    try {
      return computeSemanticTokens(filePath, text, virtual, this.tsLs);
    } catch (err) {
      this.log('semanticTokens error: ' + err.message);
      return { data: [] };
    }
  }
}

function scriptRangesContain(virtual, s, e) {
  for (const r of virtual.scripts) {
    if (s >= r.start && e <= r.end) return true;
  }
  return false;
}

function main() {
  return new UtsUvueServer();
}

if (require.main === module) {
  main();
}

module.exports = { UtsUvueServer };
