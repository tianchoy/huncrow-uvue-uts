'use strict';

const ts = require('typescript');
const { lineStarts, positionAt } = require('./util');

/**
 * Legend token types. EVERY entry below is present in Huncrow's
 * semanticTokenKinds map (internal/lsp/semantic_tokens.go), so Huncrow never
 * drops them as SemanticNone:
 *   namespace->var, type/class/enum/interface/typeParameter->type,
 *   parameter/variable->variable, property->property, enumMember->constant,
 *   function->function, method->function, keyword/modifier->keyword,
 *   comment->comment.
 */
const TOKEN_TYPES = [
  'namespace',     // 0
  'type',          // 1
  'class',         // 2
  'enum',          // 3
  'interface',     // 4
  'typeParameter', // 5
  'parameter',     // 6
  'variable',      // 7
  'property',      // 8
  'enumMember',    // 9
  'function',      // 10
  'method',        // 11
  'keyword',       // 12
  'modifier',      // 13
  'comment',       // 14
];

const TYPE_INDEX = Object.fromEntries(TOKEN_TYPES.map((t, i) => [t, i]));

function isScriptOffset(virtual, pos) {
  for (const s of virtual.scripts) {
    if (pos >= s.start && pos < s.end) return true;
  }
  return false;
}

function addLineCommentSegments(candidates, text, start, end) {
  let segStart = start;
  for (let i = start; i < end; i++) {
    if (text.charCodeAt(i) === 10) {
      let segEnd = i;
      if (segEnd > segStart && text[segEnd - 1] === '\r') segEnd--;
      if (segEnd > segStart) candidates.push({ start: segStart, end: segEnd, type: 'comment', prio: 0 });
      segStart = i + 1;
    }
  }
  if (segStart < end) candidates.push({ start: segStart, end, type: 'comment', prio: 0 });
}

function classifySymbol(checker, symbol) {
  if (!symbol) return null;
  try {
    if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol) || symbol;
  } catch { /* ignore alias resolution failure */ }
  const f = symbol.flags;
  if (f & ts.SymbolFlags.TypeParameter) return 'typeParameter';
  if (f & ts.SymbolFlags.Class) return 'class';
  if (f & ts.SymbolFlags.Interface) return 'interface';
  if (f & ts.SymbolFlags.EnumMember) return 'enumMember';
  if (f & ts.SymbolFlags.Enum) return 'enum';
  if (f & ts.SymbolFlags.TypeAlias) return 'type';
  if (f & ts.SymbolFlags.Method) return 'method';
  if (f & ts.SymbolFlags.Function) return 'function';
  if (f & ts.SymbolFlags.Property || f & ts.SymbolFlags.Accessor) return 'property';
  if (f & ts.SymbolFlags.ConstEnum) return 'enumMember';
  if (f & ts.SymbolFlags.Parameter) return 'parameter';
  if (f & ts.SymbolFlags.Variable || f & ts.SymbolFlags.BlockScopedVariable) {
    try {
      const decls = symbol.declarations || [];
      for (const d of decls) {
        if (ts.isVariableDeclaration(d) && ts.isVariableStatement(d.parent) && (d.parent.declarationList.flags & ts.NodeFlags.Const)) {
          // Keep uppercase constants as variables too; Huncrow maps constant to constant color.
          return 'enumMember'; // enumMember maps to SemanticConstant in Huncrow
        }
      }
    } catch { /* ignore */ }
    return 'variable';
  }
  if (f & ts.SymbolFlags.NamespaceModule || f & ts.SymbolFlags.ValueModule) return 'namespace';
  if (f & ts.SymbolFlags.Type) return 'type';
  return null;
}

/**
 * Scan SFC block tags and template markup (tags, attributes, HTML comments).
 * Only emits tokens for tag names, attribute names and comments — never inside
 * quoted values or {{ }} expressions.
 */
function collectTemplateMarkup(candidates, originalText, sfc) {
  if (!sfc) return;

  // Block outer open/close tags (<template>, <script ...>, <style>).
  const blocks = [];
  if (sfc.template) blocks.push(sfc.template);
  for (const b of sfc.scripts) blocks.push(b);
  for (const b of sfc.styles) blocks.push(b);

  function scanTagHeader(openStart, openEnd) {
    // Emit tag name and attribute names within [openStart, openEnd).
    const text = originalText;
    let i = openStart + 1; // skip '<'
    if (text[i] === '/') i++;
    const nameStart = i;
    while (i < openEnd && /[a-zA-Z0-9_-]/.test(text[i])) i++;
    if (i > nameStart) candidates.push({ start: nameStart, end: i, type: 'class', prio: 1 });

    while (i < openEnd - 1) {
      const c = text[i];
      if (/\s/.test(c) || c === '/') { i++; continue; }
      if (c === '>') break;
      // Attribute name
      const attrStart = i;
      while (i < openEnd && !/[\s=>]/.test(text[i])) i++;
      const attrEnd = i;
      if (attrEnd > attrStart) {
        candidates.push({ start: attrStart, end: attrEnd, type: 'property', prio: 1 });
      }
      // Skip optional whitespace then '= value'
      let j = i;
      while (j < openEnd && /\s/.test(text[j])) j++;
      if (text[j] === '=') {
        j++;
        while (j < openEnd && /\s/.test(text[j])) j++;
        if (text[j] === '"' || text[j] === "'") {
          const q = text[j];
          j++;
          while (j < openEnd && text[j] !== q) j++;
          j++;
          i = j;
        } else {
          while (j < openEnd && !/\s/.test(text[j]) && text[j] !== '>') j++;
          i = j;
        }
      }
    }
  }

  for (const b of blocks) {
    scanTagHeader(b.openStart, b.openEnd);
    scanTagHeader(b.closeStart, b.closeEnd);
  }

  if (!sfc.template) return;
  const tStart = sfc.template.contentStart;
  const tEnd = sfc.template.contentEnd;
  let i = tStart;
  while (i < tEnd) {
    if (originalText.startsWith('<!--', i)) {
      const cEnd = originalText.indexOf('-->', i + 4);
      const end = cEnd === -1 || cEnd > tEnd ? tEnd : cEnd + 3;
      addLineCommentSegments(candidates, originalText, i, end);
      i = end;
      continue;
    }
    if (originalText[i] === '<' && /[a-zA-Z/]/.test(originalText[i + 1] || '')) {
      const openEndLt = originalText.indexOf('>', i + 1);
      if (openEndLt !== -1 && openEndLt < tEnd) {
        scanTagHeader(i, openEndLt + 1);
        i = openEndLt + 1;
        continue;
      }
    }
    i++;
  }
}

