'use strict';

/**
 * SFC parser and position-preserving virtual TypeScript builder for .uvue files.
 *
 * Principle: virtual text is the SAME length as original text (plus optional
 * synthetic lines appended strictly AFTER the end of original text). Characters
 * outside script blocks and template expressions become spaces, newlines stay
 * newlines. Therefore every user character keeps its exact offset, line and
 * UTF-16 column.
 */

function findTagEnd(text, openLt) {
  // openLt points at '<'. Respect quotes so '>' inside attr values does not end tag.
  let quote = 0;
  for (let i = openLt + 1; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (quote) {
      if (c === quote) quote = 0;
    } else if (c === 34 || c === 39) {
      quote = c;
    } else if (c === 62) {
      return i + 1;
    }
  }
  return text.length;
}

function parseAttrs(attrsText) {
  const attrs = {};
  const re = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(attrsText)) !== null) {
    const name = m[1];
    const val = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : '';
    attrs[name] = val;
  }
  return attrs;
}

/** Find matching </template> handling nested <template ...> tags. */
function findTemplateClose(text, contentStart) {
  const re = /<\/?template\b[^>]*>/gi;
  re.lastIndex = contentStart;
  let depth = 1;
  let m;
  while ((m = re.exec(text)) !== null) {
    const tag = m[0];
    const selfClosing = /\/>$/.test(tag);
    if (tag.startsWith('</')) {
      depth--;
      if (depth === 0) {
        const end = findTagEnd(text, m.index);
        return { closeStart: m.index, closeEnd: end };
      }
    } else if (!selfClosing) {
      depth++;
    }
  }
  return { closeStart: text.length, closeEnd: text.length };
}

function findClosingTag(text, tagName, contentStart) {
  const re = new RegExp('</\\s*' + tagName + '\\s*>', 'gi');
  re.lastIndex = contentStart;
  const m = re.exec(text);
  if (!m) return { closeStart: text.length, closeEnd: text.length };
  const closeEnd = findTagEnd(text, m.index);
  return { closeStart: m.index, closeEnd };
}

/**
 * Parse top-level <template>, <script> and <style> blocks of a .uvue SFC.
 * Inner tags (e.g. <template v-if> inside template, strings inside script) are
 * never misidentified as top-level blocks.
 */
function parseSfc(text) {
  const result = { template: null, scripts: [], styles: [] };
  let i = 0;
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt === -1) break;
    if (text.startsWith('<!--', lt)) {
      const cEnd = text.indexOf('-->', lt + 4);
      i = cEnd === -1 ? text.length : cEnd + 3;
      continue;
    }
    const m = /^<\s*(template|script|style)(?=[\s/>])([^>]*)>?/i.exec(text.slice(lt, lt + 2000));
    if (!m) {
      i = lt + 1;
      continue;
    }
    const tagName = m[1].toLowerCase();
    const openEnd = findTagEnd(text, lt);
    const tagText = text.slice(lt, openEnd);
    if (!tagText.endsWith('>')) break;
    const attrsText = tagText.replace(/^<\s*(template|script|style)/i, '').replace(/\/?>$/, '');
    const attrs = parseAttrs(attrsText);
    const contentStart = openEnd;
    let close;
    if (tagName === 'template') close = findTemplateClose(text, contentStart);
    else close = findClosingTag(text, tagName, contentStart);

    const block = {
      tag: tagName,
      openStart: lt,
      openEnd,
      contentStart,
      contentEnd: close.closeStart,
      closeStart: close.closeStart,
      closeEnd: close.closeEnd,
      attrs,
      attrsText,
    };
    if (tagName === 'template' && !result.template) {
      result.template = block;
    } else if (tagName === 'script') {
      block.setup = Object.prototype.hasOwnProperty.call(attrs, 'setup');
      block.lang = (attrs.lang || 'uts').toLowerCase();
      result.scripts.push(block);
    } else if (tagName === 'style') {
      result.styles.push(block);
    }
    i = close.closeEnd > lt ? close.closeEnd : openEnd;
  }
  return result;
}

/** Locate end of {{ ... }} expression starting after opening '{{', balancing braces/strings. */
function findInterpolationEnd(text, from, templateEnd) {
  let depth = 0;
  let quote = 0;
  let tplDepth = 0;
  for (let i = from; i < templateEnd - 1; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (quote === 96) {
      // inside backtick template literal
      if (c === '\\') { i++; continue; }
      if (c === '`') quote = 0;
      else if (c === '$' && next === '{') { tplDepth++; depth++; i++; }
      continue;
    }
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = 0;
      continue;
    }
    if (c === '/' && next === '/') {
      const nl = text.indexOf('\n', i + 2);
      i = nl === -1 ? templateEnd : nl;
      continue;
    }
    if (c === '/' && next === '*') {
      const ce = text.indexOf('*/', i + 2);
      i = ce === -1 ? templateEnd : ce + 1;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c.charCodeAt(0); continue; }
    if (c === '{') depth++;
    else if (c === '}') {
      if (depth === 0) {
        if (next === '}') return { exprEnd: i, closeEnd: i + 2 };
      } else {
        depth--;
      }
    }
  }
  return null;
}

