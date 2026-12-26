'use strict';

const ts = require('typescript');
const { lineStarts, lspRange } = require('./util');

const SymbolKind = {
  Module: 2,
  Namespace: 3,
  Class: 5,
  Method: 6,
  Property: 7,
  Field: 8,
  Constructor: 9,
  Enum: 10,
  Interface: 11,
  Function: 12,
  Variable: 13,
  Constant: 14,
  EnumMember: 22,
  TypeParameter: 26,
};

function safeText(node, sf) {
  if (!node) return '';
  try { return node.getText(sf); } catch { return ''; }
}

/**
 * Build hierarchical LSP DocumentSymbol[] from the virtual TypeScript AST.
 * Offsets in virtual code equal offsets in original text (except appended EOF
 * tail which is filtered out).
 */
function buildDocumentSymbols(originalText, virtual, includeSfcBlocks = true, fileName = 'module.uts') {
  const textLen = originalText.length;
  const starts = lineStarts(originalText);
  const sf = ts.createSourceFile(fileName, virtual.code, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);

  function toRange(start, end) {
    const s = Math.max(0, Math.min(textLen, start));
    const e = Math.max(s, Math.min(textLen, end));
    return lspRange(starts, s, e);
  }

  function makeSymbol(name, kind, node, detail, selectionNode) {
    const nStart = node.getStart(sf);
    const nEnd = node.end;
    if (nStart >= textLen) return null;
    const sel = selectionNode || node.name || node;
    let sStart = nStart;
    let sEnd = Math.min(nEnd, nStart + name.length);
    try {
      sStart = sel.getStart(sf);
      sEnd = sel.getEnd();
    } catch { /* keep defaults */ }
    if (sStart >= textLen) return null;
    const children = [];
    return {
      name: String(name || 'anonymous').slice(0, 200),
      detail: detail || '',
      kind,
      range: toRange(nStart, Math.min(nEnd, textLen)),
      selectionRange: lspRange(starts, Math.max(0, Math.min(textLen, sStart)), Math.max(0, Math.min(textLen, sEnd))),
      children,
      _nodeEnd: nEnd,
    };
  }

  function visitClassMembers(node, container) {
    for (const m of node.members) {
      let sym = null;
      if (ts.isConstructorDeclaration(m)) {
        sym = makeSymbol('constructor', SymbolKind.Constructor, m, '', m);
      } else if (ts.isMethodDeclaration(m)) {
        sym = makeSymbol(safeText(m.name, sf) || 'method', SymbolKind.Method, m, '', m.name);
      } else if (ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m)) {
        sym = makeSymbol(safeText(m.name, sf), SymbolKind.Property, m, '', m.name);
      } else if (ts.isPropertyDeclaration(m)) {
        const nm = safeText(m.name, sf);
        if (nm && !nm.startsWith('__uvue_')) sym = makeSymbol(nm, SymbolKind.Field, m, '', m.name);
      }
      if (sym) container.push(clean(sym));
    }
  }

  function visitInterfaceMembers(node, container) {
    for (const m of node.members) {
      let sym = null;
      if (ts.isPropertySignature(m)) {
        sym = makeSymbol(safeText(m.name, sf), SymbolKind.Property, m, '', m.name);
      } else if (ts.isMethodSignature(m)) {
        sym = makeSymbol(safeText(m.name, sf), SymbolKind.Method, m, '', m.name);
      } else if (ts.isCallSignatureDeclaration(m)) {
        sym = makeSymbol('call', SymbolKind.Method, m, '', m);
      }
      if (sym && sym.name) container.push(clean(sym));
    }
  }

  function visitEnumMembers(node, container) {
    for (const m of node.members) {
      const nm = ts.isStringLiteral(m.name) ? m.name.text : safeText(m.name, sf);
      const sym = makeSymbol(nm, SymbolKind.EnumMember, m, '', m.name);
      if (sym) container.push(clean(sym));
    }
  }

  function clean(sym) {
    const copy = Object.assign({}, sym);
    delete copy._nodeEnd;
    if (!copy.children || copy.children.length === 0) delete copy.children;
    return copy;
  }

  function visitStatements(statements, out, allowVars) {
    for (const node of statements) {
      if (node.end > textLen) continue;
      if (ts.isFunctionDeclaration(node)) {
        const nm = node.name ? node.name.text : 'default';
        const sym = makeSymbol(nm, SymbolKind.Function, node, '', node.name || node);
        if (sym) out.push(clean(sym));
      } else if (ts.isClassDeclaration(node) || (ts.isClassExpression(node) && node.name)) {
        const nm = node.name ? node.name.text : 'default';
        const sym = makeSymbol(nm, SymbolKind.Class, node, '', node.name || node);
        if (sym) {
          sym.children = [];
          visitClassMembers(node, sym.children);
          out.push(clean(sym));
        }
      } else if (ts.isInterfaceDeclaration(node)) {
        const sym = makeSymbol(node.name.text, SymbolKind.Interface, node, '', node.name);
        if (sym) {
          sym.children = [];
          visitInterfaceMembers(node, sym.children);
          out.push(clean(sym));
        }
      } else if (ts.isEnumDeclaration(node)) {
        const sym = makeSymbol(node.name.text, SymbolKind.Enum, node, '', node.name);
        if (sym) {
          sym.children = [];
          visitEnumMembers(node, sym.children);
          out.push(clean(sym));
        }
      } else if (ts.isTypeAliasDeclaration(node)) {
        const sym = makeSymbol(node.name.text, SymbolKind.TypeParameter, node, 'type', node.name);
        if (sym) out.push(clean(sym));
      } else if (ts.isModuleDeclaration(node)) {
        const nm = ts.isStringLiteral(node.name) ? node.name.text : node.name.getText(sf);
        const sym = makeSymbol(nm, SymbolKind.Namespace, node, 'namespace', node.name);
        if (sym) {
          sym.children = [];
          if (node.body && ts.isModuleBlock(node.body)) visitStatements(node.body.statements, sym.children, true);
          out.push(clean(sym));
        }
      } else if (ts.isVariableStatement(node) && allowVars) {
        const isConst = (node.declarationList.flags & ts.NodeFlags.Const) !== 0;
        for (const decl of node.declarationList.declarations) {
          if (!ts.isIdentifier(decl.name)) continue;
          const nm = decl.name.text;
          if (!nm || nm.startsWith('__uvue_')) continue;
          const init = decl.initializer;
          const isFn = init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
          const kind = isFn ? SymbolKind.Function : isConst ? SymbolKind.Constant : SymbolKind.Variable;
          const sym = makeSymbol(nm, kind, node, '', decl.name);
          // Use the declaration node range for tidy variable extent when standalone.
          if (sym) {
            sym.range = toRange(node.getStart(sf), node.end);
            out.push(clean(sym));
          }
        }
      }
    }
  }

  const top = [];
  visitStatements(sf.statements, top, true);

  // Optionally add SFC <template> / <style> block entries for quick navigation.
  if (virtual.isUvue && includeSfcBlocks) {
    const extras = [];
    const blocks = [];
    if (virtual.sfc) {
      if (virtual.sfc.template) blocks.push(virtual.sfc.template);
      for (const st of virtual.sfc.styles) blocks.push(st);
      for (const sc of virtual.sfc.scripts) blocks.push(sc);
    }
    for (const b of blocks) {
      const nm = b.tag + (b.setup ? ' setup' : '');
      extras.push({
        name: nm,
        detail: `<${b.tag}>`,
        kind: SymbolKind.Module,
        range: toRange(b.openStart, b.closeEnd),
        selectionRange: lspRange(starts, b.openStart, Math.min(textLen, b.openEnd)),
      });
    }
    return top.concat(extras);
  }

  return top;
}

module.exports = { buildDocumentSymbols };
