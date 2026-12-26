'use strict';

const ts = require('typescript');
const { lspRange } = require('./util');
const { UVUE_TAGS, UVUE_DIRECTIVES, CSS_PROPERTIES } = require('./keywords');

const COMMON_ATTRIBUTES = [
  { name: 'src', desc: '资源地址', snippet: 'src="$1"' },
  { name: 'url', desc: '跳转链接地址', snippet: 'url="$1"' },
  { name: 'title', desc: '标题', snippet: 'title="$1"' },
  { name: 'value', desc: '组件值', snippet: 'value="$1"' },
  { name: 'placeholder', desc: '输入框占位提示文字', snippet: 'placeholder="$1"' },
  { name: 'type', desc: '类型（button/input/checkbox 等）', snippet: 'type="$1"' },
  { name: 'disabled', desc: '是否禁用', snippet: 'disabled' },
  { name: 'mode', desc: '模式', snippet: 'mode="$1"' },
  { name: 'open-type', desc: '开放能力类型', snippet: 'open-type="$1"' },
  { name: 'maxlength', desc: '最大输入长度', snippet: 'maxlength="$1"' },
  { name: 'color', desc: '颜色', snippet: 'color="$1"' },
  { name: 'direction', desc: '滚动方向', snippet: 'direction="$1"' },
  { name: 'scroll-y', desc: '允许纵向滚动', insertText: 'scroll-y' },
  { name: 'scroll-x', desc: '允许横向滚动', insertText: 'scroll-x' },
];

/** Find `<tag` or `</tag` prefix context ending at cursor, if cursor is in tag-name position. */
function tagPrefixContext(text, offset) {
  const lt = text[offset] === '<' ? offset : text.lastIndexOf('<', offset - 1);
  if (lt === -1) return null;
  const segment = text.slice(lt, offset);
  if (!/^<\/?[a-zA-Z0-9-]*$/.test(segment)) return null;
  if (text.slice(lt, Math.min(text.length, offset + 20)).startsWith('<!--')) return null;
  return { lt, rangeStart: lt, rangeEnd: offset, prefix: segment.replace(/^<\/?/, '') };
}

/** Check whether offset is inside an open tag's attribute area (after tag name, before '>'). */
function isInOpenTagAttributes(text, offset, sfc) {
  const lt = text.lastIndexOf('<', offset);
  if (lt === -1) return false;
  if (text.startsWith('<!--', lt) || text.startsWith('</', lt)) return false;
  const gt = text.indexOf('>', lt);
  if (gt !== -1 && gt < offset) return false;
  const head = text.slice(lt, Math.min(offset, gt === -1 ? offset : gt));
  // Tag name must end before cursor with whitespace or cursor inside attr name.
  return /^<[a-zA-Z][\w-]*(\s|$)/.test(head) || /^<[a-zA-Z][\w-]*$/.test(head);
}

