'use strict';

const fs = require('fs');
const path = require('path');
const ts = require('typescript');
const { isFile, isDir, canonPath } = require('./util');
const { NATIVE_MODULE_RE } = require('./keywords');

const LIB_DIR = path.resolve(__dirname, '..', 'lib');
const VIRTUAL_EXT_DIR = '/__huncrow_uts_virtual__';

const HBUILDERX_CANDIDATES = [
  process.env.HBUILDERX_HOME,
  '/Applications/HBuilderX-Alpha.app/Contents/HBuilderX',
  '/Applications/HBuilderX.app/Contents/HBuilderX',
  '/Applications/HBuilderX-Alpha.app/Contents/MacOS/HBuilderX',
].filter(Boolean);

const FILE_PROBES = [
  '',
  '.uts', '.ts', '.tsx', '.d.ts', '.uvue', '.json',
  '/index.uts', '/index.ts', '/index.tsx', '/index.d.ts', '/index.uvue',
];

function probeFile(basePath) {
  for (const ext of FILE_PROBES) {
    const candidate = basePath + ext;
    if (isFile(candidate)) {
      // Return canonical path so symlinked roots (e.g. /var -> /private/var) stay unique.
      return canonPath(candidate);
    }
  }
  return null;
}

function extensionFor(fileName) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.d.ts')) return ts.Extension.Dts;
  if (lower.endsWith('.json')) return ts.Extension.Json;
  if (lower.endsWith('.tsx')) return ts.Extension.Tsx;
  if (lower.endsWith('.ts')) return ts.Extension.Ts;
  // .uts and .uvue are parsed as TypeScript source files.
  return ts.Extension.Ts;
}

/**
 * Locate HBuilderX's official UTS / uni-app x / Vue type libraries on disk.
 */
function findHBuilderXTypeLibs(hbuilderxPath) {
  const bases = [];
  if (hbuilderxPath) {
    bases.push(path.join(hbuilderxPath, 'plugins', 'hbuilderx-language-services', 'builtin-dts'));
    bases.push(path.join(hbuilderxPath, 'builtin-dts'));
  }
  for (const home of HBUILDERX_CANDIDATES) {
    bases.push(path.join(home, 'plugins', 'hbuilderx-language-services', 'builtin-dts'));
  }

  for (const bd of bases) {
    if (!isDir(bd)) continue;
    const commonDts = path.join(bd, 'uts-types', 'common', 'common.d.ts');
    const stdlibDts = path.join(bd, 'uts-types', 'common', 'stdlib.d.ts');
    const nm = path.join(bd, 'uniappx', 'node_modules');
    const uaxDts = path.join(nm, '@dcloudio', 'uni-app-x', 'index.d.ts');
    const uaxVueIndex = path.join(nm, '@dcloudio', 'uni-app-x', 'types', 'vue', 'index.d.ts');
    const vueDts = path.join(nm, '@vue', 'index.d.ts');
    const vueGlobalDts = path.join(nm, '@vue', 'global.d.ts');
    const vueCoreDts = path.join(nm, '@vue', 'runtime-core', 'index.d.ts');
    const vueVaporDts = path.join(nm, '@vue', 'runtime-core-vapor', 'index.d.ts');

    return {
      root: bd,
      foundUts: isFile(commonDts),
      foundUax: isFile(uaxDts),
      foundVue: isFile(vueDts),
      utsCommonDts: isFile(commonDts) ? commonDts : null,
      utsStdlibDts: isFile(stdlibDts) ? stdlibDts : null,
      uaxDts: isFile(uaxDts) ? uaxDts : null,
      uaxVueIndex: isFile(uaxVueIndex) ? uaxVueIndex : null,
      vueDts: isFile(vueDts) ? vueDts : null,
      vueGlobalDts: isFile(vueGlobalDts) ? vueGlobalDts : null,
      vueCoreDts: isFile(vueCoreDts) ? vueCoreDts : null,
      vueVaporDts: isFile(vueVaporDts) ? vueVaporDts : null,
    };
  }
  return {
    root: null,
    foundUts: false,
    foundUax: false,
    foundVue: false,
    utsCommonDts: null,
    utsStdlibDts: null,
    uaxDts: null,
    uaxVueIndex: null,
    vueDts: null,
    vueCoreDts: null,
    vueVaporDts: null,
  };
}

