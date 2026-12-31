'use strict';

/**
 * 文献阅读排版：把 OCR / 文字层逐行结果合并成自然段。
 *
 * 古籍校对需要“一行对一行”对照原件；论文阅读则应按段排版。这里用一组保守规则
 * 识别段落边界：
 *   · 空白行、页标记；
 *   · 标题 / 章节号 / 摘要 / 关键词 / 参考文献 / 脚注序号 / 作者简介等独立成段；
 *   · 上一行明显短于正文行宽且以句末标点结束 → 段末；
 *   · 行首缩进 → 新段。
 * 其余硬折行直接接回上一行，中英文之间按需补空格。
 */

function median(nums) {
  const a = nums.filter(n => Number.isFinite(n)).sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : 0;
}

function isPageMarker(t) {
  return /^〔第\s*\d+\s*页〕$/.test(t);
}

function isHeading(t) {
  if (!t) return false;
  if (/^(?:收稿日期|修回日期|基金项目|基金項目|作者简介|作者簡介|责任编辑|責任編輯|中图分类号|文献标识码|文章编号|DOI)\s*[：:]/i.test(t)) return true;
  if (/^[〔【\[（(]?\s*(?:参考文献|引用文献|征引文献|注释|References|Bibliography)\s*[〕】\]）)]?\s*[：:]?$/i.test(t)) return true;
  if (t.length <= 24 && !/[。！？!?；;：:，,、]/.test(t)) return true;
  return /^(?:[一二三四五六七八九十百]+[、.．]|（[一二三四五六七八九十百]+）|第[一二三四五六七八九十百]+[章节篇部分]|引言|绪论|结语|结论|余论|附录)/.test(t);
}

/** 〔摘要〕/关键词：/Abstract: 等“标签 + 正文”的行：另起一段，但后面的折行仍接回本段 */
function isLabelStart(t) {
  return /^[〔【\[（(]\s*(?:摘要|内容提要|关键词|关键字)/.test(t) ||
    /^(?:摘要|内容提要|关键词|关键字)\s*[：:]/.test(t) ||
    /^Abstract\s*[：:]/i.test(t) ||
    /^Key\s*words?\s*[：:]/i.test(t);
}

function isFootnoteOrRefStart(t) {
  return /^[①-⑳]/.test(t) ||
    /^[\[［〔【（(]\s*\d{1,3}\s*[\]］〕】）)]/.test(t) ||
    /^\d{1,3}\s*[.、．]\s*\S/.test(t) ||
    /^(?:参见|參見|转引自|轉引自)/.test(t);
}

/** 只有序号、没有正文的行：正文里的上标引注，应回贴到上一句，而不是独立成段 */
function isMarkerOnly(t) {
  return /^[①-⑳]$/.test(t) ||
    /^[\[［〔【（(]\s*\d{1,3}\s*[\]］〕】）)]$/.test(t);
}

/** 装饰线 / 分隔符 / 纯页码：阅读时直接去掉 */
function isDecoration(t) {
  if (/^[\s■□▪▫●○◆◇★☆—–\-－=_*·.．、]+$/.test(t)) return true;
  if (/^[—–\-－\s]*\d{1,4}[—–\-－\s]*$/.test(t)) return true;
  return false;
}

/** 表格行：以“1843年12月…”或日期开头，保持逐行，避免并成一大段 */
function isTableRow(t) {
  return /^\d{4}\s*年\s*\d{1,2}\s*月/.test(t) || /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.test(t);
}

/** Markdown 表格行 / 独占一行的图片：必须原样保留，不能被折行合并 */
function isMdBlock(t) {
  return /^!\[[^\]]*\]\([^)\s]+\)\s*$/.test(t) || /^\s*\|.*\|\s*$/.test(t);
}

function joinLine(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (/[A-Za-z0-9,;:]$/.test(a) && /^[A-Za-z0-9]/.test(b)) return a + ' ' + b;
  return a + b;
}