function attributePrefixRange(text, offset) {
  let start = offset;
  while (start > 0 && /[@:#a-zA-Z0-9_.-\[\]]/.test(text[start - 1])) start--;
  return { start, end: offset };
}

function makeSnippetItem(label, filterText, insertText, detail, docMarkdown, range, sortPrefix) {
  const item = {
    label,
    filterText: filterText || label,
    kind: 15, // CompletionItemKind.Snippet
    detail: detail || '',
    insertTextFormat: 2,
    insertText,
    sortText: (sortPrefix || '2') + label,
  };
  if (docMarkdown) item.documentation = { kind: 'markdown', value: docMarkdown };
  if (range) item.textEdit = { range, newText: insertText };
  return item;
}

/** Completions when cursor is in .uvue <template>. */
function templateCompletions(text, offset, virtual, tsLs, tsHelpers) {
  const sfc = virtual.sfc;

  // 1. Tag name position: <vi| -> full <view>...</view> snippet.
  const tagCtx = tagPrefixContext(text, offset);
  if (tagCtx) {
    const range = lspRange(text, tagCtx.rangeStart, tagCtx.rangeEnd);
    return UVUE_TAGS.map((t, i) =>
      makeSnippetItem(
        t.name,
        t.name,
        t.leaf ? `<${t.name} />$0` : `<${t.name}>$0</${t.name}>`,
        'uni-app x 组件',
        `**<${t.name}>** — ${t.desc}`,
        range,
        String(i).padStart(3, '0') + '_'
      )
    );
  }

  // 2. Inside a template expression ({{ ... }} or :attr="..." / @event="...") -> TS IntelliSense.
  const exprRanges = virtual.templateExprRanges || [];
  for (const r of exprRanges) {
    if (offset >= r.start && offset <= r.end) {
      return buildTsCompletions('', text, offset, tsLs, Object.assign({ isTemplateExpr: true }, tsHelpers || {}));
    }
  }

  // 3. Attribute / directive position inside an open tag.
  if (isInOpenTagAttributes(text, offset, sfc)) {
    const pRange = attributePrefixRange(text, offset);
    const lspR = lspRange(text, pRange.start, pRange.end);
    const items = [];
    for (const d of UVUE_DIRECTIVES) {
      items.push(makeSnippetItem(d.name, d.name, d.snippet || d.insertText || d.name, '模板指令/绑定', d.desc, lspR, '1_'));
    }
    for (const a of COMMON_ATTRIBUTES) {
      items.push(makeSnippetItem(a.name, a.name, a.snippet || a.insertText || a.name, '常用属性', a.desc, lspR, '3_'));
    }
    return items;
  }

  // 4. Generic position in template body: offer tags as snippets (`view` -> <view>...</view>) and directives.
  const pRange = attributePrefixRange(text, offset);
  const hasTypedPrefix = pRange.end > pRange.start;
  if (hasTypedPrefix) {
    const lspR = lspRange(text, pRange.start, pRange.end);
    const tagItems = UVUE_TAGS.map((t) =>
      makeSnippetItem(t.name, t.name, t.leaf ? `<${t.name} />$0` : `<${t.name}>$0</${t.name}>`, 'uni-app x 组件', `**<${t.name}>** — ${t.desc}`, lspR, '4_')
    );
    const dirItems = UVUE_DIRECTIVES.map((d) =>
      makeSnippetItem(d.name, d.name, d.snippet || d.insertText || d.name, '模板指令', d.desc, lspR, '5_')
    );
    return tagItems.concat(dirItems);
  }

  // Manual invoke with empty prefix on template body.
  return UVUE_TAGS.map((t, i) =>
    makeSnippetItem(t.name, t.name, `<${t.name}>$0</${t.name}>`, 'uni-app x 组件', `**<${t.name}>** — ${t.desc}`, null, String(i).padStart(3, '0') + '_')
  );
}

function cssCompletions(text, offset) {
  const p = attributePrefixRange(text, offset);
  const range = lspRange(text, p.start, p.end);
  return CSS_PROPERTIES.map((prop, i) => ({
    label: prop,
    filterText: prop,
    kind: 10, // Property
    detail: 'CSS 属性',
    insertText: `${prop}: $1;`,
    insertTextFormat: 2,
    sortText: String(i).padStart(4, '0') + prop,
    ...(range ? { textEdit: { range, newText: `${prop}: $1;` } } : {}),
  }));
}

const TS_KIND_TO_LSP = {
  'alias': 18, // Reference
  'const': 21, // Constant (LSP Constant = 21)
  'let': 6,
  'var': 6,
  'function': 3,
  'local function': 3,
  'method': 2,
  'class': 7,
  'interface': 8,
  'enum': 13,
  'enum member': 20,
  'module': 9,
  'property': 10,
  'getter': 10,
  'setter': 10,
  'parameter': 6,
  'keyword': 14,
  'string': 12,
  'number': 12,
  'type': 7,
  'type parameter': 25,
  'primitive type': 25,
  'index': 12,
  'call': 3,
  'construct': 4,
};

function tsKindToLsp(kind) {
  return TS_KIND_TO_LSP[kind] || 6;
}

const { UTS_KEYWORDS } = require('./keywords');

/** Main script (or template-expression) completion builder. */
function buildTsCompletions(filePath, text, offset, tsLs, opts = {}) {
  if (opts.filePath || filePath) filePath = opts.filePath || filePath;
  const starts = opts.lineStarts || require('./util').lineStarts(text);
  if (!opts.spanRange) {
    const { lspRange: lr } = require('./util');
    opts.spanRange = (span) => lr(starts, span.start, span.start + span.length);
  }
  const entries = [];
  const beforeCursor = text.slice(Math.max(0, offset - 80), offset);
  const prefixMatch = /[a-zA-Z_$][\w$]*$/.exec(beforeCursor);
  const prefix = prefixMatch ? prefixMatch[0].toLowerCase() : '';
  const wordStartInSlice = prefixMatch ? beforeCursor.length - prefixMatch[0].length : beforeCursor.length;
  // Member access like `uni.` or `foo.bar` never needs module-export search.
  const isMemberAccess = beforeCursor[wordStartInSlice - 1] === '.' || opts.triggerCharacter === '.';
  const isTemplateExpr = Boolean(opts.isTemplateExpr);
  const includeModuleExports = !isMemberAccess && !isTemplateExpr && prefix.length >= 2;
  const prefs = {
    includeCompletionsForModuleExports: includeModuleExports,
    includeCompletionsWithInsertText: true,
  };

  let comp;
  try {
    comp = tsLs.getCompletionsAtPosition(filePath, offset, Object.assign({
      includeCompletionsForModuleExports: includeModuleExports,
      includeCompletionsWithInsertText: true,
      includeCompletionsForImportStatements: !isMemberAccess,
      triggerKind: opts.triggerKind || 1,
      triggerCharacter: opts.triggerCharacter,
    }));
  } catch {
    comp = undefined;
  }

  const rawEntries = comp && comp.entries ? comp.entries : [];
  const seen = new Set();

  // Filter noisy module-export auto-import candidates unless they match typed prefix.
  for (const e of rawEntries) {
    const isAutoImport = Boolean(e.source);
    if (isAutoImport && (!includeModuleExports || prefix.length < 2)) continue;
    if (prefix.length > 0 && !isAutoImport) {
      // Huncrow also filters by MatchQuality; keep subsequence-friendly subset locally.
      const nameLower = e.name.toLowerCase();
      if (!nameLower.startsWith(prefix) && nameLower.indexOf(prefix) === -1) {
        // Allow subsequence match for directive-ish words, skip long unrelated names.
        if (nameLower.length > 24) continue;
        let qi = 0;
        for (const ch of nameLower) { if (ch === prefix[qi]) qi++; }
        if (qi < prefix.length) continue;
      }
    }
    const key = e.name + '|' + (e.source || '');
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(e);
  }

  // UTS extra keywords/globals not already present (only in statement position, never after `.`).
  if (!isMemberAccess && !isTemplateExpr) {
    for (const k of UTS_KEYWORDS) {
      const lower = k.label.toLowerCase();
      if (prefix && !lower.startsWith(prefix) && lower.indexOf(prefix) === -1) continue;
      if (seen.has(k.label)) continue;
      if (k.label === 'uni' && rawEntries.some((e) => e.name === 'uni' && !e.source)) continue;
      seen.add(k.label);
      entries.push({
        name: k.label,
        kind: 'keyword',
        sortText: '01' + k.label,
        _utsExtra: k,
      });
    }
  }

  // Score & sort: prefix-exact matches and local symbols ahead of auto-imports and internal __ symbols.
  const scored = entries.map((e, idx) => {
    let score = 50;
    const nameLower = e.name.toLowerCase();
    if (e._utsExtra) score = 25;
    else if (!e.source) score = 10 + Math.min(20, (Number(e.sortText) || 15) - 10);
    if (e.name.startsWith('__')) score += 60; // internal runtime helpers sink to bottom
    if (prefix && nameLower === prefix) score -= 15;
    if (prefix && nameLower.startsWith(prefix)) score -= 5;
    return { e, score, idx };
  });
  scored.sort((a, b) => (a.score !== b.score ? a.score - b.score : a.idx - b.idx));

  // Member access (e.g. `uni.`) can have 500+ official API entries; do not truncate them.
  const maxItems = isMemberAccess ? 1500 : (opts.maxItems || 300);
  const detailBudget = opts.detailBudget || 40;
  // Auto-import candidates carry `codeActions` (additionalTextEdits), so always compute
  // their details even when they sort after the first `detailBudget` entries.
  const detailIndexes = new Set();
  for (let i = 0; i < Math.min(detailBudget, scored.length); i++) detailIndexes.add(i);
  let autoImportDetailed = 0;
  for (let i = 0; i < scored.length && autoImportDetailed < 24; i++) {
    if (scored[i].e.source) {
      detailIndexes.add(i);
      autoImportDetailed++;
    }
  }
  const out = [];

  for (let i = 0; i < scored.length && out.length < maxItems; i++) {
    const e = scored[i].e;
    if (e._utsExtra) {
      const k = e._utsExtra;
      out.push({
        label: k.label,
        kind: k.snippet ? 15 : 14, // Snippet or Keyword
        detail: k.detail,
        sortText: k.sortText,
        insertText: k.insertText || k.label,
        insertTextFormat: k.snippet ? 2 : 1,
      });
      continue;
    }

    let insertText = e.insertText || e.name;
    let label = e.name;
    let detail = '';
    let doc = '';
    let textEdit;
    let additionalTextEdits;

    if (detailIndexes.has(i)) {
      try {
        const formatOptions = opts.formatOptions || Object.assign(ts.getDefaultFormatCodeSettings('\n'), {
          tabSize: 2, indentSize: 2, convertTabsToSpaces: true,
        });
        const d = tsLs.getCompletionEntryDetails(
          filePath,
          offset,
          e.name,
          formatOptions,
          e.source,
          prefs,
          e.data
        );
        if (d) {
          if (d.name) label = d.name;
          detail = ts.displayPartsToString(d.displayParts || []);
          doc = ts.displayPartsToString(d.documentation || []);
          if (d.insertText) insertText = d.insertText;
          if (d.replacementSpan) {
            textEdit = {
              range: opts.spanRange(d.replacementSpan),
              newText: insertText,
            };
          }
          if (opts.getAutoImportEdits && d.codeActions && d.codeActions.length) {
            additionalTextEdits = opts.getAutoImportEdits(d.codeActions, textEdit && textEdit.range);
            if (additionalTextEdits && additionalTextEdits.length === 0) additionalTextEdits = undefined;
          }
        }
      } catch (err) {
        // Details are best-effort; item remains valid without them.
        if (process.env.HUNCROW_UTS_DEBUG === '1') {
          try { process.stderr.write(`[huncrow-uvue-uts] completion details error: ${err && err.message}\n`); } catch {}
        }
      }
    }

    const item = {
      label,
      kind: tsKindToLsp(e.kind),
      sortText: e.sortText || '5_' + label,
      filterText: e.name,
      insertText,
      insertTextFormat: 1,
    };
    if (detail) item.detail = detail.split('\n')[0].slice(0, 160);
    if (doc) item.documentation = { kind: 'markdown', value: doc };
    if (textEdit) item.textEdit = textEdit;
    if (additionalTextEdits) item.additionalTextEdits = additionalTextEdits;
    out.push(item);
  }

  return out;
}

/** Hover documentation for template tags and directives. */
function templateHoverDocs(text, offset, virtual) {
  const sfc = virtual.sfc;
  if (!sfc) return null;
  // Locate an enclosing tag header around offset.
  const lt = text.lastIndexOf('<', offset);
  if (lt === -1) return null;
  if (text.startsWith('<!--', lt)) return null;
  const gt = text.indexOf('>', lt);
  if (gt !== -1 && gt < offset) return null;

  // Tag name span
  let i = lt + 1;
  if (text[i] === '/') i++;
  const ns = i;
  while (i < text.length && /[a-zA-Z0-9_-]/.test(text[i])) i++;
  if (offset >= ns && offset <= i) {
    const tagName = text.slice(ns, i).toLowerCase();
    const found = UVUE_TAGS.find((t) => t.name === tagName);
    if (found) {
      return {
        contents: {
          kind: 'markdown',
          value: `### \`<${found.name}>\`\n\n${found.desc}\n\n---\n*uni-app x 内置组件 · huncrow-uvue-uts*`,
        },
        range: lspRange(text, ns, i),
      };
    }
  }

  // Attribute name span
  const attrMatch = /([:@#a-zA-Z][\w:.-]*)(?=\s*=?)/g;
  const header = text.slice(i, gt === -1 ? offset + 100 : gt);
  let m;
  while ((m = attrMatch.exec(header)) !== null) {
    const aStart = i + m.index;
    const aEnd = aStart + m[1].length;
    if (offset >= aStart && offset <= aEnd) {
      const rawName = m[1];
      const baseName = rawName.replace(/^[:@]/, (c) => (c === ':' ? 'v-bind:' : 'v-on:'));
      const found = UVUE_DIRECTIVES.find((d) => d.name === rawName || d.name === baseName)
        || (rawName.startsWith(':') || rawName.startsWith('v-bind:') ? UVUE_DIRECTIVES.find((d) => d.name === 'v-bind') : null)
        || (rawName.startsWith('@') || rawName.startsWith('v-on:') ? UVUE_DIRECTIVES.find((d) => d.name === 'v-on') : null);
      if (found) {
        return {
          contents: {
            kind: 'markdown',
            value: `### \`${rawName}\`\n\n${found.desc}\n\n用法示例：\`${found.snippet ? found.snippet.replace(/\$(\d+|:.*)/g, '...') : rawName}\``,
          },
          range: lspRange(text, aStart, aEnd),
        };
      }
    }
  }
  return null;
}

module.exports = {
  templateCompletions,
  cssCompletions,
  buildTsCompletions,
  templateHoverDocs,
};
