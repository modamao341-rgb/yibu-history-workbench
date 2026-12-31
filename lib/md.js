'use strict';

/**
 * 单条史料 = 一个独立 Markdown 文件（YAML frontmatter 元数据 + 正文 + 附属笔记 + 操作日志）。
 * 可被任何 Markdown 软件直接打开，是史料库的事实来源（source of truth）。
 */

const yaml = require('js-yaml');

/**
 * 高亮标记 ==词{类型}==：内容允许跨行（史料 OCR 常见硬换行）与单个 `=`，
 * 但不允许再出现 `==`（避免把 `====` 分隔线误判成高亮）。
 */
const HL_RE = /==((?:(?!==)[\s\S])+?)(?:\{([^}]+)\})?==/g;

/** 去除正文中的高亮标记，仅保留纯文本（用于导出时关闭高亮） */
function stripHighlights(text) {
  return String(text || '').replace(HL_RE, (m, t) => t);
}

/** 正文/笔记中的高亮标记转为 HTML span（用于界面预览） */
function highlightToHtml(text) {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return esc(String(text || '')).replace(
    new RegExp(HL_RE.source, 'g'),
    (m, t, key) => `<mark class="hl hl-${encodeURIComponent(key || '事实')}" title="${key || '事实'}">${t}</mark>`
  );
}

function logLine(entry) {
  return `- ${entry.time} · ${entry.action}${entry.detail ? ' · ' + entry.detail : ''}`;
}

/** 记录对象 → Markdown 文本 */
function serialize(rec, opts) {
  opts = opts || {};
  const isEvidence = rec.kind === 'evidence';
  // 导出论据（论文）时使用“文献”措辞；内部存储仍沿用旧标签，保持兼容
  const labels = (opts.forExport && isEvidence)
    ? { source: '文献出处', categories: '文献分类', body: '文献原文', note: '文献笔记' }
    : { source: '史料出处', categories: '史料分类', body: '史料原文', note: '史料笔记' };
  const fm = {};
  fm['id'] = rec.id;
  fm['添加时间'] = rec.addedAt;
  fm['最后修改'] = rec.updatedAt;
  if (rec.kind === 'evidence') fm['记录类型'] = '论据';
  if (rec.title) fm[rec.kind === 'evidence' ? '文献标题' : '史料标题'] = rec.title;
  if (rec.kind === 'evidence') {
    if (rec.docType) fm['文献类型'] = rec.docType;
    if (rec.authors) fm['作者'] = rec.authors;
    if (rec.year) fm['年份'] = rec.year;
    if (rec.venue) fm['出版信息'] = rec.venue;
    if (rec.volume) fm['卷期'] = rec.volume;
    if (rec.citePages) fm['页码'] = rec.citePages;
    if (rec.doi) fm['DOI'] = rec.doi;
    if (rec.researchName) fm['研究名称'] = rec.researchName;
    if (rec.keywords && rec.keywords.length) fm['关键词'] = rec.keywords;
    if (rec.relatedSourceIds && rec.relatedSourceIds.length) fm['关联史料'] = rec.relatedSourceIds;
  }
  if (rec.reignRaw) fm['史料纪年'] = rec.reignRaw;
  if (rec.ceYear != null) fm['公历纪年'] = rec.ceYear;
  if (rec.ceMonth != null) fm['公历月'] = rec.ceMonth;
  if (rec.ceDay != null) fm['公历日'] = rec.ceDay;
  if (rec.lunarText) fm['农历纪年'] = rec.lunarText;
  if (rec.source) fm[labels.source] = rec.source;
  if (rec.originalFile) fm['原始文件'] = rec.originalFile;
  if (rec.ocr) fm['OCR'] = { engine: rec.ocr.engine || 'ppocr-v5', layout: rec.ocr.layout || 'auto', pages: rec.ocr.pages || 0 };
  fm[labels.categories] = rec.categories && rec.categories.length ? rec.categories : [];
  fm['所属专题'] = rec.topics && rec.topics.length ? rec.topics : [];
  fm['状态'] = rec.status || '未整理';
  if (rec.noteKeys && rec.noteKeys.length) fm['高亮色系'] = rec.noteKeys;
  if (rec.attachments && rec.attachments.length) fm['图片附件'] = rec.attachments;

  const body = opts.withHighlights === false
    ? stripHighlights(rec.body)
    : String(rec.body || '');
  const note = String(rec.note || '');
  const logs = (rec.log || []).map(logLine).join('\n');

  return [
    '---',
    yaml.dump(fm, { lineWidth: -1, noRefs: true }).trimEnd(),
    '---',
    '',
    '# ' + labels.body,
    '',
    body.trim(),
    '',
    '---',
    '',
    '# ' + labels.note,
    '',
    note.trim(),
    '',
    '---',
    '',
    '# 操作日志',
    '',
    logs,
    ''
  ].join('\n');
}

