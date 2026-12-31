'use strict';

/* 视图注册表（需在所有视图脚本之前可用） */
var views = {};

/* ---------------- 基础工具 ---------------- */

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  return el;
}

function debounce(fn, ms) {
  let t = null;
  return function (...args) {
    clearTimeout(t);
    t = setTimeout(() => fn.apply(this, args), ms);
  };
}

async function api(channel, payload) {
  const r = await window.bridge.invoke(channel, payload);
  if (!r || !r.ok) throw new Error((r && r.error) || '未知错误');
  return r.data;
}

function toast(msg, type) {
  const root = document.getElementById('toast-root');
  const t = h('div', { class: 'toast' + (type === 'err' ? ' err' : '') }, msg);
  root.appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; }, 2600);
  setTimeout(() => t.remove(), 3000);
}

function fmtTime(s) {
  if (!s) return '—';
  return String(s).slice(0, 16);
}

/** 公历年份文本："1768" / "公元前 140"（负数年份视为公元前） */
function ceYearText(y) {
  const n = Number(y);
  if (y == null || y === '' || Number.isNaN(n)) return '';
  return n < 0 ? `公元前 ${Math.abs(n)}` : String(n);
}

/** 史料摘要的公历日期文本："1768 年 6 月 11 日" / "公元前 140 年" / "" */
function ceText(rec) {
  if (!rec || rec.ceYear == null) return '';
  let s = `${ceYearText(rec.ceYear)} 年`;
  if (rec.ceMonth != null) s += ` ${rec.ceMonth} 月`;
  if (rec.ceDay != null) s += ` ${rec.ceDay} 日`;
  return s;
}

/** 带纪年方式的日期标签："公历 1768 年 6 月 11 日" / "公元前 140 年" */
function ceLabel(rec) {
  if (!rec || rec.ceYear == null) return '';
  return rec.ceYear < 0 ? ceText(rec) : '公历 ' + ceText(rec);
}

/**
 * 换算提示框内容：换算结果 + 同名提示 + 「同时期纪年」。
 * r 为 nianhao:convert 的返回值。
 */
function renderConvHint(el, r) {
  el.innerHTML = '';
  el.className = 'conv-hint' + (r.warn ? ' warn' : '');
  el.appendChild(h('div', null, (r.display || r.warn || '暂无换算结果') + (r.alias ? '　' + r.alias : '')));

  const at = r.atYear || [];
  if (!at.length || r.ce == null) return;
  const box = h('div', { class: 'at-year' });
  box.appendChild(h('div', { class: 'ay-head' }, `同时期纪年（${ceYearText(r.ce)} 年）`));
  const order = [];
  const map = new Map();
  for (const x of at) {
    if (!map.has(x.group)) { map.set(x.group, []); order.push(x.group); }
    map.get(x.group).push(x);
  }
  const MAX = 14;
  let shown = 0;
  for (const g of order) {
    const cells = [];
    for (const x of map.get(g)) {
      if (shown >= MAX) break;
      shown++;
      const span = x.start === x.end || x.end == null ? String(x.start) : `${x.start}-${x.end}`;
      cells.push(`${x.name}${x.yearNum != null ? ' ' + x.yearNum : ''}（${span}）`);
    }
    if (cells.length) box.appendChild(h('div', { class: 'ay-g' },
      h('span', { class: 'ay-tag' }, g),
      h('span', { class: 'ay-names' }, cells.join('、'))));
  }
  if (at.length > MAX) box.appendChild(h('div', { class: 'ay-g' },
    h('span', { class: 'ay-tag' }, '…'),
    h('span', { class: 'ay-names' }, `其余 ${at.length - MAX} 条`)));
  el.appendChild(box);
}

function statusBadge(s) {
  return h('span', { class: 'badge st-' + (s || '未整理') }, s || '未整理');
}

/* ---------------- 弹窗 ---------------- */

const __modalStack = [];

