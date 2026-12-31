'use strict';

/**
 * 所见即所得正文编辑器：
 *   · 高亮在编辑区直接显示颜色，不再显示 ==…{类型}== 标记；
 *   · 保存 / 导出时仍还原为标准 Markdown 高亮语法，检索、卡片、导出完全兼容；
 *   · 回车、粘贴都按纯文本处理，保留换行；选区加色 / 清除不破坏光标。
 *
 * 用法：
 *   const ed = createRichEditor({ value, placeholder, onChange });
 *   pane.appendChild(ed.el);
 *   ed.getValue(); ed.setValue(text); ed.applyHighlight('人物'); ed.clearHighlight();
 */
function createRichEditor(opts) {
  const o = opts || {};
  const el = h('div', {
    class: 'rich-editor',
    contenteditable: 'true',
    spellcheck: 'false',
    'data-placeholder': o.placeholder || ''
  });

  const onChange = typeof o.onChange === 'function' ? o.onChange : () => {};

  /* ---------------- Markdown ⇄ DOM ---------------- */

  function buildNodes(text) {
    const frag = document.createDocumentFragment();
    const src = String(text == null ? '' : text);
    let last = 0;
    const re = hlRe();
    let m;
    while ((m = re.exec(src)) !== null) {
      if (m.index > last) frag.appendChild(document.createTextNode(src.slice(last, m.index)));
      const key = m[2] || '事实';
      const mark = document.createElement('mark');
      mark.className = 'mark ' + hlClassOf(key);
      mark.dataset.key = key;
      mark.textContent = m[1];
      frag.appendChild(mark);
      last = m.index + m[0].length;
    }
    if (last < src.length) frag.appendChild(document.createTextNode(src.slice(last)));
    return frag;
  }

  function serialize(node) {
    let out = '';
    for (const ch of node.childNodes) {
      if (ch.nodeType === Node.TEXT_NODE) {
        out += ch.nodeValue;
      } else if (ch.nodeName === 'MARK') {
        out += '==' + serialize(ch) + '{' + (ch.dataset.key || '事实') + '}==';
      } else if (ch.nodeName === 'BR') {
        out += '\n';
      } else if (ch.nodeName === 'DIV' || ch.nodeName === 'P') {
        if (out && !out.endsWith('\n')) out += '\n';
        out += serialize(ch);
      } else {
        out += serialize(ch);
      }
    }
    return out;
  }

  function setValue(text) {
    el.innerHTML = '';
    el.appendChild(buildNodes(text));
  }

  function getValue() { return serialize(el); }

  function emit() { onChange(getValue()); }

  setValue(o.value || '');

  /* ---------------- 选区 / 换行 / 粘贴 ---------------- */

  function insideEditor(node) {
    return node && (node === el || el.contains(node));
  }

  function currentRange() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (!insideEditor(range.commonAncestorContainer)) return null;
    return range;
  }

  /** 文本偏移（DOM 中的纯文本长度，不含 == / {类型} 标记） */
  function offsetOf(node, offset) {
    const r = document.createRange();
    r.selectNodeContents(el);
    r.setEnd(node, offset);
    return r.toString().length;
  }

  function pointAt(target) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let acc = 0;
    let node;
    while ((node = walker.nextNode())) {
      const len = node.nodeValue.length;
      if (target <= acc + len) return { node, offset: Math.max(0, target - acc) };
      acc += len;
    }
    return { node: el, offset: el.childNodes.length };
  }

  function selectOffsets(start, end) {
    const a = pointAt(start);
    const b = pointAt(end == null ? start : end);
    const r = document.createRange();
    r.setStart(a.node, a.offset);
    r.setEnd(b.node, b.offset);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function insertText(text) {
    const range = currentRange();
    if (!range) return false;
    range.deleteContents();
    const tn = document.createTextNode(text);
    range.insertNode(tn);
    range.setStartAfter(tn);
    range.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }

  el.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      insertText('\n');
    }
  });

  el.addEventListener('paste', e => {
    const cd = e.clipboardData || window.clipboardData;
    if (!cd) return;
    e.preventDefault();
    const text = String(cd.getData('text/plain') || '').replace(/\r\n?/g, '\n');
    insertText(text);
  });

  el.addEventListener('input', () => emit());

  /* ---------------- 高亮操作 ---------------- */

  /** 把编辑区压平成文本片段：普通文本 key=null，高亮文本带 key */
  function flattenRuns() {
    const runs = [];
    const walk = node => {
      for (const ch of node.childNodes) {
        if (ch.nodeType === Node.TEXT_NODE) {
          if (ch.nodeValue) runs.push({ text: ch.nodeValue, key: null });
        } else if (ch.nodeName === 'MARK') {
          if (ch.textContent) runs.push({ text: ch.textContent, key: ch.dataset.key || '事实' });
        } else if (ch.nodeName === 'BR') {
          runs.push({ text: '\n', key: null });
        } else {
          walk(ch);
        }
      }
    };
    walk(el);
    return runs;
  }

  /**
   * 对纯文本区间 [start, end) 设置 / 清除高亮，再整体重建编辑区。
   * 采用“片段重建”而不是在 DOM 里切割标记，避免残留空 <mark> 色块。
   */
  function setKeyOverRange(start, end, key) {
    const runs = flattenRuns();
    let acc = 0;
    let changed = false;
    const parts = [];
    for (const r of runs) {
      const a = acc;
      const b = acc + r.text.length;
      acc = b;
      const s = Math.max(start, a);
      const e = Math.min(end, b);
      if (s >= e) { parts.push(r); continue; }
      if (s > a) parts.push({ text: r.text.slice(0, s - a), key: r.key });
      if (r.key !== key) changed = true;
      parts.push({ text: r.text.slice(s - a, e - a), key });
      if (e < b) parts.push({ text: r.text.slice(e - a), key: r.key });
    }
    if (!changed) return false;

    const merged = [];
    for (const r of parts) {
      if (!r.text) continue;
      const last = merged[merged.length - 1];
      if (last && last.key === r.key) last.text += r.text;
      else merged.push({ text: r.text, key: r.key });
    }
    const md = merged.map(r => r.key ? `==${r.text}{${r.key}}==` : r.text).join('');
    const scroll = el.scrollTop;
    setValue(md);
    el.scrollTop = scroll;
    selectOffsets(start, end);
    emit();
    return true;
  }

  /** 给当前选区加高亮；替换选区内的旧颜色 */
  function applyHighlight(key) {
    const range = currentRange();
    if (!range || range.collapsed) return false;
    const start = offsetOf(range.startContainer, range.startOffset);
    const end = offsetOf(range.endContainer, range.endOffset);
    if (end <= start) return false;
    setKeyOverRange(start, end, key || '事实');
    return true;   // 选区有效；颜色未变也算成功（不弹错误提示）
  }

  /** 清除当前选区（或光标所在整段）高亮 */
  function clearHighlight() {
    const range = currentRange();
    if (!range) return false;
    let start, end;
    if (range.collapsed) {
      const caret = offsetOf(range.startContainer, range.startOffset);
      const runs = flattenRuns();
      let acc = 0;
      let hit = null;
      for (const r of runs) {
        const a = acc;
        const b = acc + r.text.length;
        if (caret > a && caret <= b) { hit = { a, b, key: r.key }; break; }
        acc = b;
      }
      if (!hit || !hit.key) return false;
      start = hit.a; end = hit.b;
    } else {
      start = offsetOf(range.startContainer, range.startOffset);
      end = offsetOf(range.endContainer, range.endOffset);
      if (end <= start) return false;
    }
    return setKeyOverRange(start, end, null);
  }

  function getSelectionText() {
    const range = currentRange();
    return range ? range.toString() : '';
  }

  /** 选中指定文本区间（供工具栏 / 测试使用；偏移不含 Markdown 标记） */
  function select(start, end) {
    el.focus();
    selectOffsets(start, end == null ? start : end);
  }

  function focus() { el.focus(); }

  return { el, setValue, getValue, applyHighlight, clearHighlight, getSelectionText, select, focus };
}

window.createRichEditor = createRichEditor;
