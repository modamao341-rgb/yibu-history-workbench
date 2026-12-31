'use strict';

/**
 * OCR 精校：左侧原件（PDF 页 / 图片）带识别框，右侧逐行校对。
 *  · 点左侧框 → 右侧对应行高亮并滚动到位；点右侧行 → 左侧框高亮并滚到视野中央
 *  · 翻页时两侧同步（支持点击页码直达、PageUp/Down、Alt+←/→）；左右分栏可拖拽调宽
 *  · 合并/删除/添加行/改排版仅局部重绘识别框与行列表，不重画 PDF，支持撤销/重做
 *  · 低置信度行自动标示并可一键循环定位；识别框支持「全部 / 仅当前行 / 隐藏」切换
 *  · 编辑自动保存（1.2 秒防抖），保存时回写史料正文（〔第 N 页〕分页）
 */
const LOW_CONF_THRESH = 0.85;

/** MinerU 语义块类型标签与色系映射 */
const BLOCK_TYPE_META = {
  doc_title: { label: '标题', cls: 'bt-title' },
  paragraph_title: { label: '小标题', cls: 'bt-title' },
  text: { label: '正文', cls: 'bt-text' },
  table: { label: '表格', cls: 'bt-table' },
  image: { label: '插图', cls: 'bt-image' },
  chart: { label: '图表', cls: 'bt-image' },
  equation: { label: '公式', cls: 'bt-eq' },
  code: { label: '代码', cls: 'bt-code' },
  page_footnote: { label: '脚注', cls: 'bt-note' },
  ref_text: { label: '参考', cls: 'bt-ref' },
  list: { label: '列表', cls: 'bt-list' },
  index: { label: '目录', cls: 'bt-list' },
  aside_text: { label: '边栏', cls: 'bt-aux' },
  header: { label: '页眉', cls: 'bt-aux' },
  footer: { label: '页脚', cls: 'bt-aux' },
  page_number: { label: '页码', cls: 'bt-aux' }
};

function engineDisplayLabel(engine) {
  const e = String(engine || '');
  if (/^mineru-basic/i.test(e)) return 'MinerU 基础档';
  if (/^mineru-standard/i.test(e)) return 'MinerU 标准档';
  if (/^mineru/i.test(e)) return 'MinerU';
  return '';
}