function openModal({ title, body, actions, wide }) {
  const root = document.getElementById('modal-root');
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    const idx = __modalStack.indexOf(close);
    if (idx >= 0) __modalStack.splice(idx, 1);
    mask.remove();
  };
  const box = h('div', { class: 'modal' + (wide ? ' wide' : '') });
  if (title) box.appendChild(h('h2', null, title));
  const bodyWrap = h('div');
  if (body) bodyWrap.appendChild(typeof body === 'function' ? body(close) : body);
  box.appendChild(bodyWrap);
  const act = h('div', { class: 'modal-actions' });
  (actions || [{ label: '关闭' }]).forEach(a => {
    act.appendChild(h('button', {
      class: 'btn' + (a.primary ? ' primary' : '') + (a.danger ? ' danger' : ''),
      onclick: async () => {
        if (a.onClick) {
          const keep = await a.onClick(close);
          if (keep === false) return;
        }
        close();
      }
    }, a.label));
  });
  box.appendChild(act);
  const mask = h('div', { class: 'modal-mask', onclick: e => { if (e.target === mask) close(); } }, box);
  root.appendChild(mask);
  __modalStack.push(close);
  return close;
}

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (document.querySelector('.iv-mask')) return; // 图片预览器优先自行处理
  if (!__modalStack.length) return;
  const top = __modalStack[__modalStack.length - 1];
  if (typeof top === 'function') {
    e.preventDefault();
    top();
  }
});

/** 列表关键词安全高亮（纯 DOM 节点拼接，避免 XSS） */
function highlightKeywordNodes(text, keyword) {
  const s = String(text == null ? '' : text);
  const kw = String(keyword || '').trim();
  if (!kw || !s) return [document.createTextNode(s)];
  const tokens = Array.from(new Set(kw.split(/\s+/).filter(t => t.length >= 1)))
    .sort((a, b) => b.length - a.length)
    .slice(0, 6);
  if (!tokens.length) return [document.createTextNode(s)];
  const re = new RegExp('(' + tokens.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
  const parts = s.split(re);
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    if (i % 2 === 1) out.push(h('mark', { class: 'kw-hit' }, p));
    else out.push(document.createTextNode(p));
  }
  return out;
}

/** 挂载右下角「返回顶部」按钮（史料库、论据库共用） */
function mountToTop(container, viewEl, key) {
  const k = key || '_toTopScroll';
  if (window[k]) viewEl.removeEventListener('scroll', window[k]);
  const topBtn = h('button', {
    class: 'to-top', type: 'button', title: '返回顶部', 'aria-label': '返回顶部',
    html: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg>',
    onclick: () => viewEl.scrollTo({ top: 0, behavior: 'smooth' })
  });
  const onScroll = () => {
    if (!topBtn.isConnected) { viewEl.removeEventListener('scroll', onScroll); return; }
    topBtn.classList.toggle('show', viewEl.scrollTop > 120);
  };
  window[k] = onScroll;
  viewEl.addEventListener('scroll', onScroll, { passive: true });
  container.appendChild(topBtn);
  onScroll();
  return topBtn;
}

