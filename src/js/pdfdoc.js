'use strict';

/**
 * PDF 渲染封装（pdf.js ESM 运行时放在 src/vendor/pdfjs/）。
 * 渲染层只负责“把页面画成 PNG”，OCR 在主进程做。
 */
const PdfDoc = {
  pdfjs: null,

  async ensure() {
    if (PdfDoc.pdfjs) return PdfDoc.pdfjs;
    // 经典脚本里的动态 import 相对脚本文件（src/js/），这里统一按页面地址拼绝对路径
    const base = new URL('vendor/pdfjs/', location.href).href;
    const mod = await import(base + 'pdf.min.mjs');
    mod.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs';
    PdfDoc.pdfjs = mod;
    return mod;
  },

  /** @param {string} url original:///<id>/<file> */
  async load(url) {
    const pdfjs = await PdfDoc.ensure();
    return pdfjs.getDocument({
      url,
      cMapUrl: new URL('vendor/pdfjs/cmaps/', location.href).href,
      cMapPacked: true,
      standardFontDataUrl: new URL('vendor/pdfjs/standard_fonts/', location.href).href
    }).promise;
  },

  /** 渲染一页到 canvas（宽度约 maxWidth，供 OCR 或精校显示） */
  async renderPage(pdf, pageNo, maxWidth) {
    const page = await pdf.getPage(pageNo);
    try {
      const base = page.getViewport({ scale: 1 });
      const scale = Math.max(0.5, Math.min(3.5, (maxWidth || 1600) / base.width));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(vp.width));
      canvas.height = Math.max(1, Math.ceil(vp.height));
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      return canvas;
    } finally {
      try { page.cleanup(); } catch (e) { /* ignore */ }   // 释放该页字体/图像缓存
    }
  },

  /** 关闭 PDF 文档，终止 worker 并释放页缓存 */
  destroy(pdf) {
    if (!pdf) return;
    try { pdf.destroy(); } catch (e) { /* ignore */ }
  },

  /** 立即释放 canvas 占用的像素内存 */
  releaseCanvas(canvas) {
    if (!canvas) return;
    try { canvas.width = 0; canvas.height = 0; } catch (e) { /* ignore */ }
  },

  /** 加载 PDF 页面文字层（无需 OCR；扫描件返回空文本） */
  async extractTextPage(pdf, pageNo) {
    const page = await pdf.getPage(pageNo);
    try {
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const items = [];
      for (const it of tc.items) {
        if (!it.str || !it.str.trim()) continue;
        const h = it.height || Math.abs(it.transform[3]) || 10;
        items.push({
          str: it.str,
          x: it.transform[4],
          y: it.transform[5],
          w: it.width || it.str.length * h * 0.8,
          h
        });
      }
      if (!items.length) {
        return { width: Math.round(vp.width), height: Math.round(vp.height), text: '', boxes: [], source: 'text-layer' };
      }

      // 同一 y 上左右两栏的文字在 PDF 里常常混在一起：先按 y 聚行，
      // 再检测贯穿页面的竖栏缝，把一行拆成左右两段，避免双栏被串成一行
      const median = arr => {
        const s = arr.slice().sort((a, b) => a - b);
        return s[(s.length / 2) | 0] || 0;
      };
      const pageW = Math.round(vp.width);
      const medH = median(items.map(i => i.h)) || 10;
      const gapTol = Math.max(18, medH * 2.2);
      const spaceGap = Math.max(6.5, medH * 0.9);
      const rowTol = Math.max(2.5, medH * 0.45);
      const rows = [];
      for (const it of items) {
        let row = rows.find(r => Math.abs(r.y - it.y) <= rowTol);
        if (!row) { row = { y: it.y, parts: [] }; rows.push(row); }
        row.parts.push(it);
      }

      // 找竖栏缝：把每一行按小间距切成片段，统计“两段之间的空档”出现最多的位置
      const splitSegs = (parts, tol) => {
        const segs = [];
        let seg = null;
        for (const p of parts.slice().sort((a, b) => a.x - b.x)) {
          if (!seg || p.x - seg.x1 > tol) {
            if (seg) segs.push(seg);
            seg = { x0: p.x, x1: p.x + p.w };
          } else {
            seg.x1 = Math.max(seg.x1, p.x + p.w);
          }
        }
        if (seg) segs.push(seg);
        return segs;
      };
      const segTol = Math.max(6, medH * 0.55);
      let gutter = 0;
      {
        const hits = [];
        for (const row of rows) {
          const segs = splitSegs(row.parts, segTol);
          for (let i = 0; i + 1 < segs.length; i++) {
            const gap = segs[i + 1].x0 - segs[i].x1;
            const w1 = segs[i].x1 - segs[i].x0;
            const w2 = segs[i + 1].x1 - segs[i + 1].x0;
            if (gap < 10 || w1 < pageW * 0.12 || w2 < pageW * 0.12) continue;
            hits.push((segs[i].x1 + segs[i + 1].x0) / 2);
          }
        }
        const clusters = [];
        for (const x of hits) {
          let c = clusters.find(v => Math.abs(v.sum / v.n - x) <= 14);
          if (!c) { c = { n: 0, sum: 0 }; clusters.push(c); }
          c.n++; c.sum += x;
        }
        clusters.sort((a, b) => b.n - a.n);
        const best = clusters[0];
        if (best && best.n >= Math.max(4, rows.length * 0.2)) {
          const gx = best.sum / best.n;
          if (gx > pageW * 0.25 && gx < pageW * 0.75) gutter = gx;
        }
      }

      const boxes = [];
      const pushSeg = (parts, col) => {
        if (!parts.length) return;
        const sorted = parts.slice().sort((a, b) => a.x - b.x);
        let text = '';
        let prevX1 = null;
        let x0 = Infinity;
        let x1 = -Infinity;
        let h = 0;
        for (const p of sorted) {
          if (prevX1 != null && p.x - prevX1 > spaceGap) text += ' ';
          text += p.str;
          prevX1 = p.x + p.w;
          x0 = Math.min(x0, p.x);
          x1 = Math.max(x1, p.x + p.w);
          h = Math.max(h, p.h);
        }
        text = text.trim();
        if (!text) return;
        boxes.push({
          text,
          score: 1,
          top: Math.round(vp.height - sorted[0].y - h),
          col,
          box: [
            Math.round(x0),
            Math.round(vp.height - sorted[0].y - h),
            Math.round(x1 - x0),
            Math.round(h)
          ]
        });
      };

      for (const row of rows.sort((a, b) => b.y - a.y)) {
        const parts = row.parts.slice().sort((a, b) => a.x - b.x);
        if (gutter) {
          let nearGap = false;
          for (let i = 0; i + 1 < parts.length; i++) {
            const gap = parts[i + 1].x - (parts[i].x + parts[i].w);
            const mid = (parts[i].x + parts[i].w + parts[i + 1].x) / 2;
            if (gap > 6 && Math.abs(mid - gutter) < 24) { nearGap = true; break; }
          }
          const crosses = parts.some(p => p.x < gutter - 4 && p.x + p.w > gutter + 4);
          if (crosses && !nearGap) { pushSeg(parts, 0); continue; }
          const left = parts.filter(p => p.x + p.w / 2 < gutter);
          const right = parts.filter(p => p.x + p.w / 2 >= gutter);
          if (left.length) pushSeg(left, -1);
          if (right.length) pushSeg(right, 1);
          if (!left.length && !right.length) pushSeg(parts, 0);
          continue;
        }
        // 单栏页：仍按较大的横向空白拆段（表格等）
        let seg = null;
        const flush = () => {
          if (!seg) return;
          pushSeg(seg.parts, 0);
          seg = null;
        };
        for (const p of parts) {
          if (!seg || p.x - seg.x1 > gapTol) {
            flush();
            seg = { x1: p.x + p.w, parts: [p] };
          } else {
            seg.x1 = Math.max(seg.x1, p.x + p.w);
            seg.parts.push(p);
          }
        }
        flush();
      }

      // 有栏缝时直接按“通栏→左栏→右栏→通栏”输出；否则交给精校同一套阅读顺序
      let ordered;
      if (gutter) {
        const full = boxes.filter(b => b.col === 0).sort((a, b) => a.top - b.top);
        const left = boxes.filter(b => b.col === -1).sort((a, b) => a.top - b.top);
        const right = boxes.filter(b => b.col === 1).sort((a, b) => a.top - b.top);
        const colTop = Math.min(...left.concat(right).map(b => b.top), Infinity);
        ordered = full.filter(b => b.top < colTop)
          .concat(left, right, full.filter(b => b.top >= colTop));
      } else {
        ordered = (typeof orderBoxes === 'function') ? orderBoxes(boxes, 'auto') : boxes;
      }
      return {
        width: Math.round(vp.width),
        height: Math.round(vp.height),
        text: ordered.map(b => b.text).join('\n'),
        boxes: ordered,
        source: 'text-layer'
      };
    } finally {
      try { page.cleanup(); } catch (e) { /* ignore */ }
    }
  },

  /** 加载图片（original://）：<img> 仅用于显示 */
  loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片加载失败'));
      img.src = url;
    });
  },

  /**
   * 加载可绘制的位图（OCR 用）。
   * 直接把 original:// 图片画进 canvas 会因跨源“污染”而无法 toDataURL，
   * 这里先 fetch 成 Blob 再 createImageBitmap，画布保持干净；
   * 超大图在解码阶段就按 2200px 缩放，避免整张原图驻留内存。
   */
  async loadBitmap(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error('图片读取失败（HTTP ' + res.status + '）');
    const blob = await res.blob();
    const size = await imageSizeOf(blob);
    const opts = { imageOrientation: 'from-image' };
    const MAX = 2200;
    if (size && (size.w > MAX || size.h > MAX)) {
      if (size.w >= size.h) opts.resizeWidth = MAX;
      else opts.resizeHeight = MAX;
      opts.resizeQuality = 'high';
    }
    try {
      return await createImageBitmap(blob, opts);
    } catch (e) {
      return await createImageBitmap(blob);
    }
  },

  /** 任意图片/位图按最大边缩放画到 canvas（同时按 EXIF 方向摆正） */
  drawImage(img, maxSide) {
    const w0 = img.width || img.naturalWidth;
    const h0 = img.height || img.naturalHeight;
    const scale = Math.min(1, (maxSide || 2200) / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return canvas;
  }
};

/** original:// URL */
function originalUrl(id, file) {
  return 'original:///' + encodeURIComponent(id) + '/' + encodeURIComponent(file);
}

/** 从 PNG / JPEG 头部读原图尺寸（用于解码阶段限缩，读不到返回 null） */
async function imageSizeOf(blob) {
  try {
    const head = new Uint8Array(await blob.slice(0, 65536).arrayBuffer());
    if (head.length > 24 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
      const dv = new DataView(head.buffer);
      return { w: dv.getUint32(16), h: dv.getUint32(20) };
    }
    if (head.length > 4 && head[0] === 0xff && head[1] === 0xd8) {
      let i = 2;
      while (i + 9 < head.length) {
        if (head[i] !== 0xff) { i++; continue; }
        const marker = head[i + 1];
        if (marker === 0xd8 || marker === 0xd9) { i += 2; continue; }
        const len = (head[i + 2] << 8) | head[i + 3];
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { w: (head[i + 7] << 8) | head[i + 8], h: (head[i + 5] << 8) | head[i + 6] };
        }
        i += 2 + len;
      }
    }
  } catch (e) { /* ignore */ }
  return null;
}