views.proof = {
  id: null,
  doc: null,
  cur: 0,
  zoom: 1,
  pdf: null,
  token: 0,
  dirty: false,
  ui: null,
  pageDims: null,
  boxMode: 'all',        // all | active | none
  activeIdx: -1,
  lowConfCursor: -1,
  history: { undo: [], redo: [] },
  _splitCleanup: null,

  async render(el, ctx) {
    views.proof.unmount();
    const id = ctx.id;
    views.proof.id = id;
    views.proof.cur = 0;
    views.proof.zoom = 1;
    views.proof.pdf = null;
    views.proof.dirty = false;
    views.proof.pageDims = null;
    views.proof.boxMode = 'all';
    views.proof.activeIdx = -1;
    views.proof.lowConfCursor = -1;
    views.proof.history = { undo: [], redo: [] };
    let doc;
    try {
      doc = await api('ocr:get', id);
    } catch (e) {
      el.appendChild(h('div', { class: 'card' }, h('p', { class: 'muted' }, '读取 OCR 数据失败：' + e.message)));
      return;
    }
    views.proof.doc = doc;
    if (!doc.originalFile) {
      el.appendChild(h('div', { class: 'card' }, h('p', { class: 'muted' }, '这条记录没有关联的原始 PDF / 图片，无法进入精校。')));
      return;
    }
    if (!doc.pages.length) {
      el.appendChild(h('div', { class: 'card' }, h('p', { class: 'muted' }, '没有可精校的页数据。')));
      return;
    }

    const total = doc.pages.length;
    const isEvidence = doc.kind === 'evidence';
    const isBlockMode = views.proof.isBlockMode();
    const engLbl = engineDisplayLabel(doc.engine);
    const saveBadge = createSaveBadge('saved');
    const titleEl = h('div', { class: 'proof-title' },
      doc.title || (isEvidence ? '未命名文献' : '未命名史料'),
      h('span', { class: 'small muted', style: 'margin-left:10px' },
        `${engLbl ? engLbl + ' 精校' : 'OCR 精校'} · ${total} 页`),
      engLbl ? h('span', { class: 'badge mineru-tag' }, isBlockMode ? '版面分块' : engLbl) : null,
      ' ', saveBadge.el);

    /* 页码与直达跳转 */
    const pageNav = h('span', { class: 'proof-pageno small', title: '点击输入页码直达（支持 PageUp / PageDown 翻页）' });
    const pageJumpInp = h('input', {
      type: 'number', min: 1, max: total, class: 'proof-page-inp', style: 'display:none',
      title: '输入页码后回车跳转'
    });
    const commitJump = apply => {
      pageJumpInp.style.display = 'none';
      pageNav.style.display = '';
      if (!apply) return;
      const num = parseInt(pageJumpInp.value, 10);
      if (Number.isFinite(num) && num >= 1 && num <= total) views.proof.go(num - 1);
    };
    pageNav.addEventListener('click', () => {
      if (total <= 1) return;
      pageJumpInp.value = String(views.proof.cur + 1);
      pageNav.style.display = 'none';
      pageJumpInp.style.display = '';
      pageJumpInp.focus();
      pageJumpInp.select();
    });
    pageJumpInp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); commitJump(true); }
      else if (e.key === 'Escape') { e.preventDefault(); commitJump(false); }
    });
    pageJumpInp.addEventListener('blur', () => commitJump(true));

    const pagePrev = h('button', { class: 'btn small', title: '上一页（PageUp / Alt+←）', onclick: () => views.proof.go(views.proof.cur - 1) }, '‹');
    const pageNext = h('button', { class: 'btn small', title: '下一页（PageDown / Alt+→）', onclick: () => views.proof.go(views.proof.cur + 1) }, '›');
    const layoutSel = h('select', { title: '阅读顺序' },
      [['auto', '自动排版'], ['horizontal', '横排'], ['vertical', '竖排（不分栏）'], ['bands', '上下栏（竖排）']]
        .map(([v, t]) => h('option', { value: v, selected: doc.layout === v }, t)));
    layoutSel.addEventListener('change', () => views.proof.setLayout(layoutSel.value));

    /* 识别框显隐切换 */
    const boxLabels = { all: '框:全部', active: '框:当前', none: '框:隐藏' };
    const boxOrder = ['all', 'active', 'none'];
    const boxToggleBtn = h('button', {
      class: 'btn small', title: '切换左侧识别框显示方式（全部 / 仅当前行 / 隐藏）',
      onclick: () => {
        const next = boxOrder[(boxOrder.indexOf(views.proof.boxMode) + 1) % boxOrder.length];
        views.proof.boxMode = next;
        boxToggleBtn.textContent = boxLabels[next];
        boxToggleBtn.classList.toggle('active-opt', next !== 'all');
        views.proof.applyBoxMode();
      }
    }, boxLabels.all);

    /* 低置信度定位按钮 */
    const lowConfBtn = h('button', {
      class: 'btn small', style: 'display:none',
      title: '循环跳转到本页低置信度识别行，优先人工核对',
      onclick: () => views.proof.jumpNextLowConf()
    }, '');

    /* 撤销 / 重做 */
    const undoBtn = h('button', {
      class: 'btn small', disabled: true, title: '撤销行操作（Ctrl+Z）',
      onclick: () => views.proof.undo()
    }, '↶');
    const redoBtn = h('button', {
      class: 'btn small', disabled: true, title: '重做行操作（Ctrl+Y）',
      onclick: () => views.proof.redo()
    }, '↷');

    const zoomLbl = h('span', { class: 'small muted', style: 'min-width:44px;text-align:center' }, '100%');
    const applyZoom = (z) => {
      views.proof.zoom = Math.min(3, Math.max(0.4, z));
      zoomLbl.textContent = Math.round(views.proof.zoom * 100) + '%';
      if (views.proof.ui && views.proof.ui.pageWrap) views.proof.ui.pageWrap.style.width = (views.proof.zoom * 100) + '%';
    };
    const zoomOut = h('button', { class: 'btn small', title: '缩小', onclick: () => applyZoom(views.proof.zoom - 0.15) }, '－');
    const zoomIn = h('button', { class: 'btn small', title: '放大', onclick: () => applyZoom(views.proof.zoom + 0.15) }, '＋');
    const zoomFit = h('button', { class: 'btn small', title: '适合宽度', onclick: () => { applyZoom(1); if (views.proof.ui) { views.proof.ui.left.scrollLeft = 0; } } }, '适合宽度');

    const saveBtn = h('button', { class: 'btn small', title: '保存（Ctrl+S）', onclick: () => views.proof.save(false) }, '保存');
    const doneBtn = h('button', { class: 'btn small primary', onclick: async () => {
      await views.proof.save(true);
      App.go((isEvidence ? '#/evidence/' : '#/source/') + id);
    } }, '完成精校');

    const head = h('div', { class: 'proof-head' },
      titleEl,
      h('div', { class: 'row proof-tools' },
        h('span', { class: 'small muted' }, '排版'), layoutSel,
        boxToggleBtn,
        lowConfBtn,
        undoBtn, redoBtn,
        h('span', { style: 'width:4px' }),
        pagePrev, pageNav, pageJumpInp, pageNext,
        h('span', { class: 'small muted' }, '缩放'), zoomOut, zoomLbl, zoomIn, zoomFit,
        h('span', { style: 'flex:1' }),
        saveBtn, doneBtn));

    const left = h('div', { class: 'proof-left' });
    const pageWrap = h('div', { class: 'proof-page' });
    left.appendChild(pageWrap);
    const splitter = h('div', { class: 'proof-splitter', title: '左右拖拽调节图/文栏宽度（双击恢复默认）' });
    const rightMeta = h('div', { class: 'proof-right-head small muted' });
    const rightList = h('div', { class: 'proof-lines' });
    const right = h('div', { class: 'proof-right' }, rightMeta, rightList);
    const bodyGrid = h('div', { class: 'proof-body' }, left, splitter, right);

    /* 左右栏宽度拖拽 + 记忆 */
    const setSplit = pct => {
      const clamped = Math.min(75, Math.max(30, pct));
      bodyGrid.style.setProperty('--proof-left', clamped.toFixed(1) + '%');
      try { localStorage.setItem('hist-proof-split', clamped.toFixed(1)); } catch (e) { /* ignore */ }
    };
    try {
      const savedSplit = parseFloat(localStorage.getItem('hist-proof-split') || '');
      if (Number.isFinite(savedSplit)) setSplit(savedSplit);
    } catch (e) { /* ignore */ }

    let splitting = false;
    const onSplitMove = e => {
      if (!splitting) return;
      const rect = bodyGrid.getBoundingClientRect();
      if (rect.width <= 0) return;
      setSplit(((e.clientX - rect.left) / rect.width) * 100);
    };
    const onSplitUp = () => {
      if (!splitting) return;
      splitting = false;
      splitter.classList.remove('dragging');
      document.body.style.cursor = '';
    };
    splitter.addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      splitting = true;
      splitter.classList.add('dragging');
      document.body.style.cursor = 'col-resize';
      e.preventDefault();
    });
    splitter.addEventListener('dblclick', () => setSplit(58));
    window.addEventListener('mousemove', onSplitMove);
    window.addEventListener('mouseup', onSplitUp);
    views.proof._splitCleanup = () => {
      window.removeEventListener('mousemove', onSplitMove);
      window.removeEventListener('mouseup', onSplitUp);
      document.body.style.cursor = '';
    };

    views.proof.ui = {
      left, pageWrap, rightList, rightMeta, pageNav, layoutSel,
      undoBtn, redoBtn, lowConfBtn, saveBadge
    };

    el.appendChild(h('div', { class: 'proof-wrap' }, head, bodyGrid));

    // 左栏 Ctrl + 滚轮缩放
    left.addEventListener('wheel', e => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      applyZoom(views.proof.zoom + (e.deltaY < 0 ? 0.1 : -0.1));
    }, { passive: false });

    applyZoom(1);
    await views.proof.loadPage(0);
  },

  applyBoxMode() {
    const ui = views.proof.ui;
    if (!ui || !ui.pageWrap) return;
    ui.pageWrap.classList.toggle('boxes-hidden', views.proof.boxMode === 'none');
    ui.pageWrap.classList.toggle('boxes-active-only', views.proof.boxMode === 'active');
  },

  syncHistoryBtns() {
    const ui = views.proof.ui;
    if (!ui) return;
    if (ui.undoBtn) ui.undoBtn.disabled = views.proof.history.undo.length === 0;
    if (ui.redoBtn) ui.redoBtn.disabled = views.proof.history.redo.length === 0;
  },

  isBlockMode() {
    const d = views.proof.doc;
    if (!d) return false;
    if (/^mineru/i.test(String(d.engine || ''))) return true;
    return (d.pages || []).some(p => (p.boxes || []).some(b => b && b.blockType));
  },

  snapshotPage() {
    const page = views.proof.doc && views.proof.doc.pages[views.proof.cur];
    if (!page) return null;
    return {
      layout: page.layout || views.proof.doc.layout,
      text: page.text || '',
      boxes: (page.boxes || []).map(b => {
        const it = {
          text: b.text || '',
          score: b.score || 0,
          box: Array.isArray(b.box) ? b.box.slice() : null
        };
        if (b.blockType) it.blockType = b.blockType;
        return it;
      })
    };
  },

  pushUndo() {
    const snap = views.proof.snapshotPage();
    if (!snap) return;
    views.proof.history.undo.push(snap);
    if (views.proof.history.undo.length > 30) views.proof.history.undo.shift();
    views.proof.history.redo = [];
    views.proof.syncHistoryBtns();
  },

  applySnapshot(snap) {
    const page = views.proof.doc && views.proof.doc.pages[views.proof.cur];
    if (!page || !snap) return;
    page.layout = snap.layout;
    page.text = snap.text;
    page.boxes = snap.boxes.map(b => {
      const it = {
        text: b.text || '',
        score: b.score || 0,
        box: Array.isArray(b.box) ? b.box.slice() : null
      };
      if (b.blockType) it.blockType = b.blockType;
      return it;
    });
    views.proof.markDirty();
    views.proof.refreshPageView(Math.min(views.proof.activeIdx, page.boxes.length - 1));
  },

  undo() {
    if (!views.proof.history.undo.length) return;
    const curSnap = views.proof.snapshotPage();
    const prev = views.proof.history.undo.pop();
    if (curSnap) views.proof.history.redo.push(curSnap);
    views.proof.applySnapshot(prev);
    views.proof.syncHistoryBtns();
    toast('已撤销');
  },

  redo() {
    if (!views.proof.history.redo.length) return;
    const curSnap = views.proof.snapshotPage();
    const next = views.proof.history.redo.pop();
    if (curSnap) views.proof.history.undo.push(curSnap);
    views.proof.applySnapshot(next);
    views.proof.syncHistoryBtns();
    toast('已重做');
  },

  isLowConf(b) {
    return b && typeof b.score === 'number' && b.score > 0 && b.score < LOW_CONF_THRESH;
  },

  lowConfIndices() {
    const page = views.proof.doc && views.proof.doc.pages[views.proof.cur];
    if (!page || !page.boxes) return [];
    const out = [];
    page.boxes.forEach((b, i) => { if (views.proof.isLowConf(b)) out.push(i); });
    return out;
  },

  jumpNextLowConf() {
    const list = views.proof.lowConfIndices();
    if (!list.length) return;
    views.proof.lowConfCursor = (views.proof.lowConfCursor + 1) % list.length;
    const idx = list[views.proof.lowConfCursor];
    views.proof.activate(idx, 'box');
    views.proof.activate(idx, 'line');
  },

  /** 仅刷新当前页的识别框叠加层 + 右侧行列表（不重新渲染 PDF Canvas，零闪烁） */
  refreshPageView(focusIdx) {
    const ui = views.proof.ui;
    const d = views.proof.doc;
    if (!ui || !d) return;
    const page = d.pages[views.proof.cur];
    const rightScroll = ui.rightList.scrollTop;
    const lowCount = views.proof.lowConfIndices().length;
    const isBlk = views.proof.isBlockMode();
    ui.rightMeta.textContent = page.boxes && page.boxes.length
      ? (isBlk
          ? `第 ${views.proof.cur + 1} 页 · 识别 ${page.boxes.length} 块（点击左侧框或本块双向定位；块内回车可换行）`
          : `第 ${views.proof.cur + 1} 页 · 识别 ${page.boxes.length} 行` +
            (lowCount ? `（含 ${lowCount} 行低置信度，建议优先核对）` : '（点击左侧框或本行可双向定位）'))
      : `第 ${views.proof.cur + 1} 页 · 无识别框，可直接编辑整页文字`;
    if (ui.lowConfBtn) {
      ui.lowConfBtn.style.display = lowCount ? '' : 'none';
      ui.lowConfBtn.textContent = `疑点 (${lowCount})`;
    }
    views.proof.renderOverlays();
    views.proof.renderLines();
    ui.rightList.scrollTop = rightScroll;
    if (focusIdx != null && focusIdx >= 0 && page.boxes && focusIdx < page.boxes.length) {
      views.proof.activate(focusIdx, 'none');
    }
  },

  /** 仅更新左侧识别框叠加层（保留底图 canvas / img） */
  renderOverlays() {
    const ui = views.proof.ui;
    const d = views.proof.doc;
    const dims = views.proof.pageDims;
    if (!ui || !d || !dims) return;
    const page = d.pages[views.proof.cur];
    ui.pageWrap.querySelectorAll('.ocr-box').forEach(x => x.remove());
    const boxes = page.boxes || [];
    boxes.forEach((b, i) => {
      if (!b.box || b.box.length !== 4) return;
      const low = views.proof.isLowConf(b);
      const meta = b.blockType ? BLOCK_TYPE_META[b.blockType] : null;
      const ov = h('div', {
        class: 'ocr-box' + (low ? ' low-conf' : '') + (meta ? ' ' + meta.cls : ''), dataset: { i },
        title: (meta ? `[${meta.label}] ` : '') + (b.text || '') + (low ? `（置信度 ${Math.round(b.score * 100)}%）` : ''),
        style: `left:${(b.box[0] / dims.w * 100).toFixed(3)}%;top:${(b.box[1] / dims.h * 100).toFixed(3)}%;` +
          `width:${(b.box[2] / dims.w * 100).toFixed(3)}%;height:${(b.box[3] / dims.h * 100).toFixed(3)}%`
      }, h('span', { class: 'ocr-box-no' }, String(i + 1)));
      ov.addEventListener('click', () => views.proof.activate(i, 'box'));
      ui.pageWrap.appendChild(ov);
    });
    views.proof.applyBoxMode();
  },

  /** 载入并渲染当前页（仅翻页 / 首次加载时重绘底图媒体） */
  async loadPage(n, keepScroll) {
    const d = views.proof.doc;
    const ui = views.proof.ui;
    if (!d || !ui) return;
    const total = d.pages.length;
    n = Math.max(0, Math.min(total - 1, n));
    const pageChanged = n !== views.proof.cur || !views.proof.pageDims;
    const lastScroll = keepScroll ? { top: ui.left.scrollTop, left: ui.left.scrollLeft } : null;
    views.proof.cur = n;
    if (pageChanged) {
      views.proof.history = { undo: [], redo: [] };
      views.proof.lowConfCursor = -1;
      views.proof.activeIdx = -1;
      views.proof.syncHistoryBtns();
    }
    const page = d.pages[n];
    const token = ++views.proof.token;

    ui.pageNav.textContent = `第 ${n + 1} / ${total} 页`;

    const file = d.originalFile;
    const url = originalUrl(d.id, file);
    const isPdf = /\.pdf$/i.test(file);

    let media;
    try {
      if (isPdf) {
        if (!views.proof.pdf) views.proof.pdf = await PdfDoc.load(url);
        media = await PdfDoc.renderPage(views.proof.pdf, n + 1, 1600);
      } else {
        const img = await PdfDoc.loadImage(url);
        media = img;
      }
    } catch (e) {
      ui.pageWrap.innerHTML = '';
      ui.pageWrap.appendChild(h('div', { class: 'empty' }, '原件加载失败：' + e.message));
      return;
    }
    if (token !== views.proof.token) return;

    const ocrW = page.width || (media.tagName === 'CANVAS' ? media.width : media.naturalWidth);
    const ocrH = page.height || (media.tagName === 'CANVAS' ? media.height : media.naturalHeight);
    views.proof.pageDims = { w: ocrW, h: ocrH };

    media.classList.add('proof-media');
    ui.pageWrap.querySelectorAll('canvas').forEach(c => PdfDoc.releaseCanvas(c));
    ui.pageWrap.innerHTML = '';
    ui.pageWrap.appendChild(media);
    ui.pageWrap.style.width = (views.proof.zoom * 100) + '%';

    ui.left.scrollTop = lastScroll ? lastScroll.top : 0;
    ui.left.scrollLeft = lastScroll ? lastScroll.left : 0;
    views.proof.refreshPageView();
  },

  /** 右栏：当前页逐行编辑器 */
  renderLines() {
    const ui = views.proof.ui;
    const page = views.proof.doc.pages[views.proof.cur];
    ui.rightList.innerHTML = '';
    const boxes = page.boxes || [];

    if (!boxes.length) {
      const ta = h('textarea', { class: 'proof-page-text', rows: 18, placeholder: '本页没有识别到文字，可直接录入…' });
      ta.value = page.text || '';
      ta.addEventListener('input', () => {
        page.text = ta.value;
        views.proof.markDirty();
      });
      ui.rightList.appendChild(ta);
      return;
    }

    const isBlk = views.proof.isBlockMode();
    boxes.forEach((b, i) => {
      const low = views.proof.isLowConf(b);
      const meta = b.blockType ? BLOCK_TYPE_META[b.blockType] : null;
      const allowMultiline = isBlk || !!b.blockType || (b.text || '').includes('\n');
      const txt = h('div', {
        class: 'pl-text' + (b.blockType === 'table' || b.blockType === 'code' || b.blockType === 'equation' ? ' pl-mono' : ''),
        contenteditable: 'true', spellcheck: 'false',
        dataset: { i }
      });
      txt.textContent = b.text || '';
      txt.addEventListener('input', () => {
        b.text = txt.textContent;
        views.proof.markDirty();
        const ov = ui.pageWrap.querySelector(`.ocr-box[data-i="${i}"]`);
        if (ov) ov.title = (meta ? `[${meta.label}] ` : '') + b.text;
      });
      txt.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (allowMultiline) {
            document.execCommand('insertText', false, '\n');
          }
        }
      });
      txt.addEventListener('paste', e => {
        const plain = e.clipboardData && e.clipboardData.getData('text/plain');
        if (plain != null) {
          e.preventDefault();
          document.execCommand('insertText', false, allowMultiline ? plain.replace(/\r\n?/g, '\n') : plain.replace(/\r?\n/g, ' '));
        }
      });
      txt.addEventListener('focus', () => views.proof.activate(i, 'line'));
      txt.addEventListener('click', () => views.proof.activate(i, 'line'));

      // 插图/图表块：附带可点击放大的缩略图，核对版面裁剪效果更直观
      let imgThumb = null;
      const imgMatch = /!\[([^\]]*)\]\((attachment:\/\/\/[^)\s]+)\)/.exec(b.text || '');
      if (imgMatch) {
        const alt = imgMatch[1] || '文档插图';
        const src = imgMatch[2];
        imgThumb = h('div', { class: 'pl-img-preview' },
          h('img', {
            src, alt, class: 'pl-thumb', title: '点击放大查看提取的插图',
            onclick: e => { e.stopPropagation(); openImageViewer(src, alt); }
          }));
      }

      const mergeBtn = h('button', {
        class: 'pl-btn', title: '与下一行合并', onclick: e => {
          e.stopPropagation();
          if (i + 1 >= boxes.length) return;
          views.proof.pushUndo();
          const next = boxes[i + 1];
          const sep = (isBlk || b.blockType || next.blockType) ? '\n' : '';
          b.text = (b.text || '') + sep + (next.text || '');
          // 圈选框同步合并：取两框的外接矩形，避免合并后只剩上一行的框
          const a = b.box, c = next.box;
          if (a && a.length === 4 && c && c.length === 4) {
            const x1 = Math.min(a[0], c[0]);
            const y1 = Math.min(a[1], c[1]);
            const x2 = Math.max(a[0] + a[2], c[0] + c[2]);
            const y2 = Math.max(a[1] + a[3], c[1] + c[3]);
            b.box = [x1, y1, x2 - x1, y2 - y1];
          } else if (!a && c && c.length === 4) {
            b.box = c.slice();
          }
          boxes.splice(i + 1, 1);
          views.proof.markDirty();
          views.proof.refreshPageView(i);
        }
      }, '⇩');
      const delBtn = h('button', {
        class: 'pl-btn danger', title: isBlk ? '删除该块（可 Ctrl+Z 撤销）' : '删除该行（可 Ctrl+Z 撤销）', onclick: e => {
          e.stopPropagation();
          views.proof.pushUndo();
          boxes.splice(i, 1);
          views.proof.markDirty();
          views.proof.refreshPageView(Math.min(i, boxes.length - 1));
        }
      }, '×');
      const evBtn = views.proof.doc.kind === 'evidence' ? h('button', {
        class: 'pl-btn', title: '把本条存入该文献的子论据', onclick: async e => {
          e.stopPropagation();
          try {
            await api('evidence:saveExcerpt', {
              sourceId: views.proof.id, text: b.text,
              page: views.proof.cur + 1, box: b.box
            });
            toast('已存入子论据');
          } catch (err) { toast('存入失败：' + err.message, 'err'); }
        }
      }, '摘') : null;

      const mainCol = imgThumb ? h('div', { class: 'pl-main' }, txt, imgThumb) : txt;
      ui.rightList.appendChild(h('div', {
        class: 'proof-line' + (low ? ' low-conf' : '') + (isBlk ? ' is-block' : ''),
        dataset: { i }
      },
        h('span', { class: 'pl-no' }, String(i + 1)),
        meta ? h('span', { class: 'pl-type ' + meta.cls, title: b.blockType }, meta.label) : null,
        mainCol,
        low ? h('span', { class: 'pl-conf', title: 'OCR 置信度偏低，建议核对原件' }, `${Math.round(b.score * 100)}%`) : null,
        h('span', { class: 'pl-acts' }, evBtn, mergeBtn, delBtn)));
    });

    ui.rightList.appendChild(h('button', {
      class: 'btn small', style: 'margin:10px 0 20px',
      onclick: () => {
        views.proof.pushUndo();
        const emptyBox = isBlk ? { text: '', score: 1, box: null, blockType: 'text' } : { text: '', score: 0, box: null };
        page.boxes = (page.boxes || []).concat([emptyBox]);
        views.proof.markDirty();
        views.proof.refreshPageView(page.boxes.length - 1);
        const lastTxt = ui.rightList.querySelector(`.pl-text[data-i="${page.boxes.length - 1}"]`);
        if (lastTxt) lastTxt.focus();
      }
    }, isBlk ? '＋ 添加一块' : '＋ 添加一行'));
  },

  /** 双向定位：source = 'box'（点左侧框）| 'line'（点右侧行）| 'none'（仅更新选中态） */
  activate(i, source) {
    const ui = views.proof.ui;
    if (!ui) return;
    views.proof.activeIdx = i;
    ui.pageWrap.querySelectorAll('.ocr-box.active').forEach(x => x.classList.remove('active'));
    ui.rightList.querySelectorAll('.proof-line.active').forEach(x => x.classList.remove('active'));
    const boxEl = ui.pageWrap.querySelector(`.ocr-box[data-i="${i}"]`);
    const lineEl = ui.rightList.querySelector(`.proof-line[data-i="${i}"]`);
    if (boxEl) boxEl.classList.add('active');
    if (lineEl) lineEl.classList.add('active');

    if (source === 'box' && lineEl) {
      const rr = ui.rightList.getBoundingClientRect(), lr = lineEl.getBoundingClientRect();
      ui.rightList.scrollTop += (lr.top - rr.top) - Math.max(0, (rr.height - lr.height) / 2);
    }
    if (source === 'line' && boxEl) {
      const lr = ui.left.getBoundingClientRect(), br = boxEl.getBoundingClientRect();
      ui.left.scrollTop += (br.top - lr.top) - Math.max(0, (lr.height - br.height) / 2);
      ui.left.scrollLeft += (br.left - lr.left) - Math.max(0, (lr.width - br.width) / 2);
    }
  },

  setLayout(mode) {
    const d = views.proof.doc;
    views.proof.pushUndo();
    d.layout = mode;
    d.pages.forEach(p => { if (p.boxes && p.boxes.length) { p.boxes = orderBoxes(p.boxes, mode); p.layout = mode; } });
    views.proof.markDirty();
    views.proof.refreshPageView();
  },

  markDirty() {
    views.proof.dirty = true;
    if (views.proof.ui && views.proof.ui.saveBadge) views.proof.ui.saveBadge.set('dirty');
    if (views.proof.saveTimer) clearTimeout(views.proof.saveTimer);
    views.proof.saveTimer = setTimeout(() => views.proof.save(true), 1200);
  },

  async save(silent) {
    const d = views.proof.doc;
    if (!d || !views.proof.dirty) {
      if (!silent) toast('没有需要保存的修改');
      return;
    }
    if (views.proof.saveTimer) { clearTimeout(views.proof.saveTimer); views.proof.saveTimer = null; }
    if (views.proof.ui && views.proof.ui.saveBadge) views.proof.ui.saveBadge.set('saving');
    const isBlk = views.proof.isBlockMode();
    const joiner = isBlk ? '\n\n' : '\n';
    const pages = d.pages.map(p => ({
      width: p.width || null, height: p.height || null, layout: p.layout || d.layout,
      boxes: (p.boxes || []).map(b => {
        const it = { text: b.text || '', score: b.score || 0, box: b.box || null };
        if (b.blockType) it.blockType = b.blockType;
        return it;
      }),
      text: (p.boxes && p.boxes.length) ? p.boxes.map(b => b.text || '').join(joiner) : (p.text || '')
    }));
    try {
      await api('ocr:save', { id: d.id, pages, layout: d.layout });
      views.proof.dirty = false;
      if (views.proof.ui && views.proof.ui.saveBadge) views.proof.ui.saveBadge.set('saved');
      if (!silent) toast('已保存精校结果');
    } catch (e) {
      if (views.proof.ui && views.proof.ui.saveBadge) views.proof.ui.saveBadge.set('error');
      toast('保存失败：' + e.message, 'err');
    }
  },

  go(n) {
    const total = views.proof.doc ? views.proof.doc.pages.length : 0;
    if (!total) return;
    const next = Math.max(0, Math.min(total - 1, n));
    if (next === views.proof.cur) return;
    views.proof.save(true).finally(() => {
      views.proof.loadPage(next).catch(() => {});
    });
  },

  /** 离开精校页时先保存未提交的修改，再释放 PDF 文档、页缓存与画布 */
  unmount() {
    if (views.proof.dirty) views.proof.save(true).catch(() => {});
    if (views.proof._splitCleanup) { try { views.proof._splitCleanup(); } catch (e) {} views.proof._splitCleanup = null; }
    const ui = views.proof.ui;
    if (ui && ui.pageWrap) {
      try { ui.pageWrap.querySelectorAll('canvas').forEach(c => PdfDoc.releaseCanvas(c)); } catch (e) { /* ignore */ }
    }
    PdfDoc.destroy(views.proof.pdf);
    views.proof.pdf = null;
    views.proof.doc = null;
    views.proof.ui = null;
    views.proof.pageDims = null;
    views.proof.token++;
  }
};