function emptyRecord() {
  return {
    id: null, addedAt: null, updatedAt: null, title: '',
    kind: 'source', docType: '', authors: '', year: '', venue: '', volume: '', citePages: '', doi: '',
    researchName: '', keywords: [], relatedSourceIds: [],
    reignRaw: '', ceYear: null, ceMonth: null, ceDay: null, lunarText: '', source: '',
    originalFile: '', ocr: null,
    categories: [], topics: [], status: '未整理',
    body: '', note: '', log: [], attachments: []
  };
}

function toArr(v) {
  if (v == null || v === '') return [];
  if (Array.isArray(v)) return v.map(x => String(x).trim()).filter(Boolean);
  return String(v).split(/[,，\/、;；]+/).map(s => s.trim()).filter(Boolean);
}

/** Markdown 文本 → 记录对象 */
function parse(text) {
  const rec = emptyRecord();
  let rest = String(text || '');

  const m = rest.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (m) {
    let data = {};
    try { data = yaml.load(m[1]) || {}; } catch (e) { data = {}; }
    rec.id = data['id'] || data['ID'] || null;
    rec.addedAt = data['添加时间'] || data['入库时间'] || null;
    rec.updatedAt = data['最后修改'] || null;
    rec.kind = (data['记录类型'] === '论据' || data['记录类型'] === 'evidence') ? 'evidence' : 'source';
    rec.title = data['文献标题'] || data['史料标题'] || data['标题'] || '';
    rec.docType = data['文献类型'] || '';
    rec.authors = data['作者'] || '';
    rec.year = data['年份'] == null ? '' : String(data['年份']);
    rec.venue = data['出版信息'] || '';
    rec.volume = data['卷期'] || '';
    rec.citePages = data['页码'] == null ? '' : String(data['页码']);
    rec.doi = data['DOI'] || '';
    rec.researchName = data['研究名称'] || '';
    rec.keywords = toArr(data['关键词']);
    rec.relatedSourceIds = toArr(data['关联史料']);
    rec.reignRaw = data['史料纪年'] || data['纪年'] || '';
    const ce = data['公历纪年'];
    rec.ceYear = (ce === '' || ce == null) ? null : Number(ce);
    const cm = data['公历月'];
    rec.ceMonth = (cm === '' || cm == null) ? null : Number(cm);
    const cd = data['公历日'];
    rec.ceDay = (cd === '' || cd == null) ? null : Number(cd);
    rec.lunarText = data['农历纪年'] || '';
    rec.originalFile = data['原始文件'] || '';
    if (data['OCR'] && typeof data['OCR'] === 'object') {
      rec.ocr = {
        engine: data['OCR'].engine || 'ppocr-v5',
        layout: data['OCR'].layout || 'auto',
        pages: Number(data['OCR'].pages) || 0
      };
    }
    rec.source = data['史料出处'] || data['出处'] || data['文献出处'] || '';
    rec.categories = toArr(data['史料分类'] || data['分类'] || data['文献分类']);
    rec.topics = toArr(data['所属专题'] || data['专题']);
    rec.status = data['状态'] || '未整理';
    rec.attachments = toArr(data['图片附件']);
    rest = rest.slice(m[0].length);
  }

  // 按 `# 史料原文 / 文献原文 / 史料笔记 / 文献笔记 / 操作日志` 切分
  const headingRe = /^#\s*(史料原文|文献原文|史料笔记|文献笔记|操作日志)\s*$/gm;
  const heads = [];
  let h;
  while ((h = headingRe.exec(rest)) !== null) heads.push({ name: h[1], index: h.index, end: headingRe.lastIndex });

  const clean = seg => seg.replace(/^\s*---\s*$/gm, '').trim();

  if (!heads.length) {
    rec.body = clean(rest);
  } else {
    if (heads[0].index > 0) rec.body = clean(rest.slice(0, heads[0].index));
    for (let i = 0; i < heads.length; i++) {
      const seg = rest.slice(heads[i].end, i + 1 < heads.length ? heads[i + 1].index : rest.length);
      if (heads[i].name === '史料原文' || heads[i].name === '文献原文') rec.body = clean(seg);
      else if (heads[i].name === '史料笔记' || heads[i].name === '文献笔记') rec.note = clean(seg);
      else if (heads[i].name === '操作日志') {
        rec.log = clean(seg).split(/\r?\n/)
          .filter(l => l.trim().startsWith('-'))
          .map(l => {
            const parts = l.replace(/^\s*-\s*/, '').split('·').map(s => s.trim());
            return { time: parts[0] || '', action: parts[1] || '', detail: parts.slice(2).join(' · ') || '' };
          });
      }
    }
  }
  return rec;
}

module.exports = { serialize, parse, emptyRecord, stripHighlights, highlightToHtml };