function flowText(text) {
  const src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  if (!src.trim()) return '';
  const rawLines = src.split('\n');

  const content = rawLines.map(l => l.trim())
    .filter(l => l && !isPageMarker(l) && !isHeading(l) && !isFootnoteOrRefStart(l) && !isMdBlock(l));
  const med = median(content.map(l => l.length)) || 40;

  const out = [];
  let buf = '';
  let prev = '';
  const flush = () => { if (buf) { out.push(buf); buf = ''; } };

  for (const raw of rawLines) {
    const t = raw.trim();
    if (!t) { flush(); out.push(''); prev = ''; continue; }
    if (isPageMarker(t)) { flush(); out.push(t); out.push(''); prev = ''; continue; }
    if (isDecoration(t)) continue;

    // Markdown 表格 / 图片：原样独占一行
    if (isMdBlock(t)) {
      flush();
      out.push(t);
      prev = '';
      continue;
    }

    // 正文上标引注（只有〔1〕/①，没有正文）：贴回上一句
    if (isMarkerOnly(t)) {
      if (buf) buf += t;
      else buf = t;
      prev = t;
      continue;
    }

    if (isTableRow(t)) {
      flush();
      out.push(t);
      prev = t;
      continue;
    }

    if (isLabelStart(t)) {
      flush();
      buf = t;
      prev = t;
      continue;
    }

    if (isHeading(t) || isFootnoteOrRefStart(t)) {
      flush();
      out.push(t);
      prev = t;
      continue;
    }

    const indented = /^[ \t\u3000]{2,}/.test(raw);
    if (!buf) { buf = t; prev = t; continue; }

    const prevEnds = /[。．！？!?；;：:…”』】）)]$/.test(prev);
    const prevShort = prev.length < med * 0.8;
    const newPara = indented || (prevEnds && prevShort) ||
      (prevEnds && /^(?:[（(][一二三四五六七八九十百]+[）)]|[一二三四五六七八九十百]+[、.．])/.test(t));

    if (newPara) { flush(); buf = t; }
    else { buf = joinLine(buf, t); }
    prev = t;
  }
  flush();
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function stripExtracted(text) {
  const isRefHeading = t => /^(?:#{1,6}\s+)?[（(]?\s*(?:主要)?(?:参考文献|引用文献|征引文献|引用书目|参考书目|注释|注釋|尾注|References|Bibliography)\s*[）)]?\s*[：:]?$/i.test(t);
  const isStopHeading = t => /^(?:#{1,6}\s+)?(?:责任编辑|責任編輯|致谢|致謝|后记|後記|附录|附錄|作者简介|作者簡介|Abstract|Keywords|Key\s*words)/i.test(t);
  const isMarker = t => /^[①-⑳]/.test(t) ||
    /^[\[［〔【（(]\s*\d{1,3}\s*[\]］〕】）)]/.test(t) ||
    /^[\uE000-\uF8FF]/.test(t) ||
    /^[\u744F-\u7469]/.test(t) ||
    /^\d{1,3}[.、．]\s*\S/.test(t);
  const looksNote = t => {
    const rest = t.replace(/^[①-⑳]/, '')
      .replace(/^[\[［〔【（(]\s*\d{1,3}\s*[\]］〕】）)]/, '')
      .replace(/^[\uE000-\uF8FF]+/, '')
      .replace(/^[\u744F-\u7469]+/, '')
      .replace(/^\d{1,3}[.、．]\s*/, '');
    return /《[^》]{2,}》|(?<!\d)(?:1[5-9]\d{2}|20\d{2})(?!\d)|第\s*\d+\s*[页頁]|出版社|学报|學報|Journal|Press|https?:\/\//i.test(rest);
  };

  const out = [];
  let inRefs = false;
  for (const raw of String(text == null ? '' : text).split(/\r?\n/)) {
    const t = raw.trim();
    if (isPageMarker(t)) { inRefs = false; out.push(t); out.push(''); continue; }
    if (inRefs) {
      if (isStopHeading(t)) { inRefs = false; out.push(t); }
      continue;
    }
    if (!t) { out.push(''); continue; }
    if (isRefHeading(t)) { inRefs = true; continue; }
    if (isMarker(t) && looksNote(t)) continue;
    out.push(t);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

module.exports = { flowText, stripExtracted };
