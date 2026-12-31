'use strict';
/**
 * PP-OCRv6 small（ONNX）离线识别引擎 —— 主进程使用。
 *
 * 模型：lib/data/ocr/ppocr_v6_small_det_infer.onnx（文本检测，DB，BGR + ImageNet 均值方差）
 *       lib/data/ocr/ppocr_v6_small_rec_infer.onnx（文字识别，CTC，字典 ppocr_v6_small_keys.txt，18,708 字）
 *       lib/data/ocr/ppocr_v2_cls_infer.onnx（方向分类，纠正倒置扫描）
 * 依赖：onnxruntime-node（推理）、pngjs（解码渲染端传来的 PNG）
 *
 * 输入：PNG Buffer（PDF 页或图片在渲染层统一画到 canvas 后导出 PNG）
 * 输出：{ width, height, layout, boxes:[{ text, score, box:[x,y,w,h] }], text }
 *   box 为原图像素坐标（左上角 + 宽高），供「左侧图像 / 右侧文字」对读时画框联动。
 *
 * 说明：检测后按连通域取框，再做「同一行/同一列」合并；PP-OCR 的 DB 后处理需要
 * 轮廓与最小外接矩形，这里用轴对齐包围盒近似（印刷体、扫描件足够），避免引入 OpenCV。
 */

const fs = require('fs');
const path = require('path');
const ort = require('onnxruntime-node');
const { PNG } = require('pngjs');

// 打包后模型在 asar 外（package.json asarUnpack），原生 ORT 读不了 asar 内文件
const BASE_DIR = __dirname.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
const MODEL_DIR = process.env.HIST_OCR_MODEL_DIR || path.join(BASE_DIR, 'data', 'ocr');
const DET_MODEL = path.join(MODEL_DIR, process.env.HIST_OCR_DET || 'ppocr_v6_small_det_infer.onnx');
const REC_MODEL = path.join(MODEL_DIR, process.env.HIST_OCR_REC || 'ppocr_v6_small_rec_infer.onnx');
const CLS_MODEL = path.join(MODEL_DIR, process.env.HIST_OCR_CLS || 'ppocr_v2_cls_infer.onnx');
const DICT_FILE = path.join(MODEL_DIR, process.env.HIST_OCR_DICT || 'ppocr_v6_small_keys.txt');

const DET_MIN_SIDE = 736;
const DET_MAX_SIDE = 2000;
const DET_THRESH = 0.2;
const DET_UNCLIP = 1.4;
const BOX_SCORE_THRESH = 0.4;
const REC_HEIGHT = 48;
const REC_MAX_WIDTH = 1600;

let detSession = null;
let recSession = null;
let clsSession = null;
let dict = null;

function loadDict() {
  if (dict) return dict;
  const chars = fs.readFileSync(DICT_FILE, 'utf8').split(/\r?\n/).filter(s => s.length > 0);
  dict = ['blank', ...chars, ' '];
  return dict;
}

async function sessions() {
  if (!detSession) {
    detSession = await ort.InferenceSession.create(DET_MODEL, {
      intraOpNumThreads: 0, interOpNumThreads: 0,
      enableCpuMemArena: false, enableMemPattern: false   // 逐行宽度差异大，关闭内存池避免常驻膨胀
    });
  }
  if (!recSession) {
    recSession = await ort.InferenceSession.create(REC_MODEL, {
      intraOpNumThreads: 0, interOpNumThreads: 0,
      enableCpuMemArena: false, enableMemPattern: false
    });
  }
  if (!clsSession) {
    try {
      clsSession = await ort.InferenceSession.create(CLS_MODEL, {
        intraOpNumThreads: 0, interOpNumThreads: 0,
        enableCpuMemArena: false, enableMemPattern: false
      });
    } catch (e) { clsSession = null; }   // 方向分类模型缺失时跳过（不影响主流程）
  }
  return { detSession, recSession, clsSession };
}

/** 及时释放 ORT 张量（原生内存，等待 GC 会长期占住 RSS） */
function release(t) {
  try { if (t && typeof t.dispose === 'function') t.dispose(); } catch (e) { /* ignore */ }
}

/* ---------------- 位图工具 ---------------- */

/** PNG Buffer → { w, h, rgba } */
function decodePng(buf) {
  const png = PNG.sync.read(buf);
  return { w: png.width, h: png.height, rgba: png.data };
}