/** 阅读顺序重排（与主进程 OCR 引擎同一套规则）：横排按行、竖排按列，上下栏先分栏 */
function orderBoxes(boxes, mode) {
  const list = boxes.filter(b => b.box && b.box.length === 4);
  const others = boxes.filter(b => !(b.box && b.box.length === 4));
  if (!list.length) return boxes.slice();

  let vertical = mode === 'vertical' || mode === 'bands';
  if (mode === 'auto') {
    vertical = median(list.map(b => b.box[3])) > 1.45 * median(list.map(b => b.box[2]));
  }
  if (!vertical) return horizontalOrder(list).concat(others);

  let groups = [list];
  if (mode === 'auto' || mode === 'bands') groups = detectBandsBoxes(list) || [list];
  const out = [];
  for (const g of groups) out.push(...verticalOrder(g));
  return out.concat(others);
}

function horizontalLines(list) {
  const tol = 0.6 * median(list.map(b => b.box[3]));
  const lines = [];
  for (const b of list.slice().sort((p, q) => (p.box[1] + p.box[3] / 2) - (q.box[1] + q.box[3] / 2))) {
    const k = b.box[1] + b.box[3] / 2;
    let line = lines.find(l => Math.abs(l.k - k) <= tol);
    if (!line) { line = { k, items: [] }; lines.push(line); }
    line.items.push(b);
    line.k = (line.k * (line.items.length - 1) + k) / line.items.length;
  }
  lines.sort((a, b) => a.k - b.k);
  lines.forEach(l => l.items.sort((a, b) => a.box[0] - b.box[0]));
  return lines.flatMap(l => l.items);
}