/** 详情页实时保存状态徽标 */
function createSaveBadge(initialState) {
  const el = h('span', { class: 'save-badge' });
  const nowHm = () => {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  const set = (st, detail) => {
    el.className = 'save-badge st-' + (st || 'saved');
    if (st === 'dirty') el.textContent = detail || '● 未保存';
    else if (st === 'saving') el.textContent = detail || '保存中…';
    else if (st === 'unsaved') el.textContent = detail || '○ 未入库';
    else if (st === 'error') el.textContent = detail || '！保存失败';
    else el.textContent = detail || ('✓ 已保存 ' + nowHm());
  };
  set(initialState || 'saved');
  return { el, set };
}

/** 公共字号缩放条（论据阅读 / 古籍阅读器 / 史料正文共用） */
function createFontZoomControl(targets, opts) {
  const o = opts || {};
  const min = o.min || 14;
  const max = o.max || 30;
  const def = o.defaultPx || 17;
  const settingKey = o.settingKey || 'bodyFontPx';
  const lbl = h('span', { class: 'body-font-lbl small' });
  let px = def;
  const list = () => (Array.isArray(targets) ? targets : [targets]).filter(Boolean);
  const apply = v => {
    px = Math.min(max, Math.max(min, Math.round(v)));
    list().forEach(t => { t.style.fontSize = px + 'px'; });
    lbl.textContent = px + ' px';
  };
  const set = v => {
    apply(v);
    api('settings:set', { [settingKey]: px }).catch(() => {});
  };
  apply(Number(o.initialPx) || def);
  const bar = h('div', { class: 'row body-font-bar' },
    h('span', { class: 'small muted' }, o.label || '字号'),
    h('button', { class: 'btn small', type: 'button', title: '缩小字号', onclick: () => set(px - 1) }, 'A−'),
    lbl,
    h('button', { class: 'btn small', type: 'button', title: '放大字号', onclick: () => set(px + 1) }, 'A＋'),
    h('button', { class: 'btn small', type: 'button', title: '恢复默认字号', onclick: () => set(def) }, '复位'));
  return { bar, apply, set, getPx: () => px };
}

function confirmModal(title, text, onOk) {
  openModal({
    title,
    body: h('p', { style: 'line-height:1.8' }, text),
    actions: [
      { label: '取消' },
      { label: '确定', primary: true, onClick: onOk }
    ]
  });
}

/* ---------------- 图片预览（缩放 / 平移） ---------------- */

function openImageViewer(src, title) {
  const root = document.getElementById('modal-root');
  let scale = 1, tx = 0, ty = 0;
  let dragging = false, sx = 0, sy = 0;

  const img = h('img', { class: 'iv-img', src, alt: title || '', draggable: 'false' });
  const stage = h('div', { class: 'iv-stage' });
  stage.appendChild(img);
  const pct = h('span', { class: 'iv-pct' }, '100%');

  const apply = () => {
    img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    pct.textContent = Math.round(scale * 100) + '%';
  };
  const clamp = v => Math.min(10, Math.max(0.1, v));
  const zoomAt = (factor, cx, cy) => {
    const rect = stage.getBoundingClientRect();
    const px = (cx - rect.left - rect.width / 2 - tx) / scale;
    const py = (cy - rect.top - rect.height / 2 - ty) / scale;
    const ns = clamp(scale * factor);
    tx = cx - rect.left - rect.width / 2 - px * ns;
    ty = cy - rect.top - rect.height / 2 - py * ns;
    scale = ns;
    apply();
  };
  const zoomCenter = factor => {
    const r = stage.getBoundingClientRect();
    zoomAt(factor, r.left + r.width / 2, r.top + r.height / 2);
  };
  const reset = () => { scale = 1; tx = 0; ty = 0; apply(); };

  const btn = (label, fn, tip) => h('button', { class: 'btn small iv-btn', title: tip || '', onclick: fn }, label);

  const bar = h('div', { class: 'iv-bar' },
    btn('－', () => zoomCenter(1 / 1.25), '缩小（Ctrl+滚轮）'),
    pct,
    btn('＋', () => zoomCenter(1.25), '放大（Ctrl+滚轮）'),
    btn('重置', reset, '恢复 100%'),
    h('span', { class: 'iv-title' }, title || ''),
    h('span', { style: 'flex:1' }),
    h('span', { class: 'iv-hint' }, '滚轮缩放 · 拖拽平移 · 双击复位 · Esc 关闭'),
    btn('✕ 关闭', close));

  function close() {
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    mask.remove();
  }

  stage.addEventListener('wheel', e => {
    e.preventDefault();
    zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX, e.clientY);
  }, { passive: false });

  const onMove = e => {
    if (!dragging) return;
    tx = e.clientX - sx; ty = e.clientY - sy;
    apply();
  };
  const onUp = () => { dragging = false; stage.classList.remove('grabbing'); };
  stage.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    dragging = true; sx = e.clientX - tx; sy = e.clientY - ty;
    stage.classList.add('grabbing');
    e.preventDefault();
  });
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);

  stage.addEventListener('dblclick', reset);

  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomCenter(1.25); }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomCenter(1 / 1.25); }
    else if (e.key === '0') { e.preventDefault(); reset(); }
  }
  document.addEventListener('keydown', onKey, true);

  const mask = h('div', { class: 'iv-mask', onclick: e => { if (e.target === mask) close(); } },
    h('div', { class: 'iv-box' }, bar, stage));
  root.appendChild(mask);
  apply();
  return close;
}

/* ---------------- 高亮 / Markdown 预览 ---------------- */

const HL_KEYS = ['事实', '制度', '人物', '地名', '存疑'];

/** 高亮类型 → CSS class（保留中文，仅剔除会破坏 class 属性的字符） */
function hlClassOf(k) {
  const s = String(k || '事实').replace(/[^一-龥A-Za-z0-9_-]/g, '');
  return 'hl hl-' + (s || '事实');
}