/** 裁剪 RGBA（越界部分留白） */
function cropRgba(img, x, y, w, h) {
  const out = Buffer.alloc(w * h * 4, 255);
  const x0 = Math.max(0, x), y0 = Math.max(0, y);
  const x1 = Math.min(img.w, x + w), y1 = Math.min(img.h, y + h);
  for (let yy = y0; yy < y1; yy++) {
    const src = (yy * img.w + x0) * 4;
    const dst = ((yy - y) * w + (x0 - x)) * 4;
    img.rgba.copy(out, dst, src, src + (x1 - x0) * 4);
  }
  return out;
}

/** 双线性缩放 RGBA */
function resizeRgba(img, dw, dh) {
  const { w: sw, h: sh, rgba } = img;
  const out = Buffer.alloc(dw * dh * 4);
  for (let dy = 0; dy < dh; dy++) {
    const sy = Math.min(sh - 1, Math.max(0, (dy + 0.5) * sh / dh - 0.5));
    const y0 = Math.floor(sy), y1 = Math.min(sh - 1, y0 + 1), fy = sy - y0;
    for (let dx = 0; dx < dw; dx++) {
      const sx = Math.min(sw - 1, Math.max(0, (dx + 0.5) * sw / dw - 0.5));
      const x0 = Math.floor(sx), x1 = Math.min(sw - 1, x0 + 1), fx = sx - x0;
      const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
      const o = (dy * dw + dx) * 4;
      for (let c = 0; c < 4; c++) {
        const v0 = rgba[i00 + c] * (1 - fx) + rgba[i10 + c] * fx;
        const v1 = rgba[i01 + c] * (1 - fx) + rgba[i11 + c] * fx;
        out[o + c] = Math.round(v0 * (1 - fy) + v1 * fy);
      }
    }
  }
  return out;
}

/** RGBA 顺时针 / 逆时针旋转 90° */
function rotate90(img, clockwise) {
  const { w, h, rgba } = img;
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const nx = clockwise ? h - 1 - y : y;
      const ny = clockwise ? x : w - 1 - x;
      const src = (y * w + x) * 4, dst = (ny * h + nx) * 4;
      out[dst] = rgba[src];
      out[dst + 1] = rgba[src + 1];
      out[dst + 2] = rgba[src + 2];
      out[dst + 3] = 255;
    }
  }
  return { w: h, h: w, rgba: out };
}

/** 旋转 180° */
function rotate180(img) {
  const { w, h, rgba } = img;
  const out = Buffer.alloc(rgba.length);
  const stride = w * 4;
  for (let y = 0; y < h; y++) {
    const srcRow = y * stride;
    const dstRow = (h - 1 - y) * stride;
    for (let x = 0; x < w; x++) {
      const s = srcRow + x * 4;
      const d = dstRow + (w - 1 - x) * 4;
      out[d] = rgba[s]; out[d + 1] = rgba[s + 1]; out[d + 2] = rgba[s + 2]; out[d + 3] = 255;
    }
  }
  return { w, h, rgba: out };
}

/** 方向分类：判断是否倒置 180°（cls 模型输出 [1,2]，label 1 = 180） */
async function isUpsideDown(resized, w, h) {
  if (!clsSession) return false;
  const img = resizeRgba({ w, h, rgba: resized }, 192, 48);
  const data = new Float32Array(3 * 48 * 192);
  for (let i = 0; i < 48 * 192; i++) {
    data[i] = img[i * 4] / 127.5 - 1;
    data[48 * 192 + i] = img[i * 4 + 1] / 127.5 - 1;
    data[2 * 48 * 192 + i] = img[i * 4 + 2] / 127.5 - 1;
  }
  const inT = new ort.Tensor('float32', data, [1, 3, 48, 192]);
  let outT = null;
  try {
    const out = await clsSession.run({ x: inT });
    outT = out[Object.keys(out)[0]];
    return outT.data[1] > 0.9;
  } finally {
    release(inT);
    release(outT);
  }
}

/* ---------------- 检测 ---------------- */

/** PP-OCRv6 检测：BGR + ImageNet 均值方差（官方 inference.yml 的 NormalizeImage） */
const DET_MEAN = [0.485, 0.456, 0.406];
const DET_STD = [0.229, 0.224, 0.225];