const DIRECTIVE_RE = /(?:v-bind:|v-on:|v-if\b|v-else-if\b|v-show\b|[:@])[\w:.-]*\s*=\s*("([^"]*)"|'([^']*)')/g;

/**
 * Build position-preserving virtual TS text for .uvue or .uts.
 * Returns { code, scripts: [{start,end,setup,lang}], template: block|null, styles: [] }.
 */
function buildVirtual(filePath, text) {
  if (!filePath.toLowerCase().endsWith('.uvue')) {
    return {
      isUvue: false,
      code: text,
      scripts: [{ start: 0, end: text.length, setup: false, lang: 'uts' }],
      template: null,
      styles: [],
      sfc: null,
    };
  }

  const sfc = parseSfc(text);
  const chars = new Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    chars[i] = ch === '\n' || ch === '\r' ? ch : ' ';
  }

  const scripts = [];
  for (const s of sfc.scripts) {
    for (let i = s.contentStart; i < s.contentEnd; i++) chars[i] = text[i];
    scripts.push({ start: s.contentStart, end: s.contentEnd, setup: s.setup, lang: s.lang, block: s });
  }

  const templateExprRanges = [];
  if (sfc.template) {
    const tStart = sfc.template.contentStart;
    const tEnd = sfc.template.contentEnd;
    // 1. Mustache interpolations {{ ... }}
    let idx = tStart;
    while (idx < tEnd - 1) {
      const open = text.indexOf('{{', idx);
      if (open === -1 || open + 1 >= tEnd) break;
      const commentStart = text.lastIndexOf('<!--', open);
      const commentEnd = text.lastIndexOf('-->', open);
      if (commentStart !== -1 && commentStart > commentEnd) {
        const cEnd = text.indexOf('-->', open);
        idx = cEnd === -1 ? tEnd : cEnd + 3;
        continue;
      }
      const found = findInterpolationEnd(text, open + 2, tEnd);
      if (!found) {
        idx = open + 2;
        continue;
      }
      const exprStart = open + 2;
      const exprEnd = found.exprEnd;
      for (let k = exprStart; k < exprEnd; k++) chars[k] = text[k];
      // Wrap with '; ' on each side using only the braces: `{{ expr }}` -> `;  expr  ; `
      chars[open] = ';';
      chars[open + 1] = ' ';
      chars[found.closeEnd - 2] = ';';
      chars[found.closeEnd - 1] = ' ';
      templateExprRanges.push({ start: exprStart, end: exprEnd });
      idx = found.closeEnd;
    }

    // 2. Directive binding expressions: :prop="expr", @event="expr", v-if="expr", ...
    DIRECTIVE_RE.lastIndex = 0;
    const templateText = text.slice(tStart, tEnd);
    let dm;
    while ((dm = DIRECTIVE_RE.exec(templateText)) !== null) {
      const whole = dm[0];
      const absWhole = tStart + dm.index;
      // Skip if inside an HTML comment.
      const before = templateText.slice(0, dm.index);
      const lastOpenComment = before.lastIndexOf('<!--');
      const lastCloseComment = before.lastIndexOf('-->');
      if (lastOpenComment !== -1 && lastOpenComment > lastCloseComment) continue;
      // Find inner value span by locating first quote in the match.
      const qIdx = whole.indexOf(dm[2] !== undefined ? '"' : "'");
      const quoteCh = whole[qIdx];
      const valStartAbs = absWhole + qIdx + 1;
      const valLen = (dm[2] !== undefined ? dm[2] : dm[3]).length;
      const valEndAbs = valStartAbs + valLen;
      if (valLen === 0 || valEndAbs > tEnd) continue;
      // Skip if inside an interpolation region already unmasked (not possible, braces use {{}}).
      const valRel = valStartAbs - absWhole;
      chars[absWhole + valRel - 1] = ';'; // opening quote
      for (let k = valStartAbs; k < valEndAbs; k++) chars[k] = text[k];
      chars[valEndAbs] = ';'; // closing quote
      templateExprRanges.push({ start: valStartAbs, end: valEndAbs });
    }
  }

  // Synthetic tail strictly AFTER original text (never shifts any user offset).
  let tail = '\n';
  const scriptText = scripts.map((s) => text.slice(s.start, s.end)).join('\n');
  if (!/\bexport\s+default\b/.test(scriptText)) {
    tail += 'const __uvue_default_component__: any = {};\nexport default __uvue_default_component__;\n';
  }

  return {
    isUvue: true,
    code: chars.join('') + tail,
    scripts,
    template: sfc.template,
    templateExprRanges,
    styles: sfc.styles,
    sfc,
  };
}

/** Where a position in original text lives inside a .uvue document. */
function regionAt(virtual, offset) {
  if (!virtual.isUvue) return 'script';
  for (const s of virtual.scripts) {
    if (offset >= s.start && offset <= s.end) return 'script';
  }
  if (virtual.template && offset >= virtual.template.openStart && offset <= virtual.template.closeEnd) {
    return 'template';
  }
  for (const st of virtual.styles) {
    if (offset >= st.openStart && offset <= st.closeEnd) return 'style';
  }
  // Between blocks: if inside template inner area or script inner area already handled.
  return 'other';
}

module.exports = { parseSfc, buildVirtual, regionAt, findTagEnd };