/**
 * 高亮标记 ==词{类型}== 的匹配式。
 * · 内容允许跨行 —— 史料 OCR 正文常带硬换行，排除 \n 会导致跨行选区高亮失效；
 * · 内容允许单个 `=`，但不允许再出现 `==`（用 (?!==) 负向断言），
 *   这样正文里的 `A=B` 能正常高亮，同时 `======` 这类分隔线不会被误判成高亮。
 */
const HL_RE = /==((?:(?!==)[\s\S])+?)(?:\{([^}]+)\})?==/g;

/** 取一个独立的匹配式（不共享 lastIndex），供 exec 循环使用 */
function hlRe() { return new RegExp(HL_RE.source, 'g'); }

function highlightToHtml(text) {
  const e = esc(text);
  return e.replace(hlRe(), (m, t, key) => {
    const k = key || '事实';
    // 跨行高亮：先把标记内部的换行转成 <br>，否则后续按行渲染会把一个标记拆进不同段落
    const inner = t.replace(/\r?\n/g, '<br>');
    return `<mark class="mark ${hlClassOf(k)}" title="${esc(k)}">${inner}</mark>`;
  });
}

/**
 * 极简 Markdown 渲染（标题/粗体/斜体/列表/引用/代码/表格/图片）
 * 单个换行＝换行（与编辑器所见一致，不额外撑大行距），空行＝段落分隔；
 * 高亮 ==…=={类型} 在此着色；表格按 GFM 语法（| 表头 | + |---| 分隔行）。
 */
