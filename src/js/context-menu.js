'use strict';

/**
 * 全局右键菜单：
 *   · 任何位置可复制、全选；输入框 / 文本域 / 可编辑正文可粘贴；
 *   · 史料界面、古籍库选中文字后可「添加为史料」；
 *   · 论据详情 / 论据精校选中文字后可「添加为子论据」（挂到当前文献，不再新建独立论据）。
 * 同时禁用“选中文字后按住拖动”的原生拖拽，避免误把正文拖乱。
 */
(function () {
  const isInput = el => !!(el && /^(INPUT|TEXTAREA)$/.test(el.tagName));
  const isEditable = el => !!(el && (isInput(el) || el.isContentEditable ||
    (el.closest && el.closest('input, textarea, [contenteditable="true"]'))));

  function selectionOf(target) {
    if (isInput(target)) {
      const s = target.selectionStart;
      const e = target.selectionEnd;
      if (s != null && e != null && e > s) return target.value.slice(s, e);
    }
    const sel = window.getSelection ? window.getSelection() : null;
    return sel ? String(sel).trim() : '';
  }

  function contextFlags() {
    const hash = location.hash || '';
    if (/^#\/evidence\/[^/]+/.test(hash)) {
      const d = views.evidenceDetail && views.evidenceDetail.draft;
      return { source: true, excerpt: !!(d && d.id) };
    }
    if (hash === '#/evidence') return { source: true, excerpt: false };
    if (/^#\/corpus\/[^/]+/.test(hash)) return { source: true, excerpt: false };
    if (hash === '#/corpus') return { source: false, excerpt: false };
    if (/^#\/source(\/|$)/.test(hash) || hash === '#/library') return { source: true, excerpt: false };
    if (/^#\/proof(\/|$)/.test(hash)) {
      const d = views.proof && views.proof.doc;
      return { source: true, excerpt: !!(d && d.kind === 'evidence' && d.id) };
    }
    return { source: false, excerpt: false };
  }

  function keepInputSelection(target) {
    if (!isInput(target)) return;
    const s = target.selectionStart;
    const e = target.selectionEnd;
    try { target.focus(); } catch (err) { /* ignore */ }
    try { target.setSelectionRange(s, e); } catch (err) { /* ignore */ }
  }

  document.addEventListener('contextmenu', e => {
    const target = e.target;
    const editable = isEditable(target);
    e.preventDefault();
    keepInputSelection(target);
    const selection = selectionOf(target);
    const flags = contextFlags();
    try {
      window.bridge.invoke('ui:contextMenu', {
        selection,
        editable,
        allowSource: flags.source && selection.length >= 2,
        allowExcerpt: flags.excerpt && selection.length >= 2
      });
    } catch (err) { /* 旧版 preload 或渠道缺失时静默 */ }
  }, true);

  // 选中文字后按住拖动会把正文拖走 / 拽进输入框，直接禁掉
  document.addEventListener('dragstart', e => {
    const t = e.target;
    const hasTextSelection = window.getSelection && String(window.getSelection()).length > 0;
    if (hasTextSelection || isEditable(t) || (t && t.closest && t.closest('#view, .rich-editor, .ev-read'))) {
      e.preventDefault();
    }
  }, true);

  function inferTitle(text) {
    let s = String(text || '').replace(/==([\s\S]*?)\{[^}]*\}==/g, '$1').replace(/\s+/g, ' ').trim();
    s = s.replace(/^[，。；：、“”‘’"'《》〈〉\s]+|[，。；：、“”‘’"'《》〈〉\s]+$/g, '');
    return s ? (s.length > 32 ? s.slice(0, 32) + '…' : s) : '右键摘录';
  }

  /** 古籍库当前正在读的书 → 史料出处 */
  function corpusBookSource() {
    const b = views.corpus && views.corpus.state && views.corpus.state.currentBook;
    return b && views.corpus.sourceLine ? views.corpus.sourceLine(b) : '';
  }

  /** 当前打开、可挂子论据的文献 ID（论据详情或论据精校） */
  function currentEvidenceId() {
    if (/^#\/evidence\/[^/]+/.test(location.hash)) {
      const d = views.evidenceDetail && views.evidenceDetail.draft;
      return d && d.id ? d.id : '';
    }
    if (/^#\/proof\//.test(location.hash)) {
      const d = views.proof && views.proof.doc;
      return d && d.kind === 'evidence' && d.id ? d.id : '';
    }
    return '';
  }

  async function addRecord(kind, text, opts) {
    const body = String(text || '').trim();
    if (body.length < 2) { toast('请先选中一段文字', 'err'); return; }
    const title = inferTitle(body);
    const year = (body.match(/(?<!\d)(?:1[5-9]\d{2}|20\d{2})(?!\d)/) || [])[0] || '';
    const payload = {
      kind: kind === 'evidence' ? 'evidence' : 'source',
      title,
      body,
      source: (opts && opts.source) || '右键摘录',
      year
    };
    if (kind === 'evidence') {
      payload.docType = '其他';
      payload.status = '未整理';
    }
    try {
      const rec = await api('sources:save', payload);
      if (typeof App !== 'undefined' && App.refreshInfo) await App.refreshInfo().catch(() => {});
      toast(`已添加为${kind === 'evidence' ? '论据' : '史料'}：${rec.title || title}`);
      if (/^#\/(library|evidence)$/.test(location.hash) && typeof route === 'function') route();
      return rec;
    } catch (err) {
      toast('添加失败：' + (err && err.message ? err.message : String(err)), 'err');
    }
  }

  /** 选中文字 → 当前文献的子论据 */
  async function addExcerpt(text) {
    const body = String(text || '').trim();
    if (body.length < 2) { toast('请先选中一段文字', 'err'); return; }
    if (body.length > 50000) { toast('选区过长，请分段摘录', 'err'); return; }
    const id = currentEvidenceId();
    if (!id) { toast('请先打开一篇已保存的论据文献，再添加子论据', 'err'); return; }
    try {
      const ex = await api('evidence:saveExcerpt', { sourceId: id, text: body });
      toast('已添加为子论据');
      if (/^#\/evidence\//.test(location.hash) && views.evidenceDetail &&
        views.evidenceDetail.draft && views.evidenceDetail.draft.id === id &&
        typeof views.evidenceDetail.refreshExcerpts === 'function') {
        views.evidenceDetail.refreshExcerpts();
      }
      return ex;
    } catch (err) {
      toast('添加失败：' + (err && err.message ? err.message : String(err)), 'err');
    }
  }

  if (window.bridge && window.bridge.onContextAction) {
    window.bridge.onContextAction(data => {
      if (!data || !data.text) return;
      if (data.action === 'add-source') {
        addRecord('source', data.text, { source: /^#\/corpus(\/|$)/.test(location.hash) ? corpusBookSource() : '' });
      } else if (data.action === 'add-excerpt') {
        addExcerpt(data.text);
      }
    });
  }

  window.ContextMenu = { addRecord, addExcerpt };
})();
