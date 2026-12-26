'use strict';

/**
 * Faithful JavaScript port of Huncrow's Go LSP client decoding functions.
 * Source references: github.com/Licoy/huncrow (v0.15.0 / main)
 *   - internal/lsp/position.go        (PositionToOffset / OffsetToPosition)
 *   - internal/lsp/types.go           (Range.OverlapsEdit)
 *   - internal/lsp/features.go        (decodeCompletion)
 *   - internal/lsp/formatting.go      (decodeWireTextEdits)
 *   - internal/lsp/code_actions.go    (decodeWorkspaceEditWithRuntime)
 *   - internal/lsp/semantic_tokens.go (decodeSemanticTokens / semanticTokenKinds)
 *   - internal/app/semantic.go        (applySemanticTokens / semanticTokenKind)
 *
 * Offsets here are JS UTF-16 string indices; since positions use UTF-16 code
 * units, ordering and equality of offsets are isomorphic with Go byte offsets.
 */

const UTF16 = 'utf-16';

function lineBreakEnd(text, start) {
  if (text[start] === '\r' && start + 1 < text.length && text[start + 1] === '\n') return start + 2;
  return start + 1;
}

function positionUnits(r, enc) {
  if (enc === 'utf-8') return Buffer.byteLength(r, 'utf8');
  if (enc === 'utf-32') return 1;
  return r > 0xffff ? 2 : 1;
}

function positionToOffset(text, p, enc = UTF16) {
  const line = p.line || 0;
  const character = p.character || 0;
  const valid = line >= 0 && character >= 0;
  let start = 0;
  for (let l = 0; l < line; l++) {
    const m = /[\r\n]/.exec(text.slice(start));
    if (!m) return { offset: text.length, ok: valid };
    start = lineBreakEnd(text, start + m.index);
  }
  let remaining = character;
  while (start < text.length && remaining > 0 && text[start] !== '\r' && text[start] !== '\n') {
    const cp = text.codePointAt(start);
    const r = String.fromCodePoint(cp);
    remaining -= positionUnits(cp, enc);
    if (remaining < 0) break;
    start += r.length;
  }
  return { offset: start, ok: valid && remaining >= 0 };
}

function protocolRangeOffsets(r, text, enc = UTF16) {
  if (!r || typeof r.start?.line !== 'number' || typeof r.start?.character !== 'number' ||
      typeof r.end?.line !== 'number' || typeof r.end?.character !== 'number') {
    throw new Error('range missing numeric line/character: ' + JSON.stringify(r));
  }
  const start = positionToOffset(text, r.start, enc).offset;
  const end = positionToOffset(text, r.end, enc).offset;
  return { start, end: Math.max(start, end) };
}

function overlapsEdit(r, e) {
  // Range.OverlapsEdit: r.Start == e.Start || (r.Start < e.End && e.Start < r.End)
  return r.start === e.start || (r.start < e.end && e.start < r.end);
}

function decodeWireTextEdits(wireEdits, text, enc = UTF16, kind = 'edits') {
  if (!Array.isArray(wireEdits) || wireEdits.length === 0) return [];
  const edits = wireEdits.map((edit, i) => {
    if (edit.newText === undefined || edit.newText === null) throw new Error(`incomplete ${kind} edit ${i}`);
    const r = protocolRangeOffsets(edit.range, text, enc);
    return { start: r.start, end: r.end, newText: edit.newText };
  });
  edits.sort((a, b) => a.start - b.start);
  let end = 0;
  for (const edit of edits) {
    if (edit.start < end) throw new Error(`overlapping ${kind} edits at ${edit.start}`);
    end = edit.end;
  }
  return edits;
}

function decodeCompletion(raw, text, enc = UTF16) {
  let items;
  if (raw && !Array.isArray(raw) && typeof raw === 'object') {
    if (!Array.isArray(raw.items)) throw new Error('completion list is missing items');
    items = raw.items;
  } else {
    items = raw || [];
  }
  return items.map((item) => {
    if (item.label === undefined || item.label === null) throw new Error('missing label');
    const result = {
      label: item.label,
      insertText: item.label,
      snippet: item.insertTextFormat === 2,
      replace: null,
      additionalTextEdits: [],
    };
    if (item.insertText !== undefined && item.insertText !== null) result.insertText = item.insertText;
    if (item.textEdit) {
      const span = item.textEdit.insert || item.textEdit.range;
      if (!span || item.textEdit.newText === undefined || item.textEdit.newText === null) {
        throw new Error('incomplete text edit');
      }
      result.replace = protocolRangeOffsets(span, text, enc);
      result.insertText = item.textEdit.newText;
    }
    const edits = decodeWireTextEdits(item.additionalTextEdits || [], text, enc, 'additional completion');
    for (let i = 0; i < edits.length; i++) {
      const e = edits[i];
      if ((i > 0 && e.start === edits[i - 1].start) || (result.replace && overlapsEdit(result.replace, e))) {
        throw new Error(`overlapping completion edits at byte ${e.start}`);
      }
    }
    result.additionalTextEdits = edits;
    return result;
  });
}

