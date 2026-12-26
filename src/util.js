'use strict';

const path = require('path');
const fs = require('fs');
const { pathToFileURL, fileURLToPath } = require('url');

function uriToPath(uri) {
  if (!uri) return '';
  if (uri.startsWith('file:')) {
    try {
      return fileURLToPath(uri);
    } catch {
      return decodeURIComponent(uri.replace(/^file:\/\//, ''));
    }
  }
  return uri;
}

function pathToUri(p) {
  return pathToFileURL(path.resolve(p)).href;
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Precompute line-start UTF-16 code-unit offsets for fast position conversion. */
function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 10) {
      starts.push(i + 1);
    } else if (ch === 13) {
      if (text.charCodeAt(i + 1) === 10) i++;
      starts.push(i + 1);
    }
  }
  return starts;
}

function positionAt(textOrStarts, offset) {
  const starts = Array.isArray(textOrStarts) ? textOrStarts : lineStarts(textOrStarts);
  const len = starts.length;
  let lo = 0;
  let hi = len - 1;
  if (offset <= 0) return { line: 0, character: 0 };
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid] <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  const line = Math.max(0, lo - 1);
  return { line, character: Math.max(0, offset - starts[line]) };
}

function offsetAt(text, pos) {
  const line = Math.max(0, (pos && pos.line) || 0);
  const character = Math.max(0, (pos && pos.character) || 0);
  let cur = 0;
  let curLine = 0;
  while (curLine < line) {
    const nl = text.indexOf('\n', cur);
    if (nl === -1) return text.length;
    cur = nl + 1;
    curLine++;
  }
  let end = text.indexOf('\n', cur);
  if (end === -1) end = text.length;
  return Math.min(end, cur + character);
}

function lspRange(textOrStarts, start, end) {
  return { start: positionAt(textOrStarts, start), end: positionAt(textOrStarts, end) };
}

function spanRange(textOrStarts, span) {
  return lspRange(textOrStarts, span.start, span.start + span.length);
}

function lspRangeToOffsets(text, range) {
  const start = offsetAt(text, range.start);
  const end = offsetAt(text, range.end);
  return { start, end: Math.max(start, end) };
}

function isInsideRanges(pos, ranges) {
  for (const r of ranges) {
    if (pos >= r.start && pos <= r.end) return true;
  }
  return false;
}

function clampOffset(text, n) {
  return Math.max(0, Math.min(text.length, n));
}

function mergeDeep(base, extra) {
  const out = Object.assign({}, base);
  for (const key of Object.keys(extra || {})) {
    const v = extra[key];
    if (v && typeof v === 'object' && !Array.isArray(v) && out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])) {
      out[key] = mergeDeep(out[key], v);
    } else {
      out[key] = v;
    }
  }
  return out;
}

function canonPath(p) {
  if (!p) return p;
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

module.exports = {
  canonPath,
  uriToPath,
  pathToUri,
  isFile,
  isDir,
  lineStarts,
  positionAt,
  offsetAt,
  lspRange,
  spanRange,
  lspRangeToOffsets,
  isInsideRanges,
  clampOffset,
  mergeDeep,
};