function detTensor(img) {
  const minSide = Math.min(img.w, img.h);
  const maxSide = Math.max(img.w, img.h);
  let s = 1;
  if (minSide < DET_MIN_SIDE) s = DET_MIN_SIDE / minSide;
  if (maxSide * s > DET_MAX_SIDE) s = DET_MAX_SIDE / maxSide;
  const w = Math.max(32, Math.ceil(img.w * s / 32) * 32);
  const h = Math.max(32, Math.ceil(img.h * s / 32) * 32);
  const data = new Float32Array(3 * w * h);
  const plane = w * h;
  const scaleX = img.w / w, scaleY = img.h / h;
  // 直接按目标像素采样，避免再分配一张大图；通道按 B、G、R 排列
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.h - 1, Math.round((y + 0.5) * scaleY - 0.5));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.w - 1, Math.round((x + 0.5) * scaleX - 0.5));
      const i = (sy * img.w + sx) * 4;
      const p = y * w + x;
      data[p] = (img.rgba[i + 2] / 255 - DET_MEAN[0]) / DET_STD[0];
      data[plane + p] = (img.rgba[i + 1] / 255 - DET_MEAN[1]) / DET_STD[1];
      data[2 * plane + p] = (img.rgba[i] / 255 - DET_MEAN[2]) / DET_STD[2];
    }
  }
  return { tensor: new ort.Tensor('float32', data, [1, 3, h, w]), w, h };
}

/** 检测概率图 → 连通域包围盒（缩放到原图坐标） */
function detBoxes(pred, pw, ph, scaleX, scaleY, imgW, imgH) {
  const seen = new Uint8Array(pw * ph);
  const comps = [];
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const idx = y * pw + x;
      if (seen[idx] || pred[idx] < DET_THRESH) continue;
      let x0 = x, x1 = x, y0 = y, y1 = y, area = 0, sum = 0;
      const stack = [idx];
      seen[idx] = 1;
      while (stack.length) {
        const cur = stack.pop();
        const cy = (cur / pw) | 0, cx = cur - cy * pw;
        area++; sum += pred[cur];
        if (cx < x0) x0 = cx; if (cx > x1) x1 = cx;
        if (cy < y0) y0 = cy; if (cy > y1) y1 = cy;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const nx = cx + dx, ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= pw || ny >= ph) continue;
            const ni = ny * pw + nx;
            if (!seen[ni] && pred[ni] >= DET_THRESH) { seen[ni] = 1; stack.push(ni); }
          }
        }
      }
      if (area < 12) continue;
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      if (bw < 4 || bh < 4) continue;
      let rx = x0 / scaleX, ry = y0 / scaleY;
      let rw = bw / scaleX, rh = bh / scaleY;
      // DB unclip：d = area * ratio / perimeter
      const d = (rw * rh * DET_UNCLIP) / (2 * (rw + rh));
      rx -= d; ry -= d; rw += 2 * d; rh += 2 * d;
      rx = Math.max(0, Math.round(rx));
      ry = Math.max(0, Math.round(ry));
      rw = Math.max(4, Math.min(imgW - rx, Math.round(rw)));
      rh = Math.max(4, Math.min(imgH - ry, Math.round(rh)));
      comps.push({ x: rx, y: ry, w: rw, h: rh, area, score: sum / area });
    }
  }
  return comps;
}

/**
 * 同一水平行被检测拆成几段时合并（检测模型对竖排通常直接给出整列，故不做竖列合并，
 * 否则容易把相邻两行误并成一块）。
 */
function mergeBoxes(boxes) {
  const list = boxes.slice();
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        // 竖列（h 远大于 w）不参与横向合并，否则会把相邻两列并成一块
        if (a.h > a.w * 2.2 || b.h > b.w * 2.2) continue;
        const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        const yOverlap = iy / Math.max(1, Math.min(a.h, b.h));
        const xGap = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));
        if (!(yOverlap > 0.7 && xGap <= 0.5 * Math.min(a.h, b.h))) continue;
        const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
        const x2 = Math.max(a.x + a.w, b.x + b.w), y2 = Math.max(a.y + a.h, b.y + b.h);
        list[i] = { x, y, w: x2 - x, h: y2 - y, area: a.area + b.area, score: (a.score + b.score) / 2 };
        list.splice(j, 1);
        changed = true;
        break;
      }
      if (changed) break;
    }
  }
  return list;
}