/** 横排页竖栏检测（与主进程 detectColumns 同规则） */
function detectColumnsBoxes(list) {
  if (!list || list.length < 8) return null;
  const minX = Math.min(...list.map(b => b.box[0]));
  const maxX = Math.max(...list.map(b => b.box[0] + b.box[2]));
  const W = maxX - minX;
  if (W <= 0) return null;
  const narrow = list.filter(b => b.box[2] < W * 0.55);
  if (narrow.length < 6) return null;

  const bins = Math.max(60, Math.min(600, Math.round(W / 6)));
  const counts = new Array(bins).fill(0);
  for (const b of narrow) {
    const i0 = Math.max(0, Math.floor((b.box[0] - minX) / W * bins));
    const i1 = Math.min(bins - 1, Math.ceil((b.box[0] + b.box[2] - minX) / W * bins));
    for (let i = i0; i <= i1; i++) counts[i]++;
  }
  const thresh = Math.max(1, Math.floor(Math.max(...counts) * 0.18));
  const minGapW = Math.max(10, W * 0.012);
  const runs = [];
  let start = -1;
  for (let i = 0; i <= bins; i++) {
    const low = i < bins && counts[i] <= thresh;
    if (low && start < 0) start = i;
    if (!low && start >= 0) { runs.push([start, i - 1]); start = -1; }
  }
  const gutters = [];
  for (const [a, b] of runs) {
    const gx0 = minX + a / bins * W;
    const gx1 = minX + (b + 1) / bins * W;
    if (gx1 - gx0 < minGapW) continue;
    const cx = (gx0 + gx1) / 2;
    if (cx < minX + W * 0.08 || cx > maxX - W * 0.08) continue;
    gutters.push(cx);
  }
  if (!gutters.length) return null;

  const isFull = b => b.box[2] >= W * 0.55 || gutters.some(g => b.box[0] < g && b.box[0] + b.box[2] > g);
  const columns = new Array(gutters.length + 1).fill(null).map(() => []);
  for (const b of list) {
    if (isFull(b)) continue;
    const cx = b.box[0] + b.box[2] / 2;
    let idx = 0;
    while (idx < gutters.length && cx > gutters[idx]) idx++;
    columns[idx].push(b);
  }
  if (columns.some(c => c.length < 3)) return null;
  const total = columns.reduce((n, c) => n + c.length, 0);
  if (columns.some(c => c.length < total * 0.12)) return null;
  return { gutters, columns, isFull };
}