/**
 * Compute semantic tokens for a document, returning LSP 5-tuple delta array.
 */
function computeSemanticTokens(fileName, originalText, virtual, tsLs) {
  const candidates = [];

  // 1. Script lexical keywords and comments via TypeScript scanner.
  const scanner = ts.createScanner(ts.ScriptTarget.ESNext, false, ts.LanguageVariant.Standard, virtual.code);
  // Map AST identifiers by start offset for exact symbol classification.
  const idMap = new Map();
  let checker = null;
  let sf = null;
  let programSf = null;
  try {
    const program = tsLs && tsLs.getProgram && tsLs.getProgram();
    if (program) {
      programSf = program.getSourceFile(fileName) || null;
      if (programSf && programSf.text === virtual.code) {
        sf = programSf;
        checker = program.getTypeChecker();
      }
    }
  } catch { /* fall back to lexical only */ }

  if (!sf) {
    try {
      sf = ts.createSourceFile(fileName, virtual.code, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
      checker = null; // checker belongs to program, not our ad-hoc AST
    } catch { sf = null; }
  }

  if (sf) {
    const visit = (node) => {
      if (ts.isIdentifier(node)) {
        try { idMap.set(node.getStart(sf), node); } catch { /* skip */ }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    const start = scanner.getTokenPos();
    const end = scanner.getTokenEnd();
    if (end > start && (virtual.isUvue ? isScriptOffset(virtual, start) : true)) {
      if (token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia) {
        addLineCommentSegments(candidates, virtual.code, start, end);
      } else if (token >= ts.SyntaxKind.FirstKeyword && token <= ts.SyntaxKind.LastKeyword) {
        candidates.push({ start, end, type: 'keyword', prio: 2 });
      } else if (token === ts.SyntaxKind.Identifier) {
        const node = idMap.get(start);
        let kind = null;
        if (node && checker) {
          try { kind = classifySymbol(checker, checker.getSymbolAtLocation(node)); } catch { kind = null; }
        }
        if (!kind && node) {
          const parent = node.parent;
          if (parent) {
            if (ts.isPropertyAccessExpression(parent) && parent.name === node) kind = 'property';
            else if (ts.isPropertyAssignment(parent) && parent.name === node) kind = 'property';
            else if (ts.isTypeReferenceNode(parent)) kind = 'type';
          }
        }
        if (!kind) kind = 'variable';
        candidates.push({ start, end, type: kind, prio: 2 });
      }
    }
    token = scanner.scan();
  }

  // 2. Template / SFC markup tokens.
  if (virtual.isUvue && virtual.sfc) {
    collectTemplateMarkup(candidates, originalText, virtual.sfc);
  }

  // Sort & drop overlaps; emit strictly single-line tokens within original bounds.
  candidates.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    if (a.prio !== b.prio) return a.prio - b.prio; // comments & identifiers win over markup if tied
    return (a.end - a.start) - (b.end - b.start);
  });

  const starts = lineStarts(originalText);
  const data = [];
  let prevLine = 0;
  let prevChar = 0;
  let lastEnd = 0;

  for (const c of candidates) {
    if (c.start < lastEnd) continue;
    if (c.end <= c.start || c.end > originalText.length) continue;
    const sPos = positionAt(starts, c.start);
    const ePos = positionAt(starts, c.end);
    if (sPos.line !== ePos.line) continue; // no multiline tokens
    const typeIdx = TYPE_INDEX[c.type];
    if (typeIdx === undefined) continue;

    const deltaLine = sPos.line - prevLine;
    const deltaChar = deltaLine === 0 ? sPos.character - prevChar : sPos.character;
    if (deltaLine < 0 || deltaChar < 0) continue;
    data.push(deltaLine, deltaChar, c.end - c.start, typeIdx, 0);
    prevLine = sPos.line;
    prevChar = sPos.character;
    lastEnd = c.end;
  }

  return { data };
}

module.exports = { TOKEN_TYPES, computeSemanticTokens };