function applyTextEdits(text, edits) {
  // Edits are sorted ascending non-overlapping; apply right-to-left.
  const sorted = edits.slice().sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  for (const e of sorted) {
    out = out.slice(0, e.start) + e.newText + out.slice(e.end);
  }
  return out;
}

function decodeWorkspaceEdit(raw, textProvider, enc = UTF16) {
  const pending = new Map();
  const findOrAdd = (uri, version) => {
    if (!pending.has(uri)) pending.set(uri, { uri, version: version ?? null, edits: [] });
    return pending.get(uri);
  };
  if (raw && Array.isArray(raw.documentChanges) && raw.documentChanges.length > 0) {
    for (const entry of raw.documentChanges) {
      if (entry.kind) throw new Error('unsupported resource op ' + entry.kind);
      const item = findOrAdd(entry.textDocument.uri, entry.textDocument.version);
      item.edits.push(...(entry.edits || []));
    }
  } else if (raw && raw.changes) {
    for (const uri of Object.keys(raw.changes)) {
      const item = findOrAdd(uri, undefined);
      item.edits.push(...raw.changes[uri]);
    }
  }
  const files = [];
  for (const item of pending.values()) {
    const text = textProvider(item.uri);
    if (text === undefined) continue;
    const edits = decodeWireTextEdits(item.edits, text, enc, 'workspace');
    files.push({ uri: item.uri, text, edits });
  }
  return files;
}

// ---- Semantic tokens mirror ----

const SEMANTIC_NONE = 0;
const SEMANTIC_KINDS_BY_TYPE = {
  type: 1, class: 1, enum: 1, interface: 1, struct: 1, typeParameter: 1, typeAlias: 1, union: 1,
  builtinType: 1, concept: 1, annotation: 1, record: 1,
  function: 2, method: 2, macro: 2,
  namespace: 3, variable: 3, parameter: 3,
  property: 4, event: 4, field: 4,
  enumMember: 5, const: 5, static: 5,
  keyword: 6, modifier: 6,
  comment: 7,
};

const KIND_TO_COLOR = {
  1: 'type',
  2: 'function',
  3: 'variable',
  4: 'property',
  5: 'constant',
  6: 'keyword',
  7: 'comment',
};

function decodeSemanticTokens(raw, legendTypes, text, enc = UTF16) {
  if (!raw || !Array.isArray(raw.data) || raw.data.length === 0) return [];
  if (raw.data.length % 5 !== 0) throw new Error('semantic tokens have %d numbers, not five each');
  const kinds = legendTypes.map((t) => SEMANTIC_KINDS_BY_TYPE[t] || SEMANTIC_NONE);
  const tokens = [];
  let at = 0;

  const advanceUnits = (from, units) => {
    let offset = from;
    while (units > 0 && offset < text.length && text[offset] !== '\r' && text[offset] !== '\n') {
      const cp = text.codePointAt(offset);
      units -= positionUnits(cp, enc);
      if (units < 0) break;
      offset += cp > 0xffff ? 2 : 1;
    }
    return offset;
  };

  for (let i = 0; i < raw.data.length; i += 5) {
    const d0 = raw.data[i], d1 = raw.data[i + 1], d2 = raw.data[i + 2], typeIdx = raw.data[i + 3];
    for (let k = 0; k < d0; k++) {
      const m = /[\r\n]/.exec(text.slice(at));
      if (!m) return tokens; // Huncrow returns tokens collected so far here!
      at = lineBreakEnd(text, at + m.index);
    }
    at = advanceUnits(at, d1);
    const end = advanceUnits(at, d2);
    const kind = typeIdx < kinds.length ? kinds[typeIdx] : SEMANTIC_NONE;
    if (kind === SEMANTIC_NONE || end <= at || (tokens.length > 0 && at < tokens[tokens.length - 1].end)) {
      continue; // Dropped by Huncrow!
    }
    tokens.push({ start: at, end, kind, text: text.slice(at, end) });
  }
  return tokens;
}

/** Simulate Huncrow's applySemanticTokens with base == nil (plain text). */
function semanticHighlightPlainText(text, tokens) {
  const segments = [];
  let pos = 0;
  const sorted = tokens.slice().sort((a, b) => a.start - b.start);
  for (const t of sorted) {
    if (t.end <= pos || t.start >= text.length) continue;
    if (t.start > pos) segments.push({ text: text.slice(pos, t.start), color: 'text' });
    const s = Math.max(pos, t.start);
    segments.push({ text: text.slice(s, t.end), color: KIND_TO_COLOR[t.kind] || 'text' });
    pos = Math.max(pos, t.end);
  }
  if (pos < text.length) segments.push({ text: text.slice(pos), color: 'text' });
  return segments;
}

module.exports = {
  positionToOffset,
  protocolRangeOffsets,
  decodeWireTextEdits,
  decodeCompletion,
  decodeWorkspaceEdit,
  applyTextEdits,
  decodeSemanticTokens,
  semanticHighlightPlainText,
  SEMANTIC_KINDS_BY_TYPE,
};