function horizontalOrder(list) {
  const res = detectColumnsBoxes(list);
  if (!res) return horizontalLines(list);
  const { gutters, columns } = res;
  const minX = Math.min(...list.map(b => b.box[0]));
  const maxX = Math.max(...list.map(b => b.box[0] + b.box[2]));
  const W = maxX - minX;
  const isFull = b => b.box[2] >= W * 0.55 || gutters.some(g => b.box[0] < g && b.box[0] + b.box[2] > g);
  const full = list.filter(isFull);
  const colStart = Math.min(...columns.flat().map(b => b.box[1]));
  const topFull = full.filter(b => b.box[1] < colStart);
  const restFull = full.filter(b => b.box[1] >= colStart);
  const out = [];
  if (topFull.length) out.push(...horizontalLines(topFull));
  columns.forEach(c => { if (c.length) out.push(...horizontalLines(c)); });
  if (restFull.length) out.push(...horizontalLines(restFull));
  return out;
}

function verticalOrder(list) {
  const tol = 0.6 * median(list.map(b => b.box[2]));
  const lines = [];
  for (const b of list.slice().sort((p, q) => (q.box[0] + q.box[2] / 2) - (p.box[0] + p.box[2] / 2))) {
    const k = b.box[0] + b.box[2] / 2;
    let line = lines.find(l => Math.abs(l.k - k) <= tol);
    if (!line) { line = { k, items: [] }; lines.push(line); }
    line.items.push(b);
    line.k = (line.k * (line.items.length - 1) + k) / line.items.length;
  }
  lines.sort((a, b) => b.k - a.k);
  lines.forEach(l => l.items.sort((a, b) => a.box[1] - b.box[1]));
  return lines.flatMap(l => l.items);
}