class ModuleResolver {
  constructor(getSettings, getRootDirs) {
    this.getSettings = getSettings;
    this.getRootDirs = getRootDirs;
    this.virtualFiles = new Map(); // path -> { text, version }
    this.nativeImports = new Map(); // moduleSpecifier -> Set<importedName>
    this.libs = findHBuilderXTypeLibs(process.env.HBUILDERX_HOME);
    this.hbuilderxConfigured = undefined;
    this.resolutionCache = ts.createModuleResolutionCache(
      process.cwd(),
      (f) => f,
      { target: ts.ScriptTarget.ES2020, moduleResolution: ts.ModuleResolutionKind.Bundler }
    );
  }

  updateLibs() {
    const settings = this.getSettings() || {};
    const useHx = settings.useHBuilderXTypes !== false;
    const hxPath = useHx ? (settings.hbuilderxPath || process.env.HBUILDERX_HOME || undefined) : '__disabled__';
    if (hxPath !== this.hbuilderxConfigured) {
      this.hbuilderxConfigured = hxPath;
      this.libs = findHBuilderXTypeLibs(useHx ? hxPath : '__nonexistent__');
      // When explicitly disabled, also skip built-in default HBuilderX candidates.
      if (!useHx) {
        this.libs = {
          root: null, foundUts: false, foundUax: false, foundVue: false,
          utsCommonDts: null, utsStdlibDts: null, uaxDts: null, uaxVueIndex: null,
          vueDts: null, vueGlobalDts: null, vueCoreDts: null, vueVaporDts: null,
        };
      }
      this.virtualFiles.clear();
      this.resolutionCache = ts.createModuleResolutionCache(
        process.cwd(),
        (f) => f,
        { target: ts.ScriptTarget.ES2020, moduleResolution: ts.ModuleResolutionKind.Bundler }
      );
    }
  }

  /** Record named imports from open/loaded source so native virtual modules export them. */
  recordImportsInSource(fileName, text) {
    const re = /\bimport\s+(?:type\s+)?([\s\S]{1,300}?)\s+from\s*['"]([^'"]+)['"]/g;
    let m;
    let changed = false;
    while ((m = re.exec(text)) !== null) {
      const clause = m[1];
      const spec = m[2];
      if (!isFile(probeFile(spec) || '')) {
        // Only track named bindings for non-relative native modules.
        if (!spec.startsWith('.') && !spec.startsWith('/') && !spec.startsWith('@/')) {
          const braceMatch = /\{([\s\S]*?)\}/.exec(clause);
          if (braceMatch) {
            let set = this.nativeImports.get(spec);
            if (!set) {
              set = new Set();
              this.nativeImports.set(spec, set);
            }
            const parts = braceMatch[1].split(',');
            for (const part of parts) {
              const name = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim();
              if (name && /^[a-zA-Z_$][\w$]*$/.test(name) && !set.has(name)) {
                set.add(name);
                changed = true;
              }
            }
          }
          // Keep virtual native file fresh if already generated.
          this.ensureNativeShim(spec);
        }
      }
    }
    return changed;
  }

  ensureNativeShim(spec) {
    const fileName = VIRTUAL_EXT_DIR + '/' + spec.replace(/[^a-zA-Z0-9_.-]/g, '_') + '.d.ts';
    const names = Array.from(this.nativeImports.get(spec) || []).filter((n) => n !== 'default');
    const lines = [
      'declare const __uts_native_default__: any;',
      'export default __uts_native_default__;',
    ];
    for (const n of names) lines.push(`export declare const ${n}: any;`);
    lines.push('');
    const text = lines.join('\n');
    const prev = this.virtualFiles.get(fileName);
    if (!prev || prev.text !== text) {
      this.virtualFiles.set(fileName, { text, version: String((prev ? Number(prev.version) : 0) + 1) });
    }
    return fileName;
  }

  getVirtualContent(fileName) {
    const v = this.virtualFiles.get(fileName);
    return v ? v.text : undefined;
  }

  getVirtualVersion(fileName) {
    const v = this.virtualFiles.get(fileName);
    return v ? v.version : undefined;
  }

