'use strict';

/**
 * PDF / 图像 OCR 导入：
 *   选择文件 → 复制原件进库 → 逐页渲染成 PNG → 主进程 PP-OCRv6 → 汇总入库（一份文件一条史料）
 * 识别完成后跳到「精校」界面，左侧图像、右侧文字逐页对读。
 *
 * 内存注意：
 *   · 每页处理完立刻把 canvas 尺寸置 0，并释放 PDF 文档（pdf.destroy）与页缓存；
 *   · 页面以二进制 Uint8Array 走 IPC，不生成大段 base64 字符串；
 *   · 任一环节有超时保护，出错/取消都会走 finally 复位状态，避免“卡住”。
 */
const OcrImport = {
  running: false,
  modalOpen: false,
  picking: false,

  async start(mode) {
    if (OcrImport.picking) return;
    if (OcrImport.running) {
      if (OcrImport.modalOpen) { toast('上一批 OCR 仍在识别中，请稍候或点弹窗里的「取消」'); return; }
      OcrImport.running = false;   // 上次异常退出的残留状态
    }
    OcrImport.picking = true;
    let picked;
    try {
      picked = await api('ocr:pick');
    } catch (e) { toast('打开文件选择失败：' + e.message, 'err'); return; }
    finally { OcrImport.picking = false; }
    if (!picked || picked.canceled) return;
    return OcrImport.askOptions(picked.paths, mode);
  },

  /** 选完文件后确认读取方式：文字层 / 内置 PaddleOCR / 本地 MinerU */
  async askOptions(paths, mode) {
    const hasPdf = (paths || []).some(p => /\.pdf$/i.test(p));
    let mineruSt = null;
    let settings = {};
    try {
      [mineruSt, settings] = await Promise.all([
        api('mineru:status').catch(() => null),
        api('settings:get').catch(() => ({}))
      ]);
    } catch (e) { /* ignore */ }
    const hasMineru = !!(mineruSt && mineruSt.available);

    // 仅选图片且未部署 MinerU：保持原有逻辑，直接走内置 PaddleOCR
    if (!hasPdf && !hasMineru) return OcrImport.runPaths(paths, mode, { pdfMode: 'ocr' });

    const options = hasPdf
      ? [
          ['auto', '自动：有文字层读文字层，扫描件用内置 PaddleOCR'],
          ['text', '仅抽取文字层（更快更准；无文字层的页留空）'],
          ['ocr', '强制使用内置 PaddleOCR（推荐竖排古籍 / 上下栏）']
        ]
      : [
          ['ocr', '内置 PaddleOCR（推荐竖排古籍 / 上下栏）']
        ];
    if (hasMineru) {
      options.push(
        ['mineru-standard', '本地 MinerU · 标准档（1.2B VLM + GPU，推荐论文 / 表格 / 公式）'],
        ['mineru-basic', '本地 MinerU · 基础档（GPU 加速，快速版面识别）']
      );
    }

    const storageKey = hasPdf ? 'hist.pdfMode' : 'hist.imgMode';
    const validVals = options.map(o => o[0]);
    let saved = hasPdf ? 'auto' : 'ocr';
    try { saved = localStorage.getItem(storageKey) || saved; } catch (e) { /* ignore */ }
    if (!validVals.includes(saved)) saved = hasPdf ? 'auto' : 'ocr';

    const sel = h('select', { style: 'width:100%;max-width:440px' },
      options.map(([v, t]) => h('option', { value: v, selected: saved === v }, t)));

    const mineruOcrSel = h('select', { style: 'width:auto' },
      [['auto', '自动（文字层混合 + 扫描件 OCR）'],
       ['ocr', '强制全页 OCR（适合扫描件 / 字体乱码 PDF）'],
       ['txt', '仅提取 PDF 文字层']]
        .map(([v, t]) => h('option', { value: v, selected: v === 'auto' }, t)));
    const stripCb = h('input', { type: 'checkbox', checked: settings.mineruStripHeaderFooter !== false });
    const imgCb = h('input', { type: 'checkbox', checked: settings.mineruExtractImages !== false });

    const mineruPanel = h('div', { class: 'mineru-opt-box', style: 'display:none' },
      hasPdf ? h('div', { class: 'row', style: 'gap:8px;margin-bottom:8px' },
        h('span', { class: 'small muted' }, 'MinerU 解析模式'), mineruOcrSel) : null,
      h('div', { class: 'row', style: 'gap:14px;flex-wrap:wrap' },
        h('label', { class: 'row small', style: 'gap:5px' }, stripCb, ' 自动剔除页眉 / 页脚 / 页码'),
        h('label', { class: 'row small', style: 'gap:5px' }, imgCb, ' 提取插图到附件并嵌入正文')),
      h('div', { class: 'small muted', style: 'margin-top:7px;line-height:1.65' },
        `环境：${(mineruSt && mineruSt.resolvedEnv) || '本地 MinerU'} · 按需启动 GPU，解析完自动退出释放显存；入库后支持与内置 PaddleOCR 相同的图文对照精校。`));

    const builtinHint = h('p', { class: 'small muted', style: 'margin-top:8px;line-height:1.7' },
      hasPdf
        ? '文字层：直接读 PDF 自带文本，速度快、准确率高；若文字层缺字或为扫描件，选「自动」「内置 PaddleOCR」或「本地 MinerU」。'
        : '图片支持内置 PaddleOCR（擅长竖排古籍）或本地 MinerU（擅长横排文献、表格与公式）。');

    const syncPanel = () => {
      const isM = sel.value.startsWith('mineru-');
      mineruPanel.style.display = isM ? '' : 'none';
      builtinHint.style.display = isM ? 'none' : '';
    };
    sel.addEventListener('change', syncPanel);
    syncPanel();

    const body = h('div', null,
      h('p', { class: 'small muted', style: 'margin-bottom:10px' }, `已选择 ${(paths || []).length} 个文件。`),
      h('div', null,
        h('div', { class: 'small muted', style: 'margin-bottom:5px' }, hasPdf ? 'PDF 读取与识别引擎' : '图片识别引擎'),
        sel,
        builtinHint,
        mineruPanel,
        !hasMineru
          ? h('p', { class: 'small muted', style: 'margin-top:8px' }, '提示：若本机部署了 MinerU，可在「设置与备份」配置环境目录后启用 GPU 结构化解析。')
          : null));

    openModal({
      title: '导入设置',
      body,
      actions: [
        { label: '取消' },
        {
          label: '开始导入', primary: true,
          onClick: () => {
            const pdfMode = sel.value;
            try { localStorage.setItem(storageKey, pdfMode); } catch (e) { /* ignore */ }
            const runOpts = {
              pdfMode,
              mineruOcrMode: hasPdf ? mineruOcrSel.value : 'auto',
              stripHeadersFooters: stripCb.checked,
              extractImages: imgCb.checked
            };
            OcrImport.runPaths(paths, mode, runOpts);   // 不阻塞关闭本弹窗
          }
        }
      ]
    });
  },

  /** 走完整导入流程（选择文件后 / 冒烟测试直接传入路径）；mode = source | evidence */
  async runPaths(paths, mode, opts) {
    const kind = mode === 'evidence' ? 'evidence' : 'source';
    const pdfMode = (opts && opts.pdfMode) || 'auto';   // auto | text | ocr | mineru-basic | mineru-standard
    const isMineru = pdfMode === 'mineru-basic' || pdfMode === 'mineru-standard';
    if (OcrImport.running) return [];
    OcrImport.running = true;
    let canceled = false;
    let close = null;
    let unsubMineru = null;
    const created = [];
    const stats = { text: 0, ocr: 0, empty: 0, mineru: 0, attachments: 0 };
    let items = [];
    try {
      items = await api('ocr:prepare', paths);

      const titleEl = h('div', { style: 'font-size:17px;font-weight:600' }, isMineru ? '准备启动本地 MinerU…' : '准备识别…');
      const subEl = h('div', { class: 'small muted', style: 'margin-top:4px' }, '');
      const barIn = h('div', { class: 'ocr-bar-in', style: 'width:0%' });
      const bar = h('div', { class: 'ocr-bar' }, barIn);
      const logEl = h('div', { class: 'ocr-log small muted' },
        isMineru ? '正在加载本地 MinerU GPU 模型，首次加载需数秒…' : '首次识别会加载模型，请稍候…');
      const body = h('div', null, titleEl, subEl, bar, logEl,
        h('p', { class: 'small muted', style: 'margin-top:10px' },
          isMineru
            ? '本地 MinerU 在本机离线运行，解析结束后自动退出释放显存；保留段落、标题、表格、脚注与插图。可随时取消。'
            : '识别在本机离线完成；PDF 按所选方式读取（文字层或 PaddleOCR），页数较多时需要几分钟。可随时取消，已识别的页面不会入库。'));
      close = openModal({
        title: isMineru ? 'MinerU 解析入库' : 'OCR 识别入库',
        body,
        actions: [{
          label: '取消',
          onClick: () => {
            canceled = true;
            if (isMineru) api('mineru:cancel').catch(() => {});
          }
        }]
      });
      OcrImport.modalOpen = true;

      const setProgress = (done, total, text, lineCount) => {
        if (!body.isConnected) {
          canceled = true;
          if (isMineru) api('mineru:cancel').catch(() => {});
          return;
        }
        titleEl.textContent = text;
        barIn.style.width = (total ? Math.min(100, Math.round(done / total * 100)) : 0) + '%';
        if (lineCount != null) logEl.textContent = `本页识别 ${lineCount} 行；已完成 ${done} / ${total} 页`;
      };

      if (isMineru && window.bridge && typeof window.bridge.onMineruProgress === 'function') {
        let curFileIdx = 0;
        let curFileName = '';
        unsubMineru = window.bridge.onMineruProgress(p => {
          if (!body.isConnected) { canceled = true; api('mineru:cancel').catch(() => {}); return; }
          if (!p) return;
          const filePct = Math.max(0, Math.min(100, Number(p.pct) || 0));
          const overall = items.length ? Math.round(((curFileIdx + filePct / 100) / items.length) * 100) : filePct;
          barIn.style.width = overall + '%';
          if (p.file) curFileName = p.file;
          if (items.length > 1) subEl.textContent = `文件 ${curFileIdx + 1} / ${items.length}：${curFileName}`;
          if (p.message) logEl.textContent = p.message;
        });
        OcrImport._setMineruIdx = (idx, name) => { curFileIdx = idx; curFileName = name; };
      }

      for (let k = 0; k < items.length && !canceled; k++) {
        const item = items[k];

        if (isMineru) {
          const tier = pdfMode === 'mineru-basic' ? 'basic' : 'standard';
          if (OcrImport._setMineruIdx) OcrImport._setMineruIdx(k, item.file);
          titleEl.textContent = `${item.file} · 本地 MinerU（${tier === 'basic' ? '基础档' : '标准档'}）`;
          subEl.textContent = items.length > 1 ? `文件 ${k + 1} / ${items.length}` : '';
          logEl.textContent = '正在启动本地 mineru-kit…';
          const res = await api('mineru:parse', {
            id: item.id,
            file: item.file,
            tier,
            ocrMode: (opts && opts.mineruOcrMode) || 'auto',
            stripHeadersFooters: opts ? opts.stripHeadersFooters : undefined,
            extractImages: opts ? opts.extractImages : undefined
          });
          if (canceled) break;
          const title = item.file.replace(/\.[^.]+$/, '');
          const rec = await api('ocr:commit', {
            id: item.id,
            file: item.file,
            title,
            kind,
            doc: kind === 'evidence' ? {} : null,
            layout: 'auto',
            engine: res.engine || ('mineru-' + tier),
            source: 'MinerU 导入：' + item.file,
            pages: res.pages || [],
            attachments: res.attachments || []
          });
          stats.mineru += (res.pages || []).length;
          stats.attachments += res.attachmentsCount || 0;
          created.push(rec);
          continue;
        }

        const isPdf = item.kind === 'pdf';
        const url = originalUrl(item.id, item.file);
        const pages = [];
        let total = 1;
        let pdf = null;

        try {
          if (isPdf) {
            setProgress(0, 1, `正在打开 ${item.file}…`);
            pdf = await withTimeout(PdfDoc.load(url), 60000, '打开 PDF 超时（文件过大或已损坏）');
            total = pdf.numPages;
          }

          for (let p = 1; p <= total && !canceled; p++) {
            setProgress(p - 1, total, `${item.file} · 第 ${p} / ${total} 页`, null);
            if (canceled) break;

            // 按所选方式读取 PDF：auto = 文字层优先、扫描件回退 OCR；text = 只用文字层；ocr = 强制 PaddleOCR
            let pageData = null;
            let tx = null;
            if (isPdf && pdfMode !== 'ocr') {
              try {
                tx = await withTimeout(PdfDoc.extractTextPage(pdf, p), 30000, '读取文字层超时');
                if (tx) {
                  const chars = tx.text.replace(/\s/g, '').length;
                  const cjk = (tx.text.match(/[\u4e00-\u9fff]/g) || []).length;
                  const bad = (tx.text.match(/[\u0000\uFFFD]/g) || []).length;
                  // 文字层缺字 / NUL 太多时不可用，自动模式回退到 OCR
                  const usable = chars >= 60 && (cjk >= 20 || /[A-Za-z]{4,}/.test(tx.text)) &&
                    bad <= Math.max(4, chars * 0.01);
                  if (pdfMode === 'text' || usable) pageData = tx;
                }
              } catch (e) { tx = null; pageData = null; }
            }
            if (pageData) {
              pages.push({ width: pageData.width, height: pageData.height, layout: 'auto', text: pageData.text, boxes: pageData.boxes, source: 'text-layer' });
              stats.text++;
              setProgress(p, total, `${item.file} · 第 ${p} / ${total} 页（文字层）`, pageData.boxes.length);
              continue;
            }
            if (isPdf && pdfMode === 'text') {
              // 用户明确只用文字层：没有文字层的页面留空，不偷偷走 OCR
              pages.push({
                width: (tx && tx.width) || null,
                height: (tx && tx.height) || null,
                layout: 'auto', text: '', boxes: [], source: 'text-layer'
              });
              stats.empty++;
              setProgress(p, total, `${item.file} · 第 ${p} / ${total} 页（无文字层，已留空）`, 0);
              continue;
            }

            let canvas = null;
            try {
              if (isPdf) {
                canvas = await withTimeout(PdfDoc.renderPage(pdf, p, 1600), 45000, '渲染页面超时');
              } else {
                const img = await withTimeout(PdfDoc.loadBitmap(url), 45000, '读取图片超时');
                canvas = PdfDoc.drawImage(img, 2200);
                if (img.close) img.close();
              }
              const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
              if (!blob) throw new Error('页面图像编码失败');
              const bytes = new Uint8Array(await blob.arrayBuffer());
              const r = await withTimeout(api('ocr:page', { bytes, layout: 'auto' }), 180000, '识别超时（该页过大或系统资源不足）');
              pages.push({
                width: r.width, height: r.height, layout: r.layout,
                text: r.text, boxes: r.boxes, source: 'ocr'
              });
              stats.ocr++;
              setProgress(p, total, `${item.file} · 第 ${p} / ${total} 页`, r.boxes.length);
            } finally {
              PdfDoc.releaseCanvas(canvas);   // 每页立即归还像素内存
            }
          }

          if (canceled) break;
          const title = item.file.replace(/\.[^.]+$/, '');
          const anyOcr = pages.some(x => x.source === 'ocr');
          const origin = pdfMode === 'text' ? '文字层导入' : pdfMode === 'ocr' ? 'OCR 导入' : (anyOcr ? 'PDF 导入' : '文字层导入');
          const rec = await api('ocr:commit', {
            id: item.id, file: item.file, title,
            kind,
            doc: kind === 'evidence' ? {} : null,
            layout: 'auto', engine: anyOcr ? 'ppocr-v5' : 'pdf-text',
            source: origin + '：' + item.file,
            pages
          });
          created.push(rec);
        } finally {
          PdfDoc.destroy(pdf);   // 文档、worker、页缓存一起释放
          pdf = null;
        }
      }
    } catch (e) {
      if (canceled || /已取消/.test(String(e && e.message))) {
        canceled = true;
      } else {
        window.__ocrError = String(e && e.stack ? e.stack : e);
        console.error('[ocr-import]', e && e.stack ? e.stack : e);
        toast((isMineru ? 'MinerU 解析失败：' : 'OCR 识别失败：') + e.message, 'err');
        for (const it of items) {
          if (!created.some(c => c.id === it.id)) api('ocr:discard', it.id).catch(() => {});
        }
        return [];
      }
    } finally {
      if (unsubMineru) { try { unsubMineru(); } catch (e) { /* ignore */ } unsubMineru = null; }
      OcrImport._setMineruIdx = null;
      OcrImport.running = false;
      OcrImport.modalOpen = false;
      if (close) close();
    }

    if (canceled) {
      for (const it of items) {
        if (!created.some(c => c.id === it.id)) api('ocr:discard', it.id).catch(() => {});
      }
      toast(isMineru ? '已取消 MinerU 解析' : '已取消 OCR 导入');
      return created;
    }

    await App.refreshInfo();
    const statText = [
      stats.mineru ? `MinerU ${stats.mineru} 页` : '',
      stats.attachments ? `插图 ${stats.attachments} 张` : '',
      stats.text ? `文字层 ${stats.text} 页` : '',
      stats.ocr ? `OCR ${stats.ocr} 页` : '',
      stats.empty ? `留空 ${stats.empty} 页` : ''
    ].filter(Boolean).join('，');
    const suffix = statText ? `（${statText}）` : '';
    if (kind === 'evidence') {
      let refTotal = 0;
      for (const c of created) {
        try {
          const r = await api('evidence:analyze', c.id);
          refTotal += (r.analysis && r.analysis.refs ? r.analysis.refs.length : 0);
        } catch (e) { /* 自动识别失败不阻断入库 */ }
      }
      toast(`已入库 ${created.length} 篇文献，自动识别 ${refTotal} 条引用${suffix}`);
      if (created.length) App.go('#/evidence/' + created[0].id);
    } else {
      toast(`已入库 ${created.length} 份，进入精校${suffix}`);
      if (created.length) App.go('#/proof/' + created[0].id);
    }
    if (pdfMode === 'text' && stats.empty) {
      setTimeout(() => toast(`有 ${stats.empty} 页没有文字层，已留空；如需识别请改用「自动」或「强制 PaddleOCR」重新导入`, 'err'), 1600);
    }
    return created;
  }
};

/** 给可能卡死的异步操作加超时，避免界面一直停在“正在打开 / 正在识别” */
function withTimeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    Promise.resolve(promise).then(
      v => { clearTimeout(timer); resolve(v); },
      e => { clearTimeout(timer); reject(e); }
    );
  });
}

window.OcrImport = OcrImport;