function median(arr) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  return s[(s.length / 2) | 0];
}

/**
 * 找出横贯整页的空白带（上下栏的“栏缝”）。
 * 条件：整行无字、高度足够、且缝上方与下方的文字左右有足够重叠。
 * @returns {Array<Array>|null} 分好的若干栏（自上而下）；未检测到返回 null
 */
function detectBands(boxes) {
  if (!boxes || boxes.length < 4) return null;
  const minY = Math.min(...boxes.map(b => b.y));
  const maxY = Math.max(...boxes.map(b => b.y + b.h));
  const pageH = maxY - minY;
  if (pageH <= 0) return null;

  // 事件扫描：求纵向覆盖为 0 的空白段
  const events = [];
  for (const b of boxes) { events.push([b.y, 1], [b.y + b.h, -1]); }
  events.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const gaps = [];
  let active = 0;
  let prev = minY;
  for (const [y, delta] of events) {
    if (y > prev && active === 0) gaps.push([prev, y]);
    active += delta;
    prev = y;
  }

  const minGap = Math.max(14, pageH * 0.012);
  const cuts = [];
  for (const [a, b] of gaps) {
    if (b - a < minGap) continue;
    if (a <= minY + 1 || b >= maxY - 1) continue;
    const up = boxes.filter(x => x.y + x.h <= a + 1);
    const down = boxes.filter(x => x.y >= b - 1);
    if (!up.length || !down.length) continue;
    const ux0 = Math.min(...up.map(x => x.x));
    const ux1 = Math.max(...up.map(x => x.x + x.w));
    const dx0 = Math.min(...down.map(x => x.x));
    const dx1 = Math.max(...down.map(x => x.x + x.w));
    const overlap = Math.min(ux1, dx1) - Math.max(ux0, dx0);
    const minW = Math.min(ux1 - ux0, dx1 - dx0);
    if (minW <= 0 || overlap < minW * 0.45) continue;   // 只在整幅宽度上都断开时才算栏缝
    cuts.push(Math.round((a + b) / 2));
  }
  if (!cuts.length) return null;

  const uniq = Array.from(new Set(cuts)).sort((a, b) => a - b);
  const edges = [-Infinity, ...uniq, Infinity];
  const bands = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const lo = edges[i], hi = edges[i + 1];
    const part = boxes.filter(b => {
      const cy = b.y + b.h / 2;
      return cy > lo && cy <= hi;
    });
    if (part.length) bands.push(part);
  }
  return bands.length > 1 ? bands : null;
}

/** 横排：按行（上→下、左→右） */
function horizontalLines(boxes) {
  const tol = 0.6 * median(boxes.map(b => b.h));
  const lines = [];
  for (const b of boxes.slice().sort((p, q) => (p.y + p.h / 2) - (q.y + q.h / 2))) {
    const cy = b.y + b.h / 2;
    const line = lines.find(l => Math.abs(l.cy - cy) <= tol);
    if (line) { line.items.push(b); line.cy = (line.cy * (line.items.length - 1) + cy) / line.items.length; }
    else lines.push({ cy, items: [b] });
  }
  lines.sort((a, b) => a.cy - b.cy);
  lines.forEach(l => l.items.sort((a, b) => a.x - b.x));
  return lines;
}

/**
 * 检测横排页的竖栏（双栏 / 三栏论文）：找出贯穿版心的空白竖缝。
 * 返回 { gutters:[x...], columns:[[boxes]...] }；未检测到返回 null。
 * 全宽标题/摘要不参与栏缝统计，避免跨栏块把缝隙“堵死”。
 */
