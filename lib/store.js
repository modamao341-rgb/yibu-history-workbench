'use strict';

/**
 * 史料库数据层：以本地 Markdown 文件为唯一事实来源。
 *
 * 目录结构：
 *   库根目录/
 *     史料/            每条史料一个 .md 文件
 *     _state/          附属状态（可随时由 md 重建）
 *       topics.json    专题元数据
 *       logs.json      操作日志
 *       cards.json     人物/地名索引卡片
 *       settings.json  应用设置（含用户自定义年号）
 *       history/       笔记/正文修改历史
 */

const fs = require('fs');
const path = require('path');
const nianhao = require('./nianhao');
const md = require('./md');
const textflow = require('./textflow');

let ROOT = null;
let SRC_DIR = null;
let STATE_DIR = null;
let ATTACH_DIR = null;
let ORIG_DIR = null;
let OCR_DIR = null;
let EVID_DIR = null;

const state = {
  topics: [],
  logs: [],
  cards: [],
  settings: {}
};

const fileCache = new Map(); // 文件 → { mtimeMs, rec }
const evidenceCache = new Map(); // 论据状态文件 → { mtimeMs, size, state }
let index = new Map();       // id → 文件名

/* ---------------- 基础工具 ---------------- */

function now() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function newId() {
  return 'S' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 6).toUpperCase();
}

function sanitize(name) {
  return String(name || '').replace(/[\\/:*?"<>|\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
}

function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); }

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}

function writeJson(file, data) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

/* ---------------- 初始化 ---------------- */

function init(baseDir) {
  ROOT = baseDir;
  SRC_DIR = path.join(ROOT, '史料');
  STATE_DIR = path.join(ROOT, '_state');
  ATTACH_DIR = path.join(ROOT, '_attachments');
  ORIG_DIR = path.join(ROOT, '_originals');
  OCR_DIR = path.join(STATE_DIR, 'ocr');
  EVID_DIR = path.join(STATE_DIR, 'evidence');
  ensureDir(SRC_DIR);
  ensureDir(path.join(STATE_DIR, 'history'));
  ensureDir(ATTACH_DIR);
  ensureDir(ORIG_DIR);
  ensureDir(OCR_DIR);
  ensureDir(EVID_DIR);

  state.topics = readJson(path.join(STATE_DIR, 'topics.json'), []);
  state.logs = readJson(path.join(STATE_DIR, 'logs.json'), []);
  state.cards = readJson(path.join(STATE_DIR, 'cards.json'), []);
  state.settings = readJson(path.join(STATE_DIR, 'settings.json'), {});
  if (!state.settings.exportWithHighlights) state.settings.exportWithHighlights = true;
  nianhao.setHiddenGroups(state.settings.hiddenGroups || []);

  rebuildIndex();
  return info();
}

function rebuildIndex() {
  index = new Map();
  fileCache.clear();
  evidenceCache.clear();
  for (const f of fs.readdirSync(SRC_DIR)) {
    if (!f.toLowerCase().endsWith('.md')) continue;
    const rec = parseFile(f);
    if (rec && rec.id) index.set(rec.id, f);
  }
}

function info() {
  let sources = 0;
  let evidence = 0;
  for (const fname of index.values()) {
    const rec = parseFile(fname);
    if (!rec) continue;
    if (rec.kind === 'evidence') evidence++;
    else sources++;
  }
  return {
    root: ROOT,
    total: sources,
    sources,
    evidence,
    topics: state.topics.length,
    cards: state.cards.length,
    logs: state.logs.length
  };
}

/* ---------------- 文件读写 ---------------- */

function parseFile(fname) {
  const full = path.join(SRC_DIR, fname);
  try {
    const st = fs.statSync(full);
    const hit = fileCache.get(fname);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.rec;
    const rec = md.parse(fs.readFileSync(full, 'utf8'));
    fileCache.set(fname, { mtimeMs: st.mtimeMs, rec });
    return rec;
  } catch (e) {
    return null;
  }
}

function fileNameFor(rec) {
  const base = sanitize(rec.title || rec.reignRaw || '未命名史料') || '未命名史料';
  return `${base}_${rec.id}.md`;
}

function writeRecord(rec, isNew) {
  const oldName = index.get(rec.id);
  const fname = fileNameFor(rec);
  const full = path.join(SRC_DIR, fname);
  fs.writeFileSync(full, md.serialize(rec), 'utf8');
  if (oldName && oldName !== fname) {
    try { fs.unlinkSync(path.join(SRC_DIR, oldName)); } catch (e) { /* ignore */ }
  }
  index.set(rec.id, fname);
  fileCache.delete(fname);
  if (oldName && oldName !== fname) fileCache.delete(oldName);
  if (isNew) {
    addLog({ sourceId: rec.id, title: rec.title, action: '新增史料', detail: rec.reignRaw || '' });
  }
  return rec;
}

/* ---------------- 史料 CRUD ---------------- */