/** 与主进程 detectBands 相同：找横贯整页的空白带（上下栏栏缝） */
function detectBandsBoxes(list) {
  if (list.length < 4) return null;
  const rect = b => ({ x: b.box[0], y: b.box[1], w: b.box[2], h: b.box[3] });
  const rects = list.map(rect);
  const minY = Math.min(...rects.map(r => r.y));
  const maxY = Math.max(...rects.map(r => r.y + r.h));
  const pageH = maxY - minY;
  if (pageH <= 0) return null;

  const events = [];
  for (const r of rects) { events.push([r.y, 1], [r.y + r.h, -1]); }
  events.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const gaps = [];
  let active = 0, prev = minY;
  for (const [y, delta] of events) {
    if (y > prev && active === 0) gaps.push([prev, y]);
    active += delta;
    prev = y;
  }

  const minGap = Math.max(14, pageH * 0.012);
  const cuts = [];
  for (const [a, b] of gaps) {
    if (b - a < minGap || a <= minY + 1 || b >= maxY - 1) continue;
    const up = rects.filter(r => r.y + r.h <= a + 1);
    const down = rects.filter(r => r.y >= b - 1);
    if (!up.length || !down.length) continue;
    const ux0 = Math.min(...up.map(r => r.x)), ux1 = Math.max(...up.map(r => r.x + r.w));
    const dx0 = Math.min(...down.map(r => r.x)), dx1 = Math.max(...down.map(r => r.x + r.w));
    const overlap = Math.min(ux1, dx1) - Math.max(ux0, dx0);
    const minW = Math.min(ux1 - ux0, dx1 - dx0);
    if (minW <= 0 || overlap < minW * 0.45) continue;
    cuts.push(Math.round((a + b) / 2));
  }
  if (!cuts.length) return null;

  const uniq = Array.from(new Set(cuts)).sort((a, b) => a - b);
  const edges = [-Infinity, ...uniq, Infinity];
  const bands = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const part = list.filter(b => {
      const cy = b.box[1] + b.box[3] / 2;
      return cy > edges[i] && cy <= edges[i + 1];
    });
    if (part.length) bands.push(part);
  }
  return bands.length > 1 ? bands : null;
}

function median(arr) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  return s[(s.length / 2) | 0];
}
