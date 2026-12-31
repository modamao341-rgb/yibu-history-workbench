'use strict';

/**
 * 全窗口拖拽导入：
 *   · .md / .markdown             → 批量导入史料
 *   · .pdf                        → 进入 OCR / 文字层导入（论据库按论据导入，其余按史料导入）
 *   · 图片（png/jpg/webp/gif/bmp）→ 若在已保存的史料详情页，直接存为图片附件；其余页面走 OCR 导入
 */
(function () {
  const MD_EXT = /\.(md|markdown)$/i;
  const PDF_EXT = /\.pdf$/i;
  const IMG_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i;

  let depth = 0;

  function hasFiles(e) {
    const dt = e.dataTransfer;
    if (!dt || !dt.types) return false;
    return Array.from(dt.types).includes('Files');
  }

  function currentHint() {
    const hash = location.hash || '';
    if (hash.startsWith('#/source/') && views.detail && views.detail.draft && views.detail.draft.id) {
      return '图片将直接添加为当前史料附件；Markdown / PDF 自动识别导入';
    }
    if (hash.startsWith('#/evidence')) {
      return 'PDF / 图片将导入为论据文献；Markdown 自动识别导入';
    }
    return '支持 Markdown（.md）、PDF / 图片 OCR 导入';
  }

  function showOverlay(show) {
    const el = document.getElementById('drop-overlay');
    if (!el) return;
    if (show) {
      const hint = document.getElementById('drop-hint');
      if (hint) hint.textContent = currentHint();
      el.classList.add('show');
    } else {
      el.classList.remove('show');
    }
  }

  async function handlePaths(paths) {
    const list = (paths || []).filter(Boolean);
    if (!list.length) return;

    const mdFiles = list.filter(p => MD_EXT.test(p));
    const pdfFiles = list.filter(p => PDF_EXT.test(p));
    const imgFiles = list.filter(p => IMG_EXT.test(p));
    const supportedCount = mdFiles.length + pdfFiles.length + imgFiles.length;

    if (!supportedCount) {
      toast('不支持该文件格式（支持 .md / .pdf / 图片）', 'err');
      return;
    }

    const hash = location.hash || '';
    const onSavedSource = hash.startsWith('#/source/') && views.detail && views.detail.draft && views.detail.draft.id;

    // 1. 史料详情页直接拖入图片 → 添加为图片附件
    if (onSavedSource && imgFiles.length && !pdfFiles.length) {
      try {
        const r = await api('images:select', { sourceId: views.detail.draft.id, paths: imgFiles });
        const added = (r && r.results) ? r.results.length : 0;
        if (added) {
          toast(`已添加 ${added} 张图片附件`);
          if (typeof views.detail.refreshAttachments === 'function') views.detail.refreshAttachments();
        }
      } catch (e) { toast('添加图片附件失败：' + e.message, 'err'); }
    }

    // 2. Markdown 批量导入
    if (mdFiles.length) {
      try {
        const r = await api('sources:importPaths', mdFiles);
        toast(`导入完成：新增 ${r.imported} 条` + (r.errors && r.errors.length ? `，失败 ${r.errors.length} 条` : ''));
        await App.refreshInfo();
        if (hash === '#/library' || hash === '#/home') route();
      } catch (e) { toast('导入 Markdown 失败：' + e.message, 'err'); }
    }

    // 3. PDF / 图片 OCR 导入
    const ocrFiles = pdfFiles.concat(onSavedSource && !pdfFiles.length ? [] : imgFiles);
    if (ocrFiles.length && window.OcrImport) {
      const mode = hash.startsWith('#/evidence') ? 'evidence' : 'source';
      OcrImport.askOptions(ocrFiles, mode);
    }
  }

  window.addEventListener('dragenter', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    showOverlay(true);
  });

  window.addEventListener('dragover', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });

  window.addEventListener('dragleave', e => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) showOverlay(false);
  });

  window.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    showOverlay(false);
    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
    const paths = files.map(f => (window.bridge && window.bridge.getPathForFile ? window.bridge.getPathForFile(f) : '')).filter(Boolean);
    handlePaths(paths);
  });

  window.addEventListener('blur', () => { depth = 0; showOverlay(false); });
  window.DropImport = { handlePaths };
})();