function getRecord(id) {
  const fname = index.get(id);
  if (!fname) throw new Error('史料不存在：' + id);
  const rec = parseFile(fname);
  if (!rec) throw new Error('史料文件读取失败：' + id);
  const out = JSON.parse(JSON.stringify(withLunar(rec)));
  // 论据文献：OCR / 文字层导入的正文额外提供按段排版，旧记录无需重新导入；
  // MinerU 输出本身已是按段落/标题/表格/插图分块的结构化 Markdown，保留原貌、仅剔除参考文献/脚注供洁净阅读
  if (out.kind === 'evidence' && out.body && (out.ocr || /〔第\s*\d+\s*页〕/.test(out.body) || /(^|\n)\s*(?:#{1,6}\s*)?(参考文献|注释|注釋|尾注)\s*(\n|$)/.test(out.body) || /!\[[^\]]*\]\([^)]+\)/.test(out.body) || /(^|\n)\s*\|.+\|\s*(\n|$)/.test(out.body))) {
    const isStructured = !!(out.ocr && /^mineru/i.test(String(out.ocr.engine || '')));
    out.bodyFlow = isStructured ? out.body : textflow.flowText(out.body);
    out.bodyRead = textflow.stripExtracted(out.bodyFlow);
  }
  return out;
}

/** 记录纪年所属年号分组（中国） */
function reignGroupOf(raw) {
  if (!raw) return '中国';
  const r = nianhao.convert(raw, customYears());
  return r.reignGroup || '中国';
}

/** 旧文件没有 农历纪年 字段时即时补算（不改写磁盘、也不改动缓存对象） */
function withLunar(rec) {
  if (rec.lunarText || rec.ceYear == null || rec.ceMonth == null || rec.ceDay == null) return rec;
  const sl = nianhao.solarLunar(rec.ceYear, rec.ceMonth, rec.ceDay, customYears(), reignGroupOf(rec.reignRaw));
  return sl.ok ? Object.assign({}, rec, { lunarText: sl.text, lunar: sl.lunar }) : rec;
}

function saveSource(payload) {
  const isNew = !payload.id || !index.has(payload.id);
  const rec = isNew ? md.emptyRecord() : getRecord(payload.id);
  rec.id = isNew ? newId() : rec.id;
  rec.addedAt = isNew ? now() : (rec.addedAt || now()); // 添加时间不可手动修改
  rec.updatedAt = now();
  rec.title = (payload.title || '').trim();
  rec.kind = payload.kind === 'evidence' ? 'evidence' : (rec.kind || 'source');
  rec.docType = payload.docType == null ? (rec.docType || '') : String(payload.docType).trim();
  rec.authors = payload.authors == null ? (rec.authors || '') : String(payload.authors).trim();
  rec.year = payload.year == null ? (rec.year || '') : String(payload.year).trim();
  rec.venue = payload.venue == null ? (rec.venue || '') : String(payload.venue).trim();
  rec.volume = payload.volume == null ? (rec.volume || '') : String(payload.volume).trim();
  rec.citePages = payload.citePages == null ? (rec.citePages || '') : String(payload.citePages).trim();
  rec.doi = payload.doi == null ? (rec.doi || '') : String(payload.doi).trim();
  rec.researchName = payload.researchName == null ? (rec.researchName || '') : String(payload.researchName).trim();
  rec.keywords = Array.isArray(payload.keywords) ? payload.keywords.map(s => String(s).trim()).filter(Boolean) : (rec.keywords || []);
  rec.relatedSourceIds = Array.isArray(payload.relatedSourceIds)
    ? payload.relatedSourceIds.filter(Boolean)
    : (rec.relatedSourceIds || []);
  rec.reignRaw = (payload.reignRaw || '').trim();
  rec.ceYear = payload.ceYear == null || payload.ceYear === '' ? null : Number(payload.ceYear);
  rec.ceMonth = payload.ceMonth == null || payload.ceMonth === '' ? null : Number(payload.ceMonth);
  rec.ceDay = payload.ceDay == null || payload.ceDay === '' ? null : Number(payload.ceDay);
  if (rec.ceYear == null) { rec.ceMonth = null; rec.ceDay = null; }   // 清空公历年时一并清空月日
  // 公历 → 农历（详情页显示、列表摘要与导出都用这一份，避免各处重复推算）
  rec.lunarText = '';
  rec.lunar = null;
  if (rec.ceYear != null && rec.ceMonth != null && rec.ceDay != null) {
    const sl = nianhao.solarLunar(rec.ceYear, rec.ceMonth, rec.ceDay, customYears(), reignGroupOf(rec.reignRaw));
    if (sl.ok) { rec.lunarText = sl.text; rec.lunar = sl.lunar; }
  }
  rec.source = (payload.source || '').trim();
  rec.categories = (payload.categories || []).map(s => String(s).trim()).filter(Boolean);
  rec.topics = (payload.topics || []).map(s => String(s).trim()).filter(Boolean);
  rec.status = payload.status || '未整理';
  if (payload.body != null) rec.body = String(payload.body);
  if (payload.note != null) rec.note = String(payload.note);

  rec.topics.forEach(ensureTopic);
  const isEvidence = rec.kind === 'evidence';
  const detail = payload.logDetail || (isNew ? '' : '字段更新');
  if (!isNew) {
    rec.log = (rec.log || []).concat([{ time: now(), action: payload.action || (isEvidence ? '编辑论据' : '编辑史料'), detail }]);
  } else {
    rec.log = [{ time: rec.addedAt, action: isEvidence ? '新增论据' : '新增史料', detail: rec.reignRaw || '' }];
  }
  writeRecord(rec, isNew);
  persistTopics();
  return summary(rec);
}

/**
 * 只更新正文（用于导入后补入图片、批量修订等），保留题录与附件不变。
 */
function updateBody(id, body, action, detail) {
  const rec = getRecord(id);
  rec.body = String(body == null ? '' : body);
  rec.updatedAt = now();
  rec.log = (rec.log || []).concat([{ time: rec.updatedAt, action: action || '编辑正文', detail: detail || '' }]);
  writeRecord(rec, false);
  return summary(rec);
}

function deleteSources(ids) {
  let n = 0;
  for (const id of ids) {
    const fname = index.get(id);
    if (!fname) continue;
    try { fs.unlinkSync(path.join(SRC_DIR, fname)); n++; } catch (e) { /* ignore */ }
    index.delete(id);
    fileCache.delete(fname);
    try { fs.unlinkSync(path.join(STATE_DIR, 'history', id + '.json')); } catch (e) { /* ignore */ }
    try { fs.rmSync(path.join(ATTACH_DIR, id), { recursive: true, force: true }); } catch (e) { /* ignore */ }
    try { fs.rmSync(path.join(ORIG_DIR, id), { recursive: true, force: true }); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(path.join(OCR_DIR, id + '.json')); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(path.join(EVID_DIR, id + '.json')); } catch (e) { /* ignore */ }
    evidenceCache.delete(path.join(EVID_DIR, id + '.json'));
    addLog({ sourceId: id, title: '', action: '删除史料', detail: '' });
  }
  return n;
}

/* ---------------- 图片附件 ---------------- */

function attachDir(sourceId) {
  return path.join(ATTACH_DIR, sourceId);
}

/**
 * 保存图片附件（二进制 Buffer）到史料的附件目录。
 * filename 仅作显示名，实际存储文件名自动加时间戳防冲突。
 */
function saveAttachment(sourceId, filename, buffer) {
  if (!index.has(sourceId)) throw new Error('史料不存在：' + sourceId);
  const dir = attachDir(sourceId);
  ensureDir(dir);
  const ext = (path.extname(filename || '').toLowerCase().match(/\.(png|jpe?g|gif|webp|bmp|svg)$/i) || [, 'png'])[1];
  const stamp = Date.now().toString(36).toUpperCase();
  const safe = sanitize(path.basename(filename, path.extname(filename))).slice(0, 30) || '图片';
  const fname = `${safe}_${stamp}.${ext}`;
  fs.writeFileSync(path.join(dir, fname), buffer);

  // 在 frontmatter 中登记
  const rec = getRecord(sourceId);
  rec.attachments = (rec.attachments || []).concat([fname]);
  rec.updatedAt = now();
  rec.log = (rec.log || []).concat([{ time: now(), action: '添加图片附件', detail: fname }]);
  writeRecord(rec, false);
  return { filename: fname, count: rec.attachments.length };
}

function deleteAttachment(sourceId, filename) {
  const rec = getRecord(sourceId);
  rec.attachments = (rec.attachments || []).filter(f => f !== filename);
  rec.updatedAt = now();
  rec.log = (rec.log || []).concat([{ time: now(), action: '删除图片附件', detail: filename }]);
  writeRecord(rec, false);
  try { fs.unlinkSync(path.join(attachDir(sourceId), filename)); } catch (e) { /* ignore */ }
  return { count: rec.attachments.length };
}

function listAttachments(sourceId) {
  const dir = attachDir(sourceId);
  if (!fs.existsSync(dir)) return [];
  const rec = index.has(sourceId) ? getRecord(sourceId) : { attachments: [] };
  const known = new Set(rec.attachments || []);
  return fs.readdirSync(dir)
    .filter(f => known.has(f))
    .map(f => {
      const st = fs.statSync(path.join(dir, f));
      return { filename: f, size: st.size, mtime: st.mtime.toISOString() };
    });
}

/* ---------------- OCR（PDF / 图像导入与精校） ---------------- */

function ocrDir(id) { return path.join(OCR_DIR, id + '.json'); }
function originalDir(id) { return path.join(ORIG_DIR, id); }

/** 复制原始文件进库（此时尚未建史料），返回待提交的导入项 */
function ocrPrepare(paths) {
  const out = [];
  for (const p of paths || []) {
    const ext = path.extname(p).toLowerCase();
    if (!['.pdf', '.png', '.jpg', '.jpeg', '.bmp', '.webp'].includes(ext)) {
      throw new Error('不支持的格式：' + path.basename(p) + '（可用 PDF / PNG / JPG / WebP / BMP）');
    }
    const id = newId();
    const dir = originalDir(id);
    ensureDir(dir);
    const raw = path.basename(p);
    const stem = sanitize(path.basename(raw, ext)) || 'origin';
    const file = stem + ext;                      // 保留扩展名（精校据此判断 PDF / 图片）
    fs.copyFileSync(p, path.join(dir, file));
    out.push({
      id, file,
      kind: ext === '.pdf' ? 'pdf' : 'image',
      size: fs.statSync(path.join(dir, file)).size
    });
  }
  return out;
}

/** 放弃一次未完成的导入（删掉已复制的原件与暂存的插图附件） */
function ocrDiscard(id) {
  try { fs.rmSync(originalDir(id), { recursive: true, force: true }); } catch (e) { /* ignore */ }
  try { fs.unlinkSync(ocrDir(id)); } catch (e) { /* ignore */ }
  if (!index.has(id)) {
    try { fs.rmSync(attachDir(id), { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  return true;
}

let ocrStageSeq = 0;

/**
 * OCR 解析期间（ocrCommit 入库前）把识别出的文档插图暂存到 _attachments/<id>/。
 * 若用户取消或失败，ocrDiscard 会一并清理该目录；入库时由 ocrCommit 写入 frontmatter.图片附件。
 */
function ocrStageAttachment(sourceId, filename, buffer) {
  if (!sourceId || !fs.existsSync(originalDir(sourceId))) throw new Error('OCR 导入任务已失效');
  if (!buffer || !buffer.length) throw new Error('插图内容为空');
  const dir = attachDir(sourceId);
  ensureDir(dir);
  const ext = (path.extname(filename || '').toLowerCase().match(/\.(png|jpe?g|gif|webp|bmp|svg)$/i) || [, 'png'])[1];
  const stamp = Date.now().toString(36).toUpperCase();
  const seq = (++ocrStageSeq % 1296).toString(36).toUpperCase().padStart(2, '0');
  const safe = sanitize(path.basename(filename || '插图', path.extname(filename || ''))).slice(0, 26) || '插图';
  const fname = `${safe}_${stamp}${seq}.${ext}`;
  fs.writeFileSync(path.join(dir, fname), buffer);
  return { filename: fname };
}

function isStructuredPages(list, engine) {
  if (/^mineru/i.test(String(engine || ''))) return true;
  return (list || []).some(p => Array.isArray(p && p.boxes) && p.boxes.some(b => b && b.blockType));
}

/** 统一页数据：有行框/块框时正文按序重组，避免 text 与 boxes 不同步 */
function normalizePages(list, opts) {
  const structured = !!(opts && opts.structured);
  return (list || []).map(x => {
    const boxes = (x.boxes || []).map(b => {
      const item = { text: b.text || '', score: b.score || 0, box: b.box || null };
      if (b && b.blockType) item.blockType = String(b.blockType);
      return item;
    });
    const joiner = (structured || boxes.some(b => b.blockType)) ? '\n\n' : '\n';
    const text = boxes.length ? boxes.map(b => b.text).join(joiner) : String(x.text || '');
    return {
      width: x.width || null, height: x.height || null, layout: x.layout || null,
      text, boxes
    };
  });
}

/** 页文本拼成 Markdown 正文（〔第 N 页〕标记供精校界面拆页）
 *  opts.flow = true：论据文献按自然段合并硬折行，避免“一行一段”影响阅读
 *  opts.structured = true：MinerU 已输出完整段落/标题/表格/插图 Markdown，直接保留结构 */
function buildOcrBody(pages, opts) {
  const raw = (pages || []).map((p, i) => `〔第 ${i + 1} 页〕\n\n${String(p.text || '').trim()}`).join('\n\n');
  if (opts && opts.structured) return raw;
  return (opts && opts.flow) ? textflow.flowText(raw) : raw;
}

/** 没有 ocr.json 时（如手工拷入文件）按正文分页标记还原页文本 */
function splitOcrBody(body) {
  const text = String(body || '');
  const re = /〔第\s*(\d+)\s*页〕/g;
  const hits = [];
  let m;
  while ((m = re.exec(text))) hits.push({ start: m.index, end: m.index + m[0].length });
  if (!hits.length) return text.trim() ? [{ text: text.trim(), boxes: [] }] : [];
  const pages = [];
  for (let i = 0; i < hits.length; i++) {
    const stop = i + 1 < hits.length ? hits[i + 1].start : text.length;
    pages.push({ text: text.slice(hits[i].end, stop).trim(), boxes: [] });
  }
  return pages;
}

function ocrCommit(payload) {
  const p = payload || {};
  if (!p.id || !fs.existsSync(originalDir(p.id))) throw new Error('OCR 导入已失效，请重新导入');
  if (index.has(p.id)) throw new Error('该 OCR 导入已入库，请勿重复提交');
  const engine = p.engine || 'ppocr-v5';
  const structured = isStructuredPages(p.pages, engine);
  const pages = normalizePages(p.pages, { structured });
  const rec = md.emptyRecord();
  rec.id = p.id;
  rec.kind = p.kind === 'evidence' ? 'evidence' : 'source';
  rec.addedAt = now();
  rec.updatedAt = rec.addedAt;
  rec.title = (p.title || path.basename(p.file || '未命名', path.extname(p.file || ''))).trim();
  rec.source = p.source || `OCR 导入：${p.file || ''}`;
  rec.status = '未整理';
  rec.body = buildOcrBody(pages, { flow: rec.kind === 'evidence', structured });
  rec.originalFile = p.file || '';
  rec.ocr = { engine, layout: p.layout || 'auto', pages: pages.length };
  if (Array.isArray(p.attachments) && p.attachments.length) {
    rec.attachments = Array.from(new Set(p.attachments.map(x => String(x || '').trim()).filter(Boolean)));
  }
  const doc = p.doc || {};
  rec.docType = String(doc.docType || '').trim();
  rec.authors = String(doc.authors || '').trim();
  rec.year = String(doc.year || '').trim();
  rec.venue = String(doc.venue || '').trim();
  rec.volume = String(doc.volume || '').trim();
  rec.citePages = String(doc.citePages || '').trim();
  rec.doi = String(doc.doi || '').trim();
  const isMineru = /^mineru/i.test(engine);
  const actLabel = isMineru
    ? (rec.kind === 'evidence' ? 'MinerU 导入论据' : 'MinerU 导入')
    : (rec.kind === 'evidence' ? 'OCR 导入论据' : 'OCR 导入');
  const attDetail = rec.attachments && rec.attachments.length ? ` · 插图 ${rec.attachments.length} 张` : '';
  rec.log = [{ time: rec.addedAt, action: actLabel, detail: `${p.file || ''} · ${pages.length} 页${attDetail}` }];
  writeRecord(rec, true);
  writeJson(ocrDir(rec.id), { engine: rec.ocr.engine, layout: rec.ocr.layout, originalFile: rec.originalFile, pages });
  addLog({ sourceId: rec.id, title: rec.title, action: actLabel, detail: `${pages.length} 页${attDetail}` });
  return summary(rec);
}

function ocrGet(id) {
  const rec = getRecord(id);
  let data = null;
  try { data = JSON.parse(fs.readFileSync(ocrDir(id), 'utf8')); } catch (e) { data = null; }
  const pages = data && Array.isArray(data.pages) && data.pages.length ? data.pages : splitOcrBody(rec.body);
  return {
    id,
    kind: rec.kind || 'source',
    title: rec.title,
    authors: rec.authors || '',
    year: rec.year || '',
    venue: rec.venue || '',
    docType: rec.docType || '',
    body: rec.body,
    originalFile: rec.originalFile || (data && data.originalFile) || '',
    engine: (data && data.engine) || (rec.ocr && rec.ocr.engine) || 'ppocr-v5',
    layout: (data && data.layout) || (rec.ocr && rec.ocr.layout) || 'auto',
    pages
  };
}

/** 精校保存：回写正文（〔第 N 页〕分页）与页框数据 */
function ocrSave(payload) {
  const p = payload || {};
  const id = p.id;
  if (!index.has(id)) throw new Error('记录不存在：' + id);
  const rec = getRecord(id);
  const engine = (rec.ocr && rec.ocr.engine) || 'ppocr-v5';
  const structured = isStructuredPages(p.pages, engine);
  const pages = normalizePages(p.pages, { structured });
  rec.body = buildOcrBody(pages, { flow: rec.kind === 'evidence', structured });
  rec.ocr = {
    engine,
    layout: p.layout || (rec.ocr && rec.ocr.layout) || 'auto',
    pages: pages.length
  };
  rec.updatedAt = now();
  rec.log = (rec.log || []).concat([{ time: rec.updatedAt, action: '精校 OCR 文本', detail: `${pages.length} 页` }]);
  writeRecord(rec, false);
  writeJson(ocrDir(id), { engine: rec.ocr.engine, layout: rec.ocr.layout, originalFile: rec.originalFile || '', pages });
  return summary(rec);
}

/** 原始文件绝对路径（只允许库内 _originals/<id>/<文件名>，供 original:// 协议使用） */
function originalPath(id, file) {
  if (!/^[Ss][A-Za-z0-9]+$/.test(String(id || ''))) throw new Error('非法史料 ID');
  let dir = originalDir(id);
  if (!fs.existsSync(dir) && fs.existsSync(ORIG_DIR)) {
    // Chromium 会把 host 形态的 ID 转小写，这里按真实目录名回找
    const hit = fs.readdirSync(ORIG_DIR).find(d => d.toLowerCase() === String(id).toLowerCase());
    if (hit) dir = path.join(ORIG_DIR, hit);
  }
  const name = path.basename(String(file || ''));
  const full = path.join(dir, name);
  if (!full.startsWith(dir + path.sep)) throw new Error('非法文件路径');
  if (!fs.existsSync(full)) throw new Error('原始文件不存在');
  return full;
}

/* ---------------- 论据库：子论据摘录 ---------------- */

function excerptsFile(id) { return path.join(EVID_DIR, id + '.json'); }

function readEvidenceState(id) {
  const file = excerptsFile(id);
  let st = null;
  try { st = fs.statSync(file); } catch (e) { return { excerpts: [], refs: [], analysis: null }; }
  const hit = evidenceCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.state;
  const d = readJson(file, {});
  const state = Array.isArray(d) ? { excerpts: d, refs: [], analysis: null } : {
    excerpts: Array.isArray(d && d.excerpts) ? d.excerpts : [],
    refs: Array.isArray(d && d.refs) ? d.refs : [],
    analysis: (d && d.analysis) || null
  };
  evidenceCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, state });
  return state;
}

function writeEvidenceState(id, st) {
  const file = excerptsFile(id);
  writeJson(file, {
    excerpts: (st && st.excerpts) || [],
    refs: (st && st.refs) || [],
    analysis: (st && st.analysis) || null
  });
  evidenceCache.delete(file);
}

function readExcerpts(id) { return readEvidenceState(id).excerpts; }
function writeExcerpts(id, arr) {
  const st = readEvidenceState(id);
  st.excerpts = arr;
  writeEvidenceState(id, st);
}
function listExcerpts(id) {
  if (!index.has(id)) throw new Error('论据不存在：' + id);
  return readExcerpts(id);
}

function saveExcerpt(sourceId, payload) {
  const rec = index.has(sourceId) ? getRecord(sourceId) : null;
  if (!rec) throw new Error('论据不存在：' + sourceId);
  const arr = readExcerpts(sourceId);
  const stamp = now();
  let ex;
  if (payload && payload.id) {
    ex = arr.find(x => x.id === payload.id);
    if (!ex) throw new Error('子论据不存在：' + payload.id);
  } else {
    ex = {
      id: 'E' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 6).toUpperCase(),
      createdAt: stamp
    };
    arr.unshift(ex);
  }
  ex.text = String(payload.text || '').trim();
  ex.page = payload.page == null || payload.page === '' ? null : Number(payload.page);
  ex.box = Array.isArray(payload.box) && payload.box.length === 4 ? payload.box : null;
  ex.note = String(payload.note || '');
  ex.topics = (payload.topics || []).map(s => String(s).trim()).filter(Boolean);
  ex.sourceIds = (payload.sourceIds || []).filter(Boolean);
  ex.updatedAt = stamp;
  ex.topics.forEach(ensureTopic);
  writeExcerpts(sourceId, arr);

  rec.updatedAt = stamp;
  rec.log = (rec.log || []).concat([{
    time: stamp,
    action: payload.id ? '编辑子论据' : '新增子论据',
    detail: ex.page == null ? '' : `第 ${ex.page} 页`
  }]);
  writeRecord(rec, false);
  addLog({ sourceId, title: rec.title, action: payload.id ? '编辑子论据' : '新增子论据', detail: ex.text.slice(0, 40) });
  return ex;
}

function deleteExcerpt(sourceId, excerptId) {
  const rec = index.has(sourceId) ? getRecord(sourceId) : null;
  if (!rec) throw new Error('论据不存在：' + sourceId);
  const arr = readExcerpts(sourceId);
  const next = arr.filter(x => x.id !== excerptId);
  if (next.length === arr.length) throw new Error('子论据不存在');
  writeExcerpts(sourceId, next);
  rec.updatedAt = now();
  rec.log = (rec.log || []).concat([{ time: rec.updatedAt, action: '删除子论据', detail: '' }]);
  writeRecord(rec, false);
  return true;
}

/** 查询哪些论据文献（含子论据）引用或关联了指定史料 */
function listBacklinks(sourceId) {
  if (!sourceId) return [];
  const out = [];
  for (const rec of loadAll()) {
    if (rec.kind !== 'evidence') continue;
    const direct = (rec.relatedSourceIds || []).includes(sourceId);
    const exs = readExcerpts(rec.id).filter(ex => (ex.sourceIds || []).includes(sourceId));
    if (!direct && !exs.length) continue;
    const s = summary(rec);
    out.push({
      id: rec.id,
      title: s.title,
      docType: rec.docType || '',
      authors: rec.authors || '',
      year: rec.year || '',
      venue: rec.venue || '',
      updatedAt: rec.updatedAt || '',
      direct,
      excerpts: exs.map(ex => ({
        id: ex.id,
        page: ex.page,
        text: String(ex.text || '').slice(0, 140),
        note: ex.note || ''
      }))
    });
  }
  out.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  return out;
}

/* ---------------- 论据库：自动识别题录 / 引用文献 ---------------- */

const reference = require('./reference');

function listReferences(id) {
  if (!index.has(id)) throw new Error('论据不存在：' + id);
  return readEvidenceState(id).refs;
}

function evidenceAnalysis(id) {
  if (!index.has(id)) throw new Error('论据不存在：' + id);
  return readEvidenceState(id).analysis;
}

function updateReference(id, refId, patch) {
  const st = readEvidenceState(id);
  const ref = st.refs.find(x => x.id === refId);
  if (!ref) throw new Error('引用条目不存在');
  if (patch.status) ref.status = patch.status;
  if (patch.matchedKind != null) ref.matchedKind = patch.matchedKind;
  if (patch.matchedId != null) ref.matchedId = patch.matchedId;
  writeEvidenceState(id, st);
  return ref;
}

function createEvidenceFromReference(id, refId) {
  const st = readEvidenceState(id);
  const ref = st.refs.find(x => x.id === refId);
  if (!ref) throw new Error('引用条目不存在');
  if (ref.matchedId && index.has(ref.matchedId)) return getRecord(ref.matchedId);
  const parent = getRecord(id);
  const created = saveSource({
    kind: 'evidence',
    title: (ref.title || ref.raw || '未命名文献').slice(0, 80),
    authors: ref.authors || '',
    year: ref.year || '',
    venue: ref.venue || '',
    body: '',
    note: `由《${parent.title || '未命名文献'}》的参考文献自动收录`,
    source: ''
  });
  ref.status = 'created';
  ref.matchedKind = 'evidence';
  ref.matchedId = created.id;
  writeEvidenceState(id, st);
  return getRecord(created.id);
}

/** 自动识别：题录、研究名称、关键词、参考文献与专题建议 */
function analyzeEvidence(id) {
  const rec = getRecord(id);
  if (rec.kind !== 'evidence') throw new Error('只能对论据文献做自动识别');
  let pages = [];
  try { pages = ocrGet(id).pages || []; } catch (e) { pages = []; }
  const topicNames = state.topics.map(t => t.name);
  const universe = loadAll()
    .filter(r => r.id !== id && (r.kind === 'evidence' || r.kind === 'source'))
    .map(r => ({ id: r.id, kind: r.kind || 'source', title: r.title || '', authors: r.authors || '', year: r.year || '' }));

  const analysis = reference.analyze(rec, pages, topicNames, universe);

  // 保留人工处理过的引用状态（忽略 / 已关联 / 已收录）
  const old = readEvidenceState(id).refs || [];
  for (const r of analysis.refs) {
    const prev = old.find(x => reference.norm(x.title) === reference.norm(r.title));
    if (prev && prev.status && prev.status !== 'unmatched') {
      r.status = prev.status;
      r.matchedKind = prev.matchedKind || r.matchedKind;
      r.matchedId = prev.matchedId || r.matchedId;
    }
  }

  const meta = analysis.meta;
  const stem = rec.originalFile ? path.basename(rec.originalFile, path.extname(rec.originalFile)) : '';
  if ((!rec.title || (stem && rec.title === stem)) && meta.title) rec.title = meta.title;
  if (!rec.authors && meta.authors) rec.authors = meta.authors;
  if (!rec.year && meta.year) rec.year = meta.year;
  if (!rec.venue && meta.venue) rec.venue = meta.venue;
  if (!rec.researchName && meta.researchName) rec.researchName = meta.researchName;
  if (meta.keywords.length) rec.keywords = meta.keywords.slice();   // 重新识别时以本次结果为准，避免旧误识别累积
  const autoTopics = analysis.topics.filter(t => t.score >= 0.99).map(t => t.name);
  if (autoTopics.length) rec.topics = Array.from(new Set([...(rec.topics || []), ...autoTopics]));

  rec.updatedAt = now();
  rec.log = (rec.log || []).concat([{
    time: rec.updatedAt,
    action: '自动识别题录与引用文献',
    detail: `${analysis.refs.length} 条引用 · ${analysis.topics.length} 个专题建议`
  }]);
  writeRecord(rec, false);

  const st = readEvidenceState(id);
  st.analysis = analysis;
  st.refs = analysis.refs;
  writeEvidenceState(id, st);
  addLog({ sourceId: id, title: rec.title, action: '自动识别题录与引用文献', detail: `${analysis.refs.length} 条引用` });
  return { record: summary(rec), analysis };
}

function loadAll() {
  const out = [];
  for (const [id, fname] of index) {
    const rec = parseFile(fname);
    if (rec) out.push(rec);
  }
  return out;
}

/** 记录的公历日期 → 农历文本（旧文件没有存 lunarText 时即时推算） */
function lunarTextOf(rec) {
  if (rec.lunarText) return rec.lunarText;
  if (rec.ceYear == null || rec.ceMonth == null || rec.ceDay == null) return '';
  const sl = nianhao.solarLunar(rec.ceYear, rec.ceMonth, rec.ceDay, customYears(), reignGroupOf(rec.reignRaw));
  return sl.ok ? sl.text : '';
}

/** 列表摘要只扫描正文前 4000 字符，足以覆盖 90 字预览 */
const SUMMARY_HEAD_CHARS = 4000;

/** 统计 == 标记对数（避免 match 生成整篇匹配数组） */
function countHighlightMarks(text) {
  let n = 0;
  let i = 0;
  while ((i = text.indexOf('==', i)) !== -1) { n++; i += 2; }
  return n >> 1;
}

function summary(rec) {
  const text = String(rec.body || '');
  // 列表只用到前 90 个可见字符：先截取前 4000 字符再剥高亮/压空白，
  // 避免每次列表查询都对整篇（可能几十 KB）正文做正则替换。
  const head = text.length > SUMMARY_HEAD_CHARS ? text.slice(0, SUMMARY_HEAD_CHARS) : text;
  const plain = md.stripHighlights(head).replace(/\s+/g, ' ').trim();
  const evidence = rec.kind === 'evidence';
  const exs = evidence ? readExcerpts(rec.id) : [];
  return {
    id: rec.id,
    kind: rec.kind || 'source',
    title: rec.title || (plain.slice(0, 18) + (plain.length > 18 ? '…' : '')) || (evidence ? '未命名文献' : '未命名史料'),
    docType: rec.docType || '',
    authors: rec.authors || '',
    year: rec.year || '',
    venue: rec.venue || '',
    volume: rec.volume || '',
    citePages: rec.citePages || '',
    doi: rec.doi || '',
    excerptCount: evidence ? exs.length : 0,
    reignRaw: rec.reignRaw || '',
    ceYear: rec.ceYear,
    ceMonth: rec.ceMonth == null ? null : rec.ceMonth,
    ceDay: rec.ceDay == null ? null : rec.ceDay,
    lunarText: lunarTextOf(rec),
    source: rec.source || '',
    categories: rec.categories || [],
    topics: rec.topics || [],
    status: rec.status || '未整理',
    addedAt: rec.addedAt || '',
    updatedAt: rec.updatedAt || '',
    hasNote: !!(rec.note && rec.note.trim()),
    hasTopic: (rec.topics || []).length > 0,
    hasOcr: !!(rec.originalFile && rec.ocr),
    highlightCount: countHighlightMarks(text),
    excerpt: plain.slice(0, 90) || (exs[0] ? String(exs[0].text || '').slice(0, 90) : '')
  };
}

/* ---------------- 检索 ---------------- */

/** 检索用公历日期文本："1768" 或 "1768-6-11" */
function ceKeys(r) {
  if (r.ceYear == null) return '';
  return [r.ceYear, r.ceMonth, r.ceDay].filter(v => v != null).join('-');
}

/** 同一年内的次序：按月日升序，无月日的排在最后 */
function ceOrder(r) {
  return (r.ceMonth == null ? 13 : r.ceMonth) * 100 + (r.ceDay == null ? 32 : r.ceDay);
}

/** 同年内是否有日期（有日期的排前） */
function ceDatedFlag(r) { return r.ceMonth == null ? 0 : 1; }

function query(opts) {
  opts = opts || {};
  let list = loadAll();
  const kind = opts.kind || 'source';
  if (kind !== 'all') list = list.filter(r => (r.kind || 'source') === kind);
  if (Array.isArray(opts.ids) && opts.ids.length) {
    const set = new Set(opts.ids);
    list = list.filter(r => set.has(r.id));
  }
  if (opts.status && opts.status !== '全部') list = list.filter(r => (r.status || '未整理') === opts.status);
  if (opts.topic) list = list.filter(r => (r.topics || []).includes(opts.topic));
  if (opts.category) list = list.filter(r => (r.categories || []).some(c => c === opts.category || c.startsWith(opts.category + '/')));
  if (opts.yearFrom != null && opts.yearFrom !== '') {
    const y = Number(opts.yearFrom);
    list = list.filter(r => r.ceYear != null && r.ceYear >= y);
  }
  if (opts.yearTo != null && opts.yearTo !== '') {
    const y = Number(opts.yearTo);
    list = list.filter(r => r.ceYear != null && r.ceYear <= y);
  }
  const kw = String(opts.keyword || '').trim().toLowerCase();
  if (kw) {
    const scope = opts.scope || 'all';
    // 检索对齐“读者看到的文本”：剥掉高亮标记 ==词{类型}==（含跨行高亮），并抹平空白，
    // 使 OCR 正文的硬回车、行首缩进不影响检索命中。
    const norm = s => md.stripHighlights(s).replace(/\s+/g, '').toLowerCase();
    const nkw = kw.replace(/\s+/g, '');
    const hit = s => nkw.length > 0 && norm(s).includes(nkw);
    const exHit = r => r.kind === 'evidence' &&
      readExcerpts(r.id).some(ex => norm(`${ex.text || ''} ${ex.note || ''}`).includes(nkw));
    list = list.filter(r => {
      switch (scope) {
        case 'reign': return hit(r.reignRaw);
        case 'ce': return ceKeys(r).includes(kw);
        case 'source': return hit(r.source);
        case 'category': return (r.categories || []).some(hit);
        case 'topic': return (r.topics || []).some(hit);
        case 'body': return hit(r.body) || exHit(r);
        case 'note': return hit(r.note);
        default:
          return hit(r.reignRaw) || hit(r.source) || hit(r.title) || hit(r.body) || hit(r.note) ||
            hit(r.authors) || hit(r.venue) || hit(r.year) || hit(r.doi) || exHit(r) ||
            ceKeys(r).includes(kw) ||
            (r.categories || []).some(hit) || (r.topics || []).some(hit);
      }
    });
  }

  const sort = opts.sort || 'addedDesc';
  list.sort((a, b) => {
    // 公历排序：先按年，再按月日（同年内有日期的排前、无日期的排后），保证时间线/列表不错乱
    if (sort === 'ceAsc' || sort === 'ceDesc') {
      const dir = sort === 'ceAsc' ? 1 : -1;
      const y = (a.ceYear == null) === (b.ceYear == null)
        ? dir * ((a.ceYear || 0) - (b.ceYear || 0))
        : (a.ceYear == null ? 1 : -1);      // 无年份的永远排最后
      if (y) return y;
      const dated = ceDatedFlag(b) - ceDatedFlag(a);   // 同年内：有日期的固定排前（与升降序无关）
      if (dated) return dated;
      return dir * (ceOrder(a) - ceOrder(b));
    }
    if (sort === 'updatedDesc') return String(b.updatedAt).localeCompare(String(a.updatedAt));
    return String(b.addedAt).localeCompare(String(a.addedAt));
  });
  const out = list.map(summary);
  if (opts.limit) return out.slice(0, opts.limit);
  return out;
}

/* ---------------- 导入 / 导出 ---------------- */

function importFiles(paths) {
  const result = { imported: 0, skipped: 0, errors: [] };
  for (const p of paths) {
    try {
      const text = fs.readFileSync(p, 'utf8');
      const rec = md.parse(text);
      // id 冲突或缺失时生成新 id（不覆盖已有史料）
      let id = rec.id && !index.has(rec.id) ? rec.id : newId();
      rec.id = id;
      rec.addedAt = rec.addedAt || now();
      rec.updatedAt = now();
      rec.status = rec.status || '未整理';
      rec.log = (rec.log || []).concat([{ time: now(), action: '导入史料', detail: path.basename(p) }]);
      (rec.topics || []).forEach(ensureTopic);
      writeRecord(rec, false);
      result.imported++;
    } catch (e) {
      result.errors.push(`${path.basename(p)}：${e.message}`);
    }
  }
  persistTopics();
  return result;
}

function serializeSource(id, opts) {
  const rec = getRecord(id);
  return md.serialize(rec, Object.assign({}, opts, { forExport: true }));
}

function exportToFolder(ids, destDir, opts) {
  opts = opts || {};
  ensureDir(destDir);
  let n = 0;
  let assets = 0;
  const uniqueDir = base => {
    let name = base;
    let i = 1;
    while (fs.existsSync(path.join(destDir, name))) name = base.replace(/_files$/, `(${i++})_files`);
    return name;
  };
  for (const id of ids) {
    const rec = getRecord(id);
    let text = md.serialize(rec, Object.assign({}, opts, { forExport: true }));
    if (opts.withAssets !== false) {
      let folder = '';
      const copied = new Set();
      const folderOf = () => {
        if (!folder) {
          const base = (sanitize(rec.title || '未命名').slice(0, 30) || '未命名') + '_files';
          folder = uniqueDir(base);
          ensureDir(path.join(destDir, folder));
        }
        return folder;
      };
      text = text.replace(/attachment:\/\/\/?([^/\s)]+)\/([^)\s]+)/g, (m, sid, encName) => {
        if (sid !== rec.id) return m;
        let fname = encName;
        try { fname = decodeURIComponent(encName); } catch (e) { /* 保持原样 */ }
        const src = path.join(ATTACH_DIR, rec.id, fname);
        if (!fs.existsSync(src)) return m;
        const dir = folderOf();
        if (!copied.has(fname)) {
          try {
            fs.copyFileSync(src, path.join(destDir, dir, fname));
            assets++;
            copied.add(fname);
          } catch (e) {
            return m;
          }
        }
        return `./${encodeURIComponent(dir)}/${encodeURIComponent(fname)}`;
      });
    }
    let fname = fileNameFor(rec);
    let target = path.join(destDir, fname);
    let i = 1;
    while (fs.existsSync(target)) {
      target = path.join(destDir, fname.replace(/\.md$/, `(${i}).md`));
      i++;
    }
    fs.writeFileSync(target, text, 'utf8');
    n++;
  }
  return { count: n, assets };
}

/* ---------------- 专题 ---------------- */

function ensureTopic(name) {
  if (!name) return null;
  let t = state.topics.find(x => x.name === name);
  if (!t) {
    t = { id: 'T' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase(), name, desc: '', createdAt: now(), updatedAt: now() };
    state.topics.push(t);
  }
  return t;
}

function persistTopics() {
  writeJson(path.join(STATE_DIR, 'topics.json'), state.topics);
}

function listTopics() {
  const counts = {};
  for (const rec of loadAll()) {
    if (rec.kind === 'evidence') continue;   // 专题页按史料计数；论据可挂专题但不计入
    for (const t of rec.topics || []) counts[t] = (counts[t] || 0) + 1;
  }
  // 自动补齐史料中出现但未登记的专题
  let changed = false;
  for (const name of Object.keys(counts)) {
    if (!state.topics.some(t => t.name === name)) { ensureTopic(name); changed = true; }
  }
  if (changed) persistTopics();
  return state.topics
    .map(t => Object.assign({}, t, { count: counts[t.name] || 0 }))
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

function saveTopic(payload) {
  let t = payload.id ? state.topics.find(x => x.id === payload.id) : null;
  const name = String(payload.name || '').trim();
  if (!name) throw new Error('专题名称不能为空');
  if (!t) {
    if (state.topics.some(x => x.name === name)) throw new Error('已存在同名专题');
    t = { id: 'T' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase(), name, desc: '', createdAt: now(), updatedAt: now() };
    state.topics.push(t);
    addLog({ action: '创建专题', detail: name });
  } else {
    const old = t.name;
    t.name = name;
    t.desc = payload.desc || '';
    t.updatedAt = now();
    if (old !== name) {
      // 重命名：同步更新所有史料的专题归属
      for (const rec of loadAll()) {
        if ((rec.topics || []).includes(old)) {
          rec.topics = rec.topics.map(x => x === old ? name : x);
          rec.updatedAt = now();
          rec.log = (rec.log || []).concat([{ time: now(), action: '专题重命名', detail: `${old} → ${name}` }]);
          writeRecord(rec, false);
        }
      }
      state.cards.forEach(c => {
        if (Array.isArray(c.topics)) c.topics = c.topics.map(x => x === old ? name : x);
      });
      persistCards();
      addLog({ action: '专题重命名', detail: `${old} → ${name}` });
    }
  }
  persistTopics();
  return t;
}

function deleteTopic(id) {
  const t = state.topics.find(x => x.id === id);
  if (!t) throw new Error('专题不存在');
  for (const rec of loadAll()) {
    if ((rec.topics || []).includes(t.name)) {
      rec.topics = rec.topics.filter(x => x !== t.name);
      rec.updatedAt = now();
      rec.log = (rec.log || []).concat([{ time: now(), action: '移出专题', detail: t.name }]);
      writeRecord(rec, false);
    }
  }
  state.topics = state.topics.filter(x => x.id !== id);
  persistTopics();
  addLog({ action: '删除专题', detail: t.name });
  return true;
}

/** 批量添加/移除专题归属 */
function assignTopics(sourceIds, topicName, add) {
  const t = ensureTopic(topicName);
  let n = 0;
  for (const id of sourceIds) {
    const rec = getRecord(id);
    const has = (rec.topics || []).includes(topicName);
    if (add && !has) {
      rec.topics = rec.topics.concat([topicName]);
      rec.updatedAt = now();
      rec.log = (rec.log || []).concat([{ time: now(), action: '归入专题', detail: topicName }]);
      writeRecord(rec, false);
      n++;
    } else if (!add && has) {
      rec.topics = rec.topics.filter(x => x !== topicName);
      rec.updatedAt = now();
      rec.log = (rec.log || []).concat([{ time: now(), action: '移出专题', detail: topicName }]);
      writeRecord(rec, false);
      n++;
    }
  }
  if (t) t.updatedAt = now();
  persistTopics();
  return n;
}

/** 批量修改分类 / 状态 / 文献类型 */
function bulkEdit(ids, patch) {
  let n = 0;
  for (const id of ids) {
    const rec = getRecord(id);
    let changed = false;
    if (patch.categories) { rec.categories = patch.categories; changed = true; }
    if (patch.status) { rec.status = patch.status; changed = true; }
    if (patch.docType !== undefined) { rec.docType = String(patch.docType || ''); changed = true; }
    if (patch.addTopic) {
      if (!(rec.topics || []).includes(patch.addTopic)) { rec.topics = rec.topics.concat([patch.addTopic]); ensureTopic(patch.addTopic); changed = true; }
    }
    if (patch.removeTopic) {
      if ((rec.topics || []).includes(patch.removeTopic)) { rec.topics = rec.topics.filter(x => x !== patch.removeTopic); changed = true; }
    }
    if (changed) {
      rec.updatedAt = now();
      rec.log = (rec.log || []).concat([{ time: now(), action: '批量编辑', detail: JSON.stringify(patch) }]);
      writeRecord(rec, false);
      n++;
    }
  }
  persistTopics();
  return n;
}

/* ---------------- 笔记历史 ---------------- */

function historyFile(id) { return path.join(STATE_DIR, 'history', id + '.json'); }

function pushHistory(id, kind, text) {
  const file = historyFile(id);
  const arr = readJson(file, []);
  const last = arr[arr.length - 1];
  if (last && last.kind === kind && last.text === text) return arr.length;
  arr.push({ time: now(), kind, text });
  while (arr.length > 80) arr.shift();
  writeJson(file, arr);
  return arr.length;
}

function getHistory(id) { return readJson(historyFile(id), []); }

/* ---------------- 操作日志 ---------------- */

function addLog(entry) {
  state.logs.push({ time: now(), sourceId: entry.sourceId || '', title: entry.title || '', action: entry.action || '', detail: entry.detail || '' });
  while (state.logs.length > 3000) state.logs.shift();
  writeJson(path.join(STATE_DIR, 'logs.json'), state.logs);
}

function listLogs(opts) {
  opts = opts || {};
  let arr = state.logs.slice().reverse();
  if (opts.sourceId) arr = arr.filter(l => l.sourceId === opts.sourceId);
  if (opts.action) arr = arr.filter(l => l.action.includes(opts.action));
  return opts.limit ? arr.slice(0, opts.limit) : arr;
}

/* ---------------- 名词索引卡片 ---------------- */

function persistCards() { writeJson(path.join(STATE_DIR, 'cards.json'), state.cards); }

/* —— 全库扫描：某名词出现在哪些史料 —— */

/** 去掉高亮标记 ==词{类型}==，得到读者实际看到的纯文本（支持跨行高亮） */
function plainOf(text) {
  return md.stripHighlights(text);
}

/** 预计算全库每条史料的可检索纯文本（标题/正文/笔记），一次扫描多张卡片复用 */
function plainIndex(recs) {
  return (recs || loadAll()).filter(rec => rec.kind !== 'evidence').map(rec => ({
    id: rec.id,
    title: rec.title || '未命名史料',
    time: rec.updatedAt || rec.addedAt || '',
    fields: [plainOf(rec.title), plainOf(rec.body), plainOf(rec.note)]
  }));
}

/** 在预计算索引中找出名词出现的全部史料，返回可直接作为 refs 的片段（含上下文摘录） */
function hitsOf(term, idx) {
  const t = String(term || '').trim();
  if (!t) return [];
  const out = [];
  for (const e of idx) {
    let at = -1, text = '';
    for (const f of e.fields) {                 // 标题 → 正文 → 笔记，取首个出现处
      const p = f.indexOf(t);
      if (p >= 0) { at = p; text = f; break; }
    }
    if (at < 0) continue;
    const s = Math.max(0, at - 25), en = Math.min(text.length, at + t.length + 40);
    out.push({
      sourceId: e.id,
      sourceTitle: e.title,
      excerpt: text.slice(s, en).replace(/\s+/g, ' ').trim(),
      time: e.time
    });
  }
  return out;
}

/**
 * 用全库出现位置刷新一张卡片的 refs：
 *  - 补入名词实际出现、但尚未登记的史料（标 auto）
 *  - 保留人工摘录（含选中的片段），只在缺摘录时补上下文
 *  - 清理指向已删除史料、以及自动发现却已不再出现的记录
 * 返回是否有改动（调用方决定是否写盘；不改 updatedAt，避免打乱卡片排序）。
 */
function refreshCardRefs(card, idx) {
  const hits = hitsOf(card.term, idx || plainIndex());
  const hitIds = new Set(hits.map(x => x.sourceId));
  const kept = [];
  let changed = false;

  for (const r of card.refs || []) {
    if (!index.has(r.sourceId)) { changed = true; continue; }              // 史料已删除
    if (r.auto && !hitIds.has(r.sourceId)) { changed = true; continue; }   // 自动发现，现已不再出现
    kept.push(r);
  }
  for (const h of hits) {
    const old = kept.find(x => x.sourceId === h.sourceId);
    if (old) {
      if (!old.excerpt && h.excerpt) { old.excerpt = h.excerpt; changed = true; }
      if (old.sourceTitle !== h.sourceTitle) { old.sourceTitle = h.sourceTitle; changed = true; }
      continue;
    }
    kept.push({ sourceId: h.sourceId, sourceTitle: h.sourceTitle, excerpt: h.excerpt, time: h.time, auto: true });
    changed = true;
  }
  if (changed) card.refs = kept;
  return changed;
}

function listCards() {
  const idx = plainIndex();
  let dirty = false;
  for (const c of state.cards) if (refreshCardRefs(c, idx)) dirty = true;   // 打开卡片页即对齐全库
  if (dirty) persistCards();
  return state.cards.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

function saveCard(payload) {
  let c = payload.id ? state.cards.find(x => x.id === payload.id) : null;
  if (!c) {
    c = { id: 'C' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase(), term: '', type: '人名', note: '', refs: [], createdAt: now(), updatedAt: now() };
    state.cards.push(c);
  }
  c.term = String(payload.term || '').trim() || c.term;
  c.type = payload.type || c.type;
  if (payload.note != null) c.note = String(payload.note);
  if (Array.isArray(payload.refs)) c.refs = payload.refs;
  refreshCardRefs(c);            // 名词可能被改过：按当前全库出现位置重建引用
  c.updatedAt = now();
  persistCards();
  addLog({ action: '名词卡片', detail: `${c.type}：${c.term}` });
  return c;
}

function deleteCard(id) {
  state.cards = state.cards.filter(c => c.id !== id);
  persistCards();
  return true;
}

/** 为某条史料摘录一个名词，生成/合并索引卡片 */
function addCardRef(term, type, sourceId, excerpt, note) {
  const rec = getRecord(sourceId);
  let c = state.cards.find(x => x.term === term && x.type === type);
  if (!c) {
    c = { id: 'C' + Date.now().toString(36).toUpperCase() + Math.random().toString(36).slice(2, 5).toUpperCase(), term, type, note: note || '', refs: [], createdAt: now(), updatedAt: now() };
    state.cards.push(c);
  }
  if (!c.refs.some(r => r.sourceId === sourceId)) {
    c.refs.push({ sourceId, sourceTitle: rec.title || '未命名史料', excerpt: plainOf(excerpt) || '', time: now() });   // 选区里可能带高亮标记，先剥离
  }
  if (note && !c.note) c.note = note;
  refreshCardRefs(c);            // 同时收录该名词在其他史料中的出现
  c.updatedAt = now();
  persistCards();
  addLog({ sourceId, title: rec.title, action: '摘录名词', detail: `${type}：${term}` });
  return c;
}

/* ---------------- 年号库 ---------------- */

function customYears() { return state.settings.customYears || []; }

/** 已删除的内置年号分类（中国），仅隐藏、可恢复 */
function hiddenGroups() {
  const arr = state.settings.hiddenGroups;
  return Array.isArray(arr) ? arr.filter(g => g === '中国') : [];
}

function nianhaoList() {
  const custom = customYears();
  const builtin = nianhao.builtinEntries();
  const hidden = hiddenGroups();
  const visible = builtin.filter(x => !hidden.includes(x.group || '中国'));
  return {
    builtin: builtin.map(x => Object.assign({}, x, { custom: false })),
    custom: custom.map(x => Object.assign({}, x, { custom: true })),
    groups: Array.from(new Set(builtin.map(x => x.group || '中国'))),
    hidden,
    total: visible.length + custom.length
  };
}

function nianhaoDeleteGroup(group) {
  const g = String(group || '').trim();
  if (g !== '中国') throw new Error('只能删除内置分类（中国）');
  const arr = new Set(hiddenGroups());
  arr.add(g);
  state.settings.hiddenGroups = Array.from(arr);
  persistSettings();
  nianhao.setHiddenGroups(state.settings.hiddenGroups);
  addLog({ action: '删除年号分类', detail: g });
  return nianhaoList();
}

function nianhaoRestoreGroup(group) {
  const g = String(group || '').trim();
  state.settings.hiddenGroups = hiddenGroups().filter(x => x !== g);
  persistSettings();
  nianhao.setHiddenGroups(state.settings.hiddenGroups);
  addLog({ action: '恢复年号分类', detail: g });
  return nianhaoList();
}

function nianhaoAdd(payload) {
  const name = String(payload.name || '').trim();
  if (!name) throw new Error('年号名称不能为空');
  const arr = customYears();
  if (nianhao.builtinEntries().some(x => x.name === name) || arr.some(x => x.name === name)) throw new Error('年号已存在：' + name);
  arr.push({ name, start: Number(payload.start), end: payload.end ? Number(payload.end) : null, note: payload.note || '自定义' });
  state.settings.customYears = arr;
  persistSettings();
  addLog({ action: '增补年号', detail: `${name}（${payload.start}-${payload.end || '…'}）` });
  return arr;
}

function nianhaoDelete(name) {
  state.settings.customYears = customYears().filter(x => x.name !== name);
  persistSettings();
  return true;
}

function convertReign(text) { return nianhao.convert(text, customYears()); }

/** 公历 → 农历（payload: {year, month, day, reignRaw/group}），供详情页「农历」行使用 */
function solarLunar(payload) {
  payload = payload || {};
  const group = payload.group || reignGroupOf(payload.reignRaw);
  return nianhao.solarLunar(payload.year, payload.month, payload.day, customYears(), group);
}

/* ---------------- 设置 / 备份 ---------------- */

function persistSettings() { writeJson(path.join(STATE_DIR, 'settings.json'), state.settings); }
function getSettings() { return Object.assign({}, state.settings); }
function setSettings(patch) {
  Object.assign(state.settings, patch);
  persistSettings();
  return getSettings();
}

function backupTo(destDir) {
  const stamp = now().replace(/[: ]/g, '-');
  const target = path.join(destDir, '史料库备份-' + stamp);
  ensureDir(target);
  fs.cpSync(SRC_DIR, path.join(target, '史料'), { recursive: true });
  fs.cpSync(STATE_DIR, path.join(target, '_state'), { recursive: true });
  if (fs.existsSync(ATTACH_DIR)) fs.cpSync(ATTACH_DIR, path.join(target, '_attachments'), { recursive: true });
  if (fs.existsSync(ORIG_DIR)) fs.cpSync(ORIG_DIR, path.join(target, '_originals'), { recursive: true });
  return target;
}

function restoreFrom(srcDir) {
  const srcDataDir = path.join(srcDir, '史料');
  if (!fs.existsSync(srcDataDir)) throw new Error('所选目录不是有效备份（缺少「史料」文件夹）');
  // 归档现有数据，避免误操作丢数据
  const archive = path.join(ROOT, '_replaced-' + now().replace(/[: ]/g, '-'));
  ensureDir(archive);
  for (const item of ['史料', '_state', '_originals']) {
    const from = path.join(ROOT, item);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(archive, item), { recursive: true });
  }
  fs.rmSync(SRC_DIR, { recursive: true, force: true });
  fs.rmSync(STATE_DIR, { recursive: true, force: true });
  fs.rmSync(ORIG_DIR, { recursive: true, force: true });
  fs.cpSync(srcDataDir, SRC_DIR, { recursive: true });
  const st = path.join(srcDir, '_state');
  if (fs.existsSync(st)) fs.cpSync(st, STATE_DIR, { recursive: true });
  else ensureDir(STATE_DIR);
  const orig = path.join(srcDir, '_originals');
  if (fs.existsSync(orig)) fs.cpSync(orig, ORIG_DIR, { recursive: true });
  else ensureDir(ORIG_DIR);
  init(ROOT);
  addLog({ action: '恢复备份', detail: srcDir });
  return info();
}

/* ---------------- 库位置整体迁移 ---------------- */

/**
 * 将整个史料库（史料 + _state）迁移到新位置。
 * 复制 → 校验文件数 → 切换到新库 → 清理旧库（旧库会先保留为 _migrated-* 归档，防止意外丢失）。
 */
function migrateLibrary(newRoot) {
  const from = path.resolve(ROOT);
  const to = path.resolve(newRoot);
  if (from === to) throw new Error('新位置与当前库位置相同');
  if (to.startsWith(from + path.sep)) throw new Error('新位置不能位于当前史料库内部');
  if (fs.existsSync(path.join(to, '史料'))) {
    throw new Error('目标位置已存在「史料」文件夹，请选择一个空目录或新目录');
  }
  ensureDir(to);
  const toSrc = path.join(to, '史料');
  const toState = path.join(to, '_state');
  fs.cpSync(SRC_DIR, toSrc, { recursive: true });
  fs.cpSync(STATE_DIR, toState, { recursive: true });
  if (fs.existsSync(ATTACH_DIR)) fs.cpSync(ATTACH_DIR, path.join(to, '_attachments'), { recursive: true });
  if (fs.existsSync(ORIG_DIR)) fs.cpSync(ORIG_DIR, path.join(to, '_originals'), { recursive: true });

  // 校验：迁移后文件数必须一致
  const nFrom = fs.readdirSync(SRC_DIR).filter(f => f.toLowerCase().endsWith('.md')).length;
  const nTo = fs.readdirSync(toSrc).filter(f => f.toLowerCase().endsWith('.md')).length;
  if (nFrom !== nTo) {
    fs.rmSync(toSrc, { recursive: true, force: true });
    fs.rmSync(toState, { recursive: true, force: true });
    throw new Error(`迁移校验失败（源 ${nFrom} 个文件 / 目标 ${nTo} 个），已回滚，原库未改动`);
  }

  // 切换到新库
  init(to);

  // 旧库归档重命名（不直接删除，避免误操作丢数据）
  let archived = '';
  try {
    const oldArchive = from + '_migrated-' + now().replace(/[: ]/g, '-');
    fs.renameSync(from, oldArchive);
    archived = oldArchive;
  } catch (e) {
    // 个别文件被占用时无法整体改名，保留原位置即可（新库已是当前库）
    archived = '';
  }
  addLog({ action: '迁移史料库', detail: `${from} → ${to}` });
  const r = info();
  r.oldRoot = from;
  r.archived = archived;
  return r;
}

/* ---------------- 示例数据 ---------------- */

/**
 * 首次启动写入内置示例数据（只写一次）。
 * 判断依据是持久化的 settings.seeded 标记：一旦写入过（或库内已有史料），
 * 之后即使把示例史料/专题全部删除，下次启动也不会再自动复活。
 * 需要重新拿回示例数据时用 reseed()（设置页「清空库并重建示例数据」）。
 */
function seedIfEmpty(seedFn) {
  if (state.settings.seeded) return 0;
  if (index.size > 0) { state.settings.seeded = true; persistSettings(); return 0; }
  const pack = seedFn ? seedFn(now) : [];
  const srcList = Array.isArray(pack) ? pack : (pack.sources || []);
  const topicDefs = Array.isArray(pack) ? [] : (pack.topics || []);
  const evList = Array.isArray(pack) ? [] : (pack.evidence || []);
  const cardList = Array.isArray(pack) ? [] : (pack.cards || []);
  const customYrList = Array.isArray(pack) ? [] : (pack.customYears || []);

  // 1. 自定义年号示例（不覆盖用户已有条目）
  if (customYrList.length) {
    const arr = customYears().slice();
    for (const cy of customYrList) {
      if (!cy || !cy.name) continue;
      if (arr.some(x => x.name === cy.name) || nianhao.builtinEntries().some(x => x.name === cy.name)) continue;
      arr.push({ name: cy.name, start: Number(cy.start), end: cy.end ? Number(cy.end) : null, note: cy.note || '自定义' });
    }
    state.settings.customYears = arr;
  }

  // 2. 专题简介预处理
  for (const td of topicDefs) {
    if (!td || !td.name) continue;
    const t = ensureTopic(td.name);
    if (td.desc) t.desc = td.desc;
  }

  // 3. 示例史料（支持内嵌 OCR 原件与页框数据）
  const keyToId = new Map();
  let i = 0;
  for (const r of srcList) {
    const rec = md.emptyRecord();
    rec.id = newId();
    rec.addedAt = r.addedAt || now();
    rec.updatedAt = rec.addedAt;
    rec.title = r.title;
    rec.reignRaw = r.reignRaw || '';
    const conv = convertReign(rec.reignRaw);
    rec.ceYear = conv.ok && conv.ce != null ? conv.ce : (r.ceYear != null ? r.ceYear : null);
    rec.ceMonth = conv.ok ? (conv.month == null ? null : conv.month) : null;
    rec.ceDay = conv.ok ? (conv.day == null ? null : conv.day) : null;
    if (rec.ceYear != null && rec.ceMonth != null && rec.ceDay != null) {
      const sl = nianhao.solarLunar(rec.ceYear, rec.ceMonth, rec.ceDay, customYears(), '中国');
      if (sl.ok) { rec.lunarText = sl.text; rec.lunar = sl.lunar; }
    }
    rec.source = r.source || '';
    rec.categories = r.categories || [];
    rec.topics = r.topics || [];
    rec.status = r.status || '未整理';
    rec.body = r.body || '';
    rec.note = r.note || '';

    // 含内置 OCR 原图与页框数据时，同步落盘到 _originals/<id>/ 与 _state/ocr/<id>.json
    let ocrPages = null;
    if (r.originalAsset && r.originalFile) {
      const assetPath = path.join(__dirname, 'data', r.originalAsset);
      try {
        const buf = fs.readFileSync(assetPath);
        const dir = originalDir(rec.id);
        ensureDir(dir);
        fs.writeFileSync(path.join(dir, r.originalFile), buf);
        rec.originalFile = r.originalFile;
      } catch (e) { /* 原图缺失时不阻断初始化 */ }
    }
    if (r.ocr && Array.isArray(r.ocr.pages) && r.ocr.pages.length) {
      const engine = r.ocr.engine || 'ppocr-v5';
      const layout = r.ocr.layout || 'auto';
      ocrPages = normalizePages(r.ocr.pages, { structured: isStructuredPages(r.ocr.pages, engine) });
      rec.ocr = { engine, layout, pages: ocrPages.length };
      if (!rec.body) rec.body = buildOcrBody(ocrPages, { flow: false });
    }

    rec.log = [{ time: rec.addedAt, action: rec.ocr ? 'OCR 导入' : '新增史料', detail: rec.ocr ? `${rec.originalFile || ''} · ${rec.ocr.pages} 页` : '示例数据' }];
    (rec.topics || []).forEach(ensureTopic);
    (r.topics || []).forEach(name => {
      const t = state.topics.find(x => x.name === name);
      if (t) t.updatedAt = rec.addedAt;
    });
    writeRecord(rec, false);
    if (ocrPages) {
      writeJson(ocrDir(rec.id), { engine: rec.ocr.engine, layout: rec.ocr.layout, originalFile: rec.originalFile || '', pages: ocrPages });
    }
    if (r.key) keyToId.set(r.key, rec.id);
    i++;
  }

  // 4. 示例论据文献 + 子论据摘录 + 自动识别参考文献
  let evCount = 0;
  for (const ev of evList) {
    const rec = md.emptyRecord();
    rec.id = newId();
    rec.kind = 'evidence';
    rec.addedAt = ev.addedAt || now();
    rec.updatedAt = rec.addedAt;
    rec.title = ev.title || '';
    rec.docType = ev.docType || '论文';
    rec.authors = ev.authors || '';
    rec.year = ev.year == null ? '' : String(ev.year);
    rec.venue = ev.venue || '';
    rec.volume = ev.volume || '';
    rec.citePages = ev.citePages || '';
    rec.doi = ev.doi || '';
    rec.topics = ev.topics || [];
    rec.relatedSourceIds = (ev.relatedSourceKeys || []).map(k => keyToId.get(k)).filter(Boolean);
    rec.status = ev.status || '已批注';
    rec.body = ev.body || '';
    rec.note = ev.note || '';
    rec.log = [{ time: rec.addedAt, action: '新增论据', detail: '示例数据' }];
    (rec.topics || []).forEach(ensureTopic);
    writeRecord(rec, false);

    if (Array.isArray(ev.excerpts) && ev.excerpts.length) {
      const exArr = ev.excerpts.map((ex, idx) => ({
        id: 'E' + Date.now().toString(36).toUpperCase() + idx + Math.random().toString(36).slice(2, 5).toUpperCase(),
        text: String(ex.text || '').trim(),
        page: ex.page == null ? null : Number(ex.page),
        box: null,
        note: String(ex.note || ''),
        topics: (ex.topics || []).slice(),
        sourceIds: (ex.sourceKeys || []).map(k => keyToId.get(k)).filter(Boolean),
        createdAt: rec.addedAt,
        updatedAt: rec.addedAt
      }));
      writeExcerpts(rec.id, exArr);
    }
    try { analyzeEvidence(rec.id); } catch (e) { /* ignore */ }
    evCount++;
  }

  // 5. 示例名词索引卡片（自动扫描全库史料出现位置）
  let cardCount = 0;
  if (cardList.length) {
    const idx = plainIndex();
    for (const cd of cardList) {
      if (!cd || !cd.term) continue;
      if (state.cards.some(x => x.term === cd.term && x.type === (cd.type || '人名'))) continue;
      const c = {
        id: 'C' + Date.now().toString(36).toUpperCase() + cardCount + Math.random().toString(36).slice(2, 5).toUpperCase(),
        term: String(cd.term).trim(),
        type: cd.type || '人名',
        note: String(cd.note || ''),
        refs: [],
        createdAt: now(),
        updatedAt: now()
      };
      refreshCardRefs(c, idx);
      state.cards.push(c);
      cardCount++;
    }
    persistCards();
  }

  persistTopics();
  state.settings.seeded = true;
  persistSettings();
  const detailParts = [`内置示例史料 ${i} 条`];
  if (evCount) detailParts.push(`论据 ${evCount} 篇`);
  if (cardCount) detailParts.push(`名词卡片 ${cardCount} 张`);
  addLog({ action: '初始化', detail: detailParts.join('，') });
  return i;
}

/**
 * 清空当前史料库并重建示例数据（供设置页「清空库并重建示例数据」使用）。
 * 连同状态数据一并重置：全部史料（含图片附件）、论据、专题、名词卡片、自定义年号、操作日志与笔记修改历史。
 */
function reseed(seedFn) {
  deleteSources(Array.from(index.keys()));
  state.topics = [];
  persistTopics();
  state.cards = [];
  persistCards();
  state.logs = [];
  writeJson(path.join(STATE_DIR, 'logs.json'), state.logs);
  const histDir = path.join(STATE_DIR, 'history');
  if (fs.existsSync(histDir)) {
    for (const f of fs.readdirSync(histDir)) {
      try { fs.unlinkSync(path.join(histDir, f)); } catch (e) { /* ignore */ }
    }
  }
  state.settings.customYears = [];
  state.settings.seeded = false;   // 显式允许重建
  persistSettings();
  return seedIfEmpty(seedFn);      // 内部会记一条「初始化」日志
}

module.exports = {
  init, info, query, getRecord, saveSource, deleteSources, updateBody,
  importFiles, exportToFolder, serializeSource,
  listTopics, saveTopic, deleteTopic, assignTopics, bulkEdit,
  pushHistory, getHistory, addLog, listLogs,
  listCards, saveCard, deleteCard, addCardRef,
  nianhaoList, nianhaoAdd, nianhaoDelete, nianhaoDeleteGroup, nianhaoRestoreGroup, convertReign, solarLunar,
  getSettings, setSettings, backupTo, restoreFrom, seedIfEmpty, reseed, migrateLibrary, now,
  saveAttachment, deleteAttachment, listAttachments,
  ocrPrepare, ocrDiscard, ocrStageAttachment, ocrCommit, ocrGet, ocrSave, originalPath,
  listExcerpts, saveExcerpt, deleteExcerpt, listBacklinks,
  listReferences, updateReference, createEvidenceFromReference, analyzeEvidence, evidenceAnalysis
};