function detectColumns(boxes) {
  if (!boxes || boxes.length < 8) return null;
  const minX = Math.min(...boxes.map(b => b.x));
  const maxX = Math.max(...boxes.map(b => b.x + b.w));
  const W = maxX - minX;
  if (W <= 0) return null;

  const narrow = boxes.filter(b => b.w < W * 0.55);
  if (narrow.length < 6) return null;

  const bins = Math.max(60, Math.min(600, Math.round(W / 6)));
  const counts = new Array(bins).fill(0);
  for (const b of narrow) {
    const i0 = Math.max(0, Math.floor((b.x - minX) / W * bins));
    const i1 = Math.min(bins - 1, Math.ceil((b.x + b.w - minX) / W * bins));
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
    if (cx < minX + W * 0.08 || cx > maxX - W * 0.08) continue;   // 不切页边空白
    gutters.push(cx);
  }
  if (!gutters.length) return null;

  const isFull = b => b.w >= W * 0.55 || gutters.some(g => b.x < g && b.x + b.w > g);
  const cols = new Array(gutters.length + 1).fill(null).map(() => []);
  for (const b of boxes) {
    if (isFull(b)) continue;
    const cx = b.x + b.w / 2;
    let idx = 0;
    while (idx < gutters.length && cx > gutters[idx]) idx++;
    cols[idx].push(b);
  }
  // 每栏至少 3 个框，且不能一栏独大
  if (cols.some(c => c.length < 3)) return null;
  const total = cols.reduce((n, c) => n + c.length, 0);
  if (cols.some(c => c.length < total * 0.12)) return null;
  return { gutters, columns: cols };
}

/** 横排：优先按竖栏（左栏→右栏），栏内自上而下；未检测到栏则整页按行 */
function horizontalOrder(boxes) {
  const res = detectColumns(boxes);
  if (!res) return horizontalLines(boxes);
  const { gutters, columns } = res;
  const minX = Math.min(...boxes.map(b => b.x));
  const maxX = Math.max(...boxes.map(b => b.x + b.w));
  const W = maxX - minX;
  const isFull = b => b.w >= W * 0.55 || gutters.some(g => b.x < g && b.x + b.w > g);
  const full = boxes.filter(isFull);
  const colStart = Math.min(...columns.flat().map(b => b.y));
  const topFull = full.filter(b => b.y < colStart);
  const restFull = full.filter(b => b.y >= colStart);
  const lines = [];
  if (topFull.length) lines.push(...horizontalLines(topFull));
  for (const col of columns) if (col.length) lines.push(...horizontalLines(col));
  if (restFull.length) lines.push(...horizontalLines(restFull));
  return lines;
}

/** 竖排：按列（右→左、上→下） */
function verticalLines(boxes) {
  const tol = 0.6 * median(boxes.map(b => b.w));
  const lines = [];
  for (const b of boxes.slice().sort((p, q) => (q.x + q.w / 2) - (p.x + p.w / 2))) {
    const cx = b.x + b.w / 2;
    const line = lines.find(l => Math.abs(l.cx - cx) <= tol);
    if (line) { line.items.push(b); line.cx = (line.cx * (line.items.length - 1) + cx) / line.items.length; }
    else lines.push({ cx, items: [b] });
  }
  lines.sort((a, b) => b.cx - a.cx);
  lines.forEach(l => l.items.sort((a, b) => a.y - b.y));
  return lines;
}

/**
 * 按阅读顺序排列：横排按行（上→下、左→右），竖排按列（右→左、上→下）。
 * 竖排页若检测到横贯全页的空白带（上下栏），先分栏、再逐栏从右往左读。
 * @param {Array} boxes
 * @param {'auto'|'horizontal'|'vertical'|'bands'} layout
 *   auto = 自动判断横竖，竖排时自动分栏；vertical = 竖排但不分栏；bands = 强制按上下栏
 */
function readingOrder(boxes, layout) {
  let mode = layout || 'auto';
  const auto = mode === 'auto';
  if (auto) {
    mode = median(boxes.map(b => b.h)) > 1.45 * median(boxes.map(b => b.w)) ? 'vertical' : 'horizontal';
  }
  if (mode === 'horizontal') return { mode, lines: horizontalOrder(boxes) };

  let groups = [boxes];
  if (auto || mode === 'bands') groups = detectBands(boxes) || [boxes];
  const lines = [];
  for (const g of groups) lines.push(...verticalLines(g));
  return { mode, lines };
}

/* ---------------- 识别 ---------------- */

function recCrop(img, box) {
  let crop = cropRgba(img, box.x, box.y, box.w, box.h);
  let cw = box.w, ch = box.h;
  if (ch > cw * 1.4) {   // 竖排单列：逆时针转 90°，让文字变成横向
    const r = rotate90({ w: cw, h: ch, rgba: crop }, false);
    crop = r.rgba; cw = r.w; ch = r.h;
  }
  const rh = REC_HEIGHT;
  const rw = Math.min(REC_MAX_WIDTH, Math.max(16, Math.round(rh * cw / ch)));
  let resized = resizeRgba({ w: cw, h: ch, rgba: crop }, rw, rh);
  return { resized, width: rw };
}