  ambientRootFiles() {
    this.updateLibs();
    const libs = this.libs;
    const files = [path.join(LIB_DIR, 'uts-numeric-aliases.d.ts'), path.join(LIB_DIR, 'vue-macros.d.ts')];

    if (libs.foundUts) {
      if (libs.utsCommonDts) files.push(libs.utsCommonDts);
      if (libs.utsStdlibDts) files.push(libs.utsStdlibDts);
    } else {
      files.push(path.join(LIB_DIR, 'uts-fallback.d.ts'));
    }

    if (libs.foundUax) {
      files.push(libs.uaxDts);
    } else {
      files.push(path.join(LIB_DIR, 'uni-fallback.d.ts'));
    }

    if (libs.foundVue) {
      files.push(libs.vueDts);
      if (libs.vueGlobalDts) files.push(libs.vueGlobalDts);
    } else {
      files.push(path.join(LIB_DIR, 'vue-fallback.d.ts'));
      files.push(path.join(LIB_DIR, 'vue-globals-fallback.d.ts'));
    }

    return files.filter((f) => isFile(f));
  }

  ambientModuleShimForDCloudUniApp() {
    this.updateLibs();
    const libs = this.libs;
    const fileName = VIRTUAL_EXT_DIR + '/dcloudio_uni_app.d.ts';
    let text;
    if (libs.uaxVueIndex) {
      text = `export * from ${JSON.stringify(libs.uaxVueIndex)};\n`;
    } else {
      // Self-contained module exports for fallback lifecycle hooks.
      const hooks = [
        ['onLoad', 'query?: Record<string, any> | any'],
        ['onShow', ''],
        ['onReady', ''],
        ['onHide', ''],
        ['onUnload', ''],
        ['onBackPress', 'options?: any'],
        ['onReachBottom', ''],
        ['onPullDownRefresh', ''],
        ['onPageScroll', 'options: { scrollTop: number }'],
        ['onTabItemTap', 'options?: any'],
      ];
      text = hooks
        .map(([name, arg]) => {
          const param = arg ? (arg.endsWith('?') || arg.includes(':') ? `${arg.replace(/\?$/, '')}${arg.endsWith('?') ? '?' : ''}` : arg) : '';
          if (name === 'onBackPress') return `export function ${name}(callback: (options?: any) => any): void;\n`;
          if (name === 'onPageScroll') return `export function ${name}(callback: (options: { scrollTop: number }) => void): void;\n`;
          if (name === 'onTabItemTap') return `export function ${name}(callback: (options?: any) => void): void;\n`;
          if (name === 'onLoad') return `export function ${name}(callback: (query?: Record<string, any> | any) => void): void;\n`;
          return `export function ${name}(callback: () => void): void;\n`;
        })
        .join('');
    }
    const prev = this.virtualFiles.get(fileName);
    if (!prev || prev.text !== text) {
      this.virtualFiles.set(fileName, { text, version: String((prev ? Number(prev.version) : 0) + 1) });
    }
    return { resolvedFileName: fileName, extension: ts.Extension.Dts, isExternalLibraryImport: true };
  }

  tsModuleHost() {
    const self = this;
    return {
      fileExists(fileName) {
        if (self.virtualFiles.has(fileName)) return true;
        return isFile(fileName);
      },
      readFile(fileName) {
        const v = self.virtualFiles.get(fileName);
        if (v) return v.text;
        try { return fs.readFileSync(fileName, 'utf8'); } catch { return undefined; }
      },
      directoryExists(dirName) {
        if (dirName.startsWith(VIRTUAL_EXT_DIR)) return true;
        return isDir(dirName);
      },
      getDirectories(dirName) {
        try { return ts.sys.readDirectory ? ts.sys.getDirectories(dirName) : []; } catch { return []; }
      },
      getCurrentDirectory() {
        const dirs = self.getRootDirs();
        return dirs[0] || process.cwd();
      },
      realpath(p) {
        try { return fs.realpathSync(p); } catch { return p; }
      },
    };
  }