function mdPreview(text) {
  const safeSrc = v => {
    const s = String(v || '').trim();
    if (/^(attachment:|original:|data:image\/)/i.test(s)) return s;
    return '';
  };
  const imgTag = (alt, src, cls) => {
    const u = safeSrc(src);
    if (!u) return esc(alt || '');
    return `<img class="md-img${cls ? ' ' + cls : ''}" src="${esc(u)}" alt="${esc(alt || '')}" loading="lazy" decoding="async">`;
  };
  const inline = t => t
    .replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (m, alt, src) => imgTag(alt, src))
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');

  const splitRow = line => {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    const cells = [];
    let cur = '';
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
      if (s[i] === '|') { cells.push(cur.trim()); cur = ''; }
      else cur += s[i];
    }
    cells.push(cur.trim());
    return cells;
  };
  const isSep = line => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(String(line || ''));
  const alignOf = c => {
    const v = String(c || '').trim();
    const l = v.startsWith(':');
    const r = v.endsWith(':');
    return l && r ? 'center' : (r ? 'right' : (l ? 'left' : ''));
  };
  const tableHtml = (header, sep, rows) => {
    const aligns = sep.map(alignOf);
    const cell = (tag, text, i) => {
      const a = aligns[i] ? ` style="text-align:${aligns[i]}"` : '';
      return `<${tag}${a}>${inline(text)}</${tag}>`;
    };
    const head = header.map((h, i) => cell('th', h, i)).join('');
    const body = rows.map(r => {
      const tds = [];
      for (let i = 0; i < header.length; i++) tds.push(cell('td', r[i] == null ? '' : r[i], i));
      return `<tr>${tds.join('')}</tr>`;
    }).join('');
    return `<div class="md-table-wrap"><table class="md-table"><thead><tr>${head}</tr></thead>` +
      (body ? `<tbody>${body}</tbody>` : '') + '</table></div>';
  };

  const s = highlightToHtml(text);
  const lines = s.split('\n');
  const out = [];
  let inList = null;
  let para = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${para.join('<br>')}</p>`); para = []; } };
  const flushList = () => { if (inList) { out.push(`</${inList}>`); inList = null; } };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    let m;

    // GFM 表格：当前行有 |，下一行是 |---|---|
    if (line.includes('|') && i + 1 < lines.length && isSep(lines[i + 1])) {
      flushPara(); flushList();
      const header = splitRow(line);
      const sep = splitRow(lines[i + 1]);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      i--;
      out.push(tableHtml(header, sep, rows));
      continue;
    }

    // 独占一行的图片 → 图 + 图注（Typora 风格；下一行若为“图1 …”则直接作图注）
    if ((m = line.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*$/))) {
      flushPara(); flushList();
      let cap = '';
      const next = i + 1 < lines.length ? lines[i + 1].trim() : '';
      if (next && /^(图|表|Fig\.?|Table)\s*\d/i.test(next)) { cap = next; i++; }
      else if (m[1] && !/^图\s*\d+$/i.test(m[1])) cap = m[1];
      out.push(`<figure class="md-figure">${imgTag(m[1], m[2])}` +
        (cap ? `<figcaption>${inline(cap)}</figcaption>` : '') + '</figure>');
      continue;
    }

    // 页码标记
    if (/^〔第\s*\d+\s*页〕$/.test(line)) {
      flushPara(); flushList();
      out.push(`<div class="ev-page-mark">${line}</div>`);
      continue;
    }

    if ((m = line.match(/^(#{1,4})\s+(.*)$/))) {
      flushPara(); flushList();
      out.push(`<h${m[1].length + 2}>${inline(m[2])}</h${m[1].length + 2}>`);
      continue;
    }
    if ((m = line.match(/^\s*[-*]\s+(.*)$/))) {
      flushPara();
      if (inList !== 'ul') { flushList(); out.push('<ul>'); inList = 'ul'; }
      out.push(`<li>${inline(m[1])}</li>`); continue;
    }
    if ((m = line.match(/^\s*\d+[.、]\s+(.*)$/))) {
      flushPara();
      if (inList !== 'ol') { flushList(); out.push('<ol>'); inList = 'ol'; }
      out.push(`<li>${inline(m[1])}</li>`); continue;
    }
    if ((m = line.match(/^&gt;\s?(.*)$/))) { flushPara(); flushList(); out.push(`<blockquote>${inline(m[1])}</blockquote>`); continue; }
    if (!line.trim()) { flushPara(); flushList(); continue; }
    flushList();
    para.push(inline(line));
  }
  flushPara();
  flushList();
  return out.join('\n');
}

// 预览中的图片：点击放大（用已有图片查看器，支持缩放 / 拖拽）
document.addEventListener('click', e => {
  const img = e.target && e.target.closest ? e.target.closest('img.md-img') : null;
  if (!img) return;
  e.preventDefault();
  openImageViewer(img.getAttribute('src'), img.getAttribute('alt') || '');
});

/** 判断选区是否已被 ==...== 包裹（支持跨行高亮） */
function findMarkers(text, start, end) {
  const re = hlRe();
  let m;
  while ((m = re.exec(text))) {
    if (start > m.index && end < m.index + m[0].length) {
      return { index: m.index, length: m[0].length, inner: m[1], key: m[2] || '事实' };
    }
  }
  return null;
}

/** 在光标处切换高亮标记，返回新的文本与光标位置 */
function toggleHighlight(text, start, end, key) {
  if (start === end) return null;
  const found = findMarkers(text, start, end);
  if (found) {
    if (found.key === key) {
      // 取消高亮
      return { text: text.slice(0, found.index) + found.inner + text.slice(found.index + found.length), start: found.index, end: found.index + found.inner.length };
    }
    // 换色
    const neu = `==${found.inner}{${key}}==`;
    return { text: text.slice(0, found.index) + neu + text.slice(found.index + found.length), start: found.index, end: found.index + neu.length };
  }
  const sel = text.slice(start, end);
  if (sel.includes('==')) return null;
  const neu = `==${sel}{${key}}==`;
  return { text: text.slice(0, start) + neu + text.slice(end), start, end: start + neu.length };
}

/** 清除选区内的高亮标记（支持跨行高亮） */
function clearHighlight(text, start, end) {
  const re = hlRe();
  let m;
  const hits = [];
  while ((m = re.exec(text))) {
    if (start < m.index + m[0].length && end > m.index) hits.push({ index: m.index, length: m[0].length, inner: m[1] });
  }
  if (!hits.length) return null;
  let out = text;
  let newEnd = end;
  for (const hit of hits.slice().reverse()) {   // 从后往前替换，避免索引偏移
    out = out.slice(0, hit.index) + hit.inner + out.slice(hit.index + hit.length);
    newEnd -= (hit.length - hit.inner.length);
  }
  return { text: out, start, end: Math.max(start, newEnd) };
}
