#!/usr/bin/env node
'use strict';

// Configures Huncrow's user settings.json + snippets to activate the
// UTS / UVue language server plugin. Idempotent and backup-safe.

const fs = require('fs');
const path = require('path');

const PLUGIN_ROOT = path.resolve(__dirname, '..');
const SERVER_JS = path.join(PLUGIN_ROOT, 'src', 'server.js');
const SERVER_ENTRIES = {
  'huncrow-uts': { lang: 'uts', ext: '.uts' },
  'huncrow-uvue': { lang: 'uvue', ext: '.uvue' },
};
const SNIPPET_FILES = ['uts.code-snippets', 'uvue.code-snippets'];

function parseArgs(argv) {
  const args = { action: 'install', userData: '', dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--install' || a === 'install') args.action = 'install';
    else if (a === '--uninstall' || a === 'uninstall') args.action = 'uninstall';
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--user-data' || a === '--settings') args.userData = argv[++i] || '';
    else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

function defaultUserDataDir() {
  if (process.env.HUNCROW_USER_DATA) return path.resolve(process.env.HUNCROW_USER_DATA);
  const home = process.env.HOME || process.env.USERPROFILE;
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Huncrow');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Huncrow');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Huncrow');
}

/** Strip JSONC comments and trailing commas while preserving string literals. */
function stripJsonc(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (inString) {
      out += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') { inString = true; out += c; continue; }
    if (c === '/' && n === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (c === '/' && n === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += c;
  }
  // Remove trailing commas before } or ], outside strings.
  return out.replace(/,(\s*[}\]])/g, '$1');
}

function readSettings(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, 'utf8');
  const stripped = stripJsonc(raw);
  const parsed = JSON.parse(stripped);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`settings file must contain a JSON object: ${filePath}`);
  }
  return parsed;
}

function resolveNodeCommand() {
  // Prefer a stable system Node over process.execPath, which may be a
  // versioned, short-lived runtime path invisible to a GUI-launched Huncrow.
  const candidates = [
    process.env.HUNCROW_UTS_NODE,
    '/usr/local/bin/node',
    '/opt/homebrew/bin/node',
    '/usr/bin/node',
    process.execPath,
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (!path.isAbsolute(p)) continue;
      fs.accessSync(p, fs.constants.X_OK);
      const ver = require('child_process').execFileSync(p, ['-p', 'process.versions.node.split(".")[0]'], { encoding: 'utf8' }).trim();
      if (Number(ver) >= 18) return p;
    } catch { /* try next */ }
  }
  return 'node';
}

const NODE_BIN = resolveNodeCommand();

function serverEntry(lang, ext) {
  return {
    command: [NODE_BIN, SERVER_JS, '--stdio'],
    languages: [lang],
    fileTypes: [ext],
    rootMarkers: ['tsconfig.json', 'package.json', 'pages.json', 'manifest.json', '.git'],
    initializationOptions: { useHBuilderXTypes: true },
  };
}

function isOurServer(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const cmd = Array.isArray(entry.command) ? entry.command.join(' ') : '';
  return cmd.includes('huncrow-uvue-uts') || cmd.includes('src/server.js') && cmd.includes('huncrow');
}

function configureSettings(settings, action) {
  const changed = { lsp: false, format: false };
  if (!settings['lsp.servers'] || typeof settings['lsp.servers'] !== 'object' || Array.isArray(settings['lsp.servers'])) {
    settings['lsp.servers'] = {};
  }
  if (!settings['format.default'] || typeof settings['format.default'] !== 'object' || Array.isArray(settings['format.default'])) {
    settings['format.default'] = {};
  }

  for (const [name, { lang, ext }] of Object.entries(SERVER_ENTRIES)) {
    const cur = settings['lsp.servers'][name];
    if (action === 'install') {
      const want = serverEntry(lang, ext);
      if (!cur || !isOurServer(cur) || JSON.stringify(cur) !== JSON.stringify(want)) {
        settings['lsp.servers'][name] = want;
        changed.lsp = true;
      }
    } else if (action === 'uninstall' && cur && isOurServer(cur)) {
      delete settings['lsp.servers'][name];
      changed.lsp = true;
    }
    if (action === 'install') {
      if (settings['format.default'][ext] !== 'lsp') {
        settings['format.default'][ext] = 'lsp';
        changed.format = true;
      }
    } else if (action === 'uninstall' && settings['format.default'][ext] === 'lsp') {
      delete settings['format.default'][ext];
      changed.format = true;
    }
  }
  return changed;
}

function backup(filePath) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const bak = `${filePath}.bak.${stamp}`;
  fs.copyFileSync(filePath, bak);
  return bak;
}

function syncSnippets(userData, action, dryRun) {
  const targetDir = path.join(userData, 'snippets');
  const results = [];
  for (const name of SNIPPET_FILES) {
    const src = path.join(PLUGIN_ROOT, 'snippets', name);
    const dst = path.join(targetDir, name);
    if (action === 'install') {
      if (fs.existsSync(dst) && fs.readFileSync(dst, 'utf8') === fs.readFileSync(src, 'utf8')) {
        results.push(`${name}: already up to date`);
        continue;
      }
      if (!dryRun) {
        fs.mkdirSync(targetDir, { recursive: true });
        fs.copyFileSync(src, dst);
      }
      results.push(`${name}: installed -> ${dst}`);
    } else {
      if (!fs.existsSync(dst)) {
        results.push(`${name}: not present`);
        continue;
      }
      const same = fs.readFileSync(dst, 'utf8') === fs.readFileSync(src, 'utf8');
      if (same && !dryRun) fs.unlinkSync(dst);
      results.push(`${name}: ${same ? 'removed' : 'kept (locally modified)'}`);
    }
  }
  return results;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Usage: node scripts/configure.js [--install|--uninstall] [--dry-run] [--user-data <dir>]');
    process.exit(0);
  }
  const userData = args.userData ? path.resolve(args.userData) : defaultUserDataDir();
  const settingsPath = path.join(userData, 'settings.json');
  const settings = readSettings(settingsPath);
  const changed = configureSettings(settings, args.action);

  console.log(`Huncrow user data: ${userData}`);
  console.log(`Settings file:     ${settingsPath}`);
  console.log(`Action:            ${args.action}${args.dryRun ? ' (dry-run)' : ''}`);

  if (!args.dryRun) {
    if (fs.existsSync(settingsPath) && (changed.lsp || changed.format)) {
      const bak = backup(settingsPath);
      console.log(`Backup:            ${bak}`);
    }
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf8');
  }
  for (const line of syncSnippets(userData, args.action, args.dryRun)) console.log(`Snippet:           ${line}`);
  console.log('\nResulting lsp.servers + format.default:');
  console.log(JSON.stringify({ 'lsp.servers': settings['lsp.servers'], 'format.default': settings['format.default'] }, null, 2));
}

try {
  main();
} catch (err) {
  console.error(`configure.js failed: ${err.message}`);
  process.exit(1);
}