/** 归一化 + 送识别；倒置的裁片先转 180° */
async function recTensor(resized, rw) {
  if (await isUpsideDown(resized, rw, REC_HEIGHT)) resized = rotate180({ w: rw, h: REC_HEIGHT, rgba: resized }).rgba;
  const data = new Float32Array(3 * rw * REC_HEIGHT);   // BGR，与 PaddleOCR DecodeImage 一致
  const plane = rw * REC_HEIGHT;
  for (let i = 0; i < plane; i++) {
    data[i] = resized[i * 4 + 2] / 127.5 - 1;
    data[plane + i] = resized[i * 4 + 1] / 127.5 - 1;
    data[2 * plane + i] = resized[i * 4] / 127.5 - 1;
  }
  return new ort.Tensor('float32', data, [1, 3, REC_HEIGHT, rw]);
}

/** CTC 解码：argmax → 去重复 → 去 blank */
function ctcDecode(probs, timeSteps, classes, chars) {
  let prev = -1;
  const ids = [];
  const scores = [];
  for (let t = 0; t < timeSteps; t++) {
    let best = 0, bestP = probs[t * classes];
    for (let c = 1; c < classes; c++) {
      const p = probs[t * classes + c];
      if (p > bestP) { bestP = p; best = c; }
    }
    if (best !== prev && best !== 0) { ids.push(best); scores.push(bestP); }
    prev = best;
  }
  const text = ids.map(i => chars[i] || '').join('');
  const score = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
  return { text, score };
}

/* ---------------- 入口 ---------------- */

/**
 * 识别一张页面（PNG）。
 * @param {Buffer} pngBuffer
 * @param {{layout?:'auto'|'horizontal'|'vertical'}} [opts]
 */
async function recognize(pngBuffer, opts) {
  const o = opts || {};
  const img = decodePng(pngBuffer);
  const { detSession: det, recSession: rec } = await sessions();

  const { tensor, w: dw, h: dh } = detTensor(img);
  let pred = null;
  let boxes;
  try {
    const detOut = await det.run({ x: tensor });
    pred = detOut[Object.keys(detOut)[0]];
    const dims = pred.dims;            // [1,1,ph,pw]
    const ph = dims[2], pw = dims[3];
    boxes = detBoxes(pred.data, pw, ph, dw / img.w, dh / img.h, img.w, img.h);
    boxes = mergeBoxes(boxes);
  } finally {
    release(tensor);
    release(pred);
  }

  // 识别每一段
  const chars = loadDict();
  const recs = [];
  for (const b of boxes) {
    const crop = recCrop(img, b);
    const inp = await recTensor(crop.resized, crop.width);
    let o0 = null;
    let text = '', score = 0;
    try {
      const out = await rec.run({ x: inp });
      o0 = out[Object.keys(out)[0]];
      const dimsR = o0.dims;            // [1, T, C]
      const T = dimsR[1], C = dimsR[2];
      const decoded = ctcDecode(o0.data, T, C, chars);
      text = decoded.text;
      score = decoded.score;
    } finally {
      release(inp);
      release(o0);
    }
    if (!text.trim() || score < BOX_SCORE_THRESH) continue;
    recs.push({ box: [b.x, b.y, b.w, b.h], text, score: Number(score.toFixed(4)) });
  }

  const { mode, lines } = readingOrder(recs.map(r => ({ ...r, x: r.box[0], y: r.box[1], w: r.box[2], h: r.box[3] })), o.layout);
  const ordered = [];
  for (const line of lines) for (const it of line.items) ordered.push({ box: it.box, text: it.text, score: it.score });

  return {
    width: img.w,
    height: img.h,
    layout: mode,
    boxes: ordered,
    text: lines.map(l => l.items.map(i => i.text).join('')).join('\n')
  };
}

function warmup() { return sessions(); }

module.exports = { recognize, warmup, decodePng, _detBoxes: detBoxes, _mergeBoxes: mergeBoxes, _detectBands: detectBands, _models: { DET_MODEL, REC_MODEL, DICT_FILE } };