  resolveOne(name, containingFile, compilerOptions, tsconfigPaths) {
    this.updateLibs();
    const libs = this.libs;

    // 1. Relative / absolute / @/ alias paths: probe UTS & UVue extensions explicitly.
    if (name.startsWith('./') || name.startsWith('../')) {
      const base = path.resolve(path.dirname(containingFile), name);
      const found = probeFile(base);
      if (found) return { resolvedFileName: found, extension: extensionFor(found) };
      return undefined;
    }

    if (name.startsWith('@/')) {
      const roots = this.getRootDirs();
      const sub = name.slice(2);
      for (const root of roots) {
        for (const base of [root, path.join(root, 'src')]) {
          const found = probeFile(path.join(base, sub));
          if (found) return { resolvedFileName: found, extension: extensionFor(found) };
        }
      }
    }

    // 2. tsconfig compilerOptions.paths mapping.
    if (tsconfigPaths && typeof tsconfigPaths === 'object') {
      const baseUrl = compilerOptions.baseUrl || (this.getRootDirs()[0] || process.cwd());
      for (const key of Object.keys(tsconfigPaths)) {
        let matched = false;
        let star = null;
        if (key.includes('*')) {
          const [pre, post] = key.split('*');
          if (name.startsWith(pre) && name.endsWith(post) && name.length >= pre.length + post.length) {
            matched = true;
            star = name.slice(pre.length, name.length - post.length);
          }
        } else if (name === key) {
          matched = true;
        }
        if (matched) {
          for (const target of tsconfigPaths[key] || []) {
            const replaced = target.replace('*', star || '');
            const found = probeFile(path.resolve(baseUrl, replaced));
            if (found) return { resolvedFileName: found, extension: extensionFor(found) };
          }
        }
      }
    }

    // 3. Vue & uni-app module shims backed by HBuilderX official types when present.
    if (name === 'vue' || name === '@dcloudio/uni-app-vue') {
      if (libs.vueDts) return { resolvedFileName: libs.vueDts, extension: ts.Extension.Dts, isExternalLibraryImport: true };
      // Fallback has declare module 'vue' ambient — resolve via ambient lookup instead.
      return { resolvedFileName: path.join(LIB_DIR, 'vue-fallback.d.ts'), extension: ts.Extension.Dts, isExternalLibraryImport: true };
    }
    if (name === '@vue/runtime-core' && libs.vueCoreDts) {
      return { resolvedFileName: libs.vueCoreDts, extension: ts.Extension.Dts, isExternalLibraryImport: true };
    }
    if (name === '@vue/runtime-core-vapor' && libs.vueVaporDts) {
      return { resolvedFileName: libs.vueVaporDts, extension: ts.Extension.Dts, isExternalLibraryImport: true };
    }
    if (name === '@vue/runtime-core' || name === '@vue/runtime-core-vapor') {
      return { resolvedFileName: path.join(LIB_DIR, 'vue-fallback.d.ts'), extension: ts.Extension.Dts, isExternalLibraryImport: true };
    }
    if (name === '@dcloudio/uni-app') {
      return this.ambientModuleShimForDCloudUniApp();
    }
    if (name === '@dcloudio/uni-app-x' && libs.uaxDts) {
      return { resolvedFileName: libs.uaxDts, extension: ts.Extension.Dts, isExternalLibraryImport: true };
    }

    // 4. Standard TypeScript / Node resolution (node_modules, package.json, baseUrl, paths).
    try {
      const opts = Object.assign({}, compilerOptions, {
        moduleResolution: compilerOptions.moduleResolution || ts.ModuleResolutionKind.Bundler,
        allowNonTsExtensions: true,
        resolveJsonModule: true,
      });
      const host = this.tsModuleHost();
      const cached = ts.resolveModuleName(name, containingFile, opts, host, undefined, this.resolutionCache, true);
      const resolved = cached && cached.resolvedModule;
      if (resolved && resolved.resolvedFileName) {
        const rf = resolved.resolvedFileName;
        if (isFile(rf)) {
          if (/\.(ts|tsx|d\.ts|uts|json)$/i.test(rf)) {
            return Object.assign({}, resolved, { extension: extensionFor(rf) });
          }
          // Resolved to a .js/.cjs file (e.g. allowJs): let TS handle it normally.
          return resolved;
        }
      }
    } catch {
      // Ignore resolver errors and fall through to native handling.
    }

    // 5. UTS native platform modules (android.*, @ohos.*, @kit.*, java.*, etc.) -> any shim.
    if (NATIVE_MODULE_RE.test(name)) {
      const fileName = this.ensureNativeShim(name);
      return { resolvedFileName: fileName, extension: ts.Extension.Dts, isExternalLibraryImport: true };
    }

    const settings = this.getSettings() || {};
    if (settings.shimUnknownModules === true) {
      const fileName = this.ensureNativeShim(name);
      return { resolvedFileName: fileName, extension: ts.Extension.Dts, isExternalLibraryImport: true };
    }

    return undefined;
  }

  resolveModuleNames(names, containingFile, compilerOptions, tsconfigPaths) {
    return names.map((n) => this.resolveOne(n, containingFile, compilerOptions, tsconfigPaths));
  }
}

module.exports = { ModuleResolver, probeFile, VIRTUAL_EXT_DIR };
