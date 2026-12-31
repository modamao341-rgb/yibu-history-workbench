'use strict';

/**
 * 全局快捷键与快捷键速查弹窗：
 *   · Ctrl+S        立即保存（史料详情 / 论据详情 / OCR 精校）
 *   · Ctrl+K 或 /   聚焦检索框（优先当前页搜索框，否则顶部全库搜索）
 *   · Ctrl+\        收起 / 展开左侧导航栏
 *   · Alt+← / →     详情页切换上一条/下一条；精校页切换上一页/下一页
 *   · PageUp/Down   精校页快速翻页
 *   · Ctrl+Z / Y    精校页撤销 / 重做（非文本输入态）
 *   · Esc           关闭最顶层弹窗 / 退出搜索框焦点
 *   · ?             打开快捷键速查（非输入态）
 */
(function () {
  function isTypingTarget(el) {
    if (!el) return false;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return true;
    if (el.isContentEditable) return true;
    return !!(el.closest && el.closest('[contenteditable="true"]'));
  }

  function focusSearch() {
    const viewSearch = document.querySelector('#view input[type="search"]');
    const target = viewSearch || document.getElementById('global-search');
    if (target) {
      target.focus();
      if (typeof target.select === 'function') target.select();
    }
  }

  function showHelp() {
    if (document.querySelector('.modal .sc-table')) return;
    const rows = [
      ['Ctrl + S', '立即保存当前史料 / 论据 / 精校内容'],
      ['Ctrl + K  /  /', '快速聚焦检索框'],
      ['Ctrl + \\', '收起 / 展开左侧导航栏（沉浸阅读）'],
      ['Alt + ← / →', '详情页切换上一条 / 下一条；精校页翻页'],
      ['PageUp / PageDown', 'OCR 精校台快速切换上一页 / 下一页'],
      ['Ctrl + Z  /  Ctrl + Y', 'OCR 精校台撤销 / 重做行操作（合并、删除、排版）'],
      ['Ctrl + − / = / 0', '史料正文 / 图片预览缩放与复位'],
      ['Esc', '关闭弹窗或图片预览、退出搜索焦点'],
      ['?', '打开本快捷键速查']
    ];
    const table = h('table', { class: 'sc-table' },
      h('tbody', null, rows.map(([k, desc]) =>
        h('tr', null,
          h('td', { style: 'width:190px' }, h('kbd', null, k)),
          h('td', { class: 'muted' }, desc)))));
    openModal({
      title: '快捷键速查',
      body: h('div', null,
        table,
        h('p', { class: 'small muted', style: 'margin:12px 0 0' },
          '提示：把 .md、.pdf 或图片直接拖入软件窗口即可快速导入。')),
      actions: [{ label: '关闭', primary: true }]
    });
  }

  document.addEventListener('keydown', e => {
    const mod = e.ctrlKey || e.metaKey;
    const hash = location.hash || '';
    const typing = isTypingTarget(e.target);

    // Ctrl+S：立即保存
    if (mod && !e.altKey && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      if (hash.startsWith('#/source/') && views.detail && typeof views.detail.save === 'function') {
        views.detail.save(true);
      } else if (/^#\/evidence\/[^/]+/.test(hash) && views.evidenceDetail && typeof views.evidenceDetail.save === 'function') {
        views.evidenceDetail.save(true);
      } else if (hash.startsWith('#/proof/') && views.proof && typeof views.proof.save === 'function') {
        views.proof.save(false);
      }
      return;
    }

    // Ctrl+K：聚焦检索
    if (mod && !e.altKey && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      focusSearch();
      return;
    }

    // Ctrl+\：收起 / 展开侧栏
    if (mod && !e.altKey && e.key === '\\') {
      e.preventDefault();
      if (typeof App !== 'undefined' && App.toggleSidebar) App.toggleSidebar();
      return;
    }

    // Alt+← / Alt+→：详情页上下条 / 精校页翻页
    if (e.altKey && !mod && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      const dir = e.key === 'ArrowLeft' ? -1 : 1;
      if (hash.startsWith('#/proof/') && views.proof && typeof views.proof.go === 'function') {
        e.preventDefault();
        views.proof.go(views.proof.cur + dir);
        return;
      }
      if (hash.startsWith('#/source/') && views.detail && views.detail.draft && views.detail.draft.id) {
        const nb = App.neighborOf('source', views.detail.draft.id);
        const target = dir < 0 ? nb.prev : nb.next;
        if (target) { e.preventDefault(); App.openSource(target); }
        return;
      }
      if (/^#\/evidence\/[^/]+/.test(hash) && views.evidenceDetail && views.evidenceDetail.draft && views.evidenceDetail.draft.id) {
        const nb = App.neighborOf('evidence', views.evidenceDetail.draft.id);
        const target = dir < 0 ? nb.prev : nb.next;
        if (target) { e.preventDefault(); App.openEvidence(target); }
        return;
      }
    }

    // 精校台：PageUp / PageDown 翻页；非输入态 Ctrl+Z / Ctrl+Y 撤销重做
    if (hash.startsWith('#/proof/') && views.proof) {
      if ((e.key === 'PageUp' || e.key === 'PageDown') && (!typing || e.target.tagName !== 'TEXTAREA')) {
        e.preventDefault();
        views.proof.go(views.proof.cur + (e.key === 'PageUp' ? -1 : 1));
        return;
      }
      if (mod && !e.altKey && !typing) {
        if ((e.key === 'z' || e.key === 'Z') && !e.shiftKey && typeof views.proof.undo === 'function') {
          e.preventDefault();
          views.proof.undo();
          return;
        }
        if (((e.key === 'z' || e.key === 'Z') && e.shiftKey) || e.key === 'y' || e.key === 'Y') {
          if (typeof views.proof.redo === 'function') {
            e.preventDefault();
            views.proof.redo();
            return;
          }
        }
      }
    }

    // 非输入态单键快捷：/ 聚焦搜索，? 打开速查
    if (!mod && !e.altKey && !typing && !document.querySelector('.modal-mask, .iv-mask')) {
      if (e.key === '/') {
        e.preventDefault();
        focusSearch();
      } else if (e.key === '?') {
        e.preventDefault();
        showHelp();
      }
    }
  });

  window.Shortcuts = { showHelp, focusSearch };
})();
