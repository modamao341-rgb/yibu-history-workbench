'use strict';

/**
 * 论据库自动识别：
 *   · 从 OCR 页框/正文推测文献题录（标题、作者、年份、出版信息、关键词、研究名称）
 *   · 定位「参考文献 / 引用文献 / Bibliography」段，拆分并解析引文条目
 *   · 与论据库 / 史料库已有标题做繁简归一 + 包含 + 编辑距离匹配
 *   · 根据标题/关键词给出现有专题的匹配建议
 *
 * 纯文本处理，不依赖 OCR 引擎；对 PP-OCR 的行级结果足够，复杂版式可人工修正。
 */

const conv = require('chinese-conv');

/** 繁简归一 + 去标点空白，用于标题/专题匹配 */
function norm(s) {
  return conv.sify(String(s == null ? '' : s))
    .toLowerCase()
    .replace(/[\s\u3000]/g, '')
    .replace(/[《》〈〉「」『』“”"'‘’（）()\[\]【】{}<>·—–\-_,.;:：，。、!?！？/\\|]/g, '');
}

/** 全角转半角（数字、字母、括号、标点），用于识别全角编号与全角年份 */
function normalizeWidth(s) {
  return String(s == null ? '' : s)
    .replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/\u3000/g, ' ');
}

function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array(n + 1);
  let cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const d = levenshtein(a, b);
  return 1 - d / Math.max(a.length, b.length);
}

/* ---------------- 参考文献 / 注释段 ---------------- */

const REF_HEADING_RE = /(?:^|\n)\s*(?:#{1,6}\s+)?[（(]?\s*(?:主要)?(?:参考文献|引用文献|征引文献|引用书目|参考文献表|参考书目|References|Bibliography)\s*[）)]?\s*[：:]?\s*(?=\n|$)/gi;
const NOTE_HEADING_RE = /(?:^|\n)\s*(?:#{1,6}\s+)?[（(]?\s*(?:注释|注釋|尾注|Notes?)\s*[）)]?\s*[：:]?\s*(?=\n|$)/gi;
const BACK_MATTER_RE = /\n\s*(?:#{1,6}\s+)?(?:责任编辑|責任編輯|致谢|致謝|后记|後記|附录|附錄|攻读|攻讀|个人简历|作者简介|作者簡介|Abstract|ABSTRACT|Key\s*words|Keywords)/i;

function referencesSection(body) {
  const text = normalizeWidth(String(body || '')).replace(/〔第\s*\d+\s*页〕/g, '\n');
  const heads = Array.from(text.matchAll(REF_HEADING_RE));
  const firstNote = Array.from(text.matchAll(NOTE_HEADING_RE)).find(h => h.index >= text.length * 0.25);
  // 只有“注释”没有“参考文献”的页面，不要把注释当参考文献
  const scope = firstNote ? text.slice(0, firstNote.index) : text;
  let pick = null;
  // 取“正文之后、后面确实跟着编号条目”的第一处标题；目录里的“参考文献……58”会被跳过
  for (const h of heads) {
    if (h.index < text.length * 0.25) continue;
    const after = text.slice(h.index + h[0].length);
    const probe = after.slice(0, 6000);
    const numbered = (probe.match(/(?:^|\n)\s*(?:\[\d{1,3}\]|[［〔【]\d{1,3}[］〕】]|\d{1,3}[.、])\s*\S/g) || []).length;
    if (numbered >= 2) { pick = h; break; }
  }
  if (!pick) {
    const late = heads.filter(h => h.index >= text.length * 0.25);
    pick = late[0] || heads[heads.length - 1] || null;
  }
  let section = pick ? text.slice(pick.index + pick[0].length) : '';
  if (!section) {
    // 没有标题：找“行首 [n] 且编号连续递增”的至少 3 条，避免把正文里的 [1] 上标当条目
    const lineMarkers = Array.from(scope.matchAll(/(?:^|\n)\s*\[(\d{1,3})\]/g))
      .map(x => ({ index: x.index, num: Number(x[1]) }));
    let bestRun = null;
    let run = [];
    for (const x of lineMarkers) {
      if (run.length && x.num === run[run.length - 1].num + 1) run.push(x);
      else run = [x];
      if (!bestRun || run.length > bestRun.length) bestRun = run.slice();
    }
    if (bestRun && bestRun.length >= 3) section = text.slice(bestRun[0].index);
  }
  // 参考文献之后常接注释、英文摘要、致谢、附录：截断，避免把后文当引文
  if (section) {
    const nextSection = section.search(/\n\s*(?:#{1,6}\s+)?[（(]?\s*(?:注释|注釋|尾注|Notes?)\s*[）)]?\s*[：:]?\s*(?=\n|$)/i);
    if (nextSection >= 0) section = section.slice(0, nextSection);
  }
  const stop = section.search(BACK_MATTER_RE);
  if (stop >= 0) section = section.slice(0, stop);
  return section;
}

/** 文末“注释”段（与参考文献分开） */
function notesSection(body) {
  const text = normalizeWidth(String(body || '')).replace(/〔第\s*\d+\s*页〕/g, '\n');
  const minIndex = text.length < 800 ? 0 : text.length * 0.25;
  const heads = Array.from(text.matchAll(NOTE_HEADING_RE)).filter(h => h.index >= minIndex);
  const pick = heads[0];
  if (!pick) return '';
  let section = text.slice(pick.index + pick[0].length);
  const stop = section.search(/\n\s*(?:#{1,6}\s+)?(?:参考文献|引用文献|征引文献|参考书目|责任编辑|責任編輯|致谢|致謝|后记|後記|附录|附錄|作者简介|作者簡介|Abstract|ABSTRACT|Key\s*words|Keywords)/i);
  if (stop >= 0) section = section.slice(0, stop);
  return section;
}

/** 注释条目：只保留编号与说明文字，不当题录解析 */
function parseNotes(section) {
  const text = normalizeWidth(String(section || ''))
    .split(/\r?\n/)
    .filter(line => {
      const s = line.trim();
      if (!s) return false;
      if (isPageNumberLine(s)) return false;
      if (/^万方数据$/.test(s)) return false;
      return true;
    })
    .join('\n')
    .trim();
  if (!text) return [];
  const startRe = /^\s*([①-⑳]|\[\d{1,3}\]|〔\d{1,3}〕|【\d{1,3}】|[（(]\d{1,3}[）)])\s*(.*)$/;
  const items = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const m = startRe.exec(line);
    if (m) {
      if (cur) items.push(cur);
      cur = { mark: m[1], text: m[2] || '' };
    } else if (cur) {
      const add = line.trim();
      if (add) cur.text += (cur.text ? ' ' : '') + add;
    } else {
      cur = { mark: '', text: line.trim() };
    }
  }
  if (cur) items.push(cur);

  const notes = [];
  for (const item of items) {
    const textBody = String(item.text || '').trim();
    if (!textBody) continue;
    let marker = notes.length + 1;
    if (item.mark) {
      if (/^[①-⑳]$/.test(item.mark)) marker = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'.indexOf(item.mark) + 1;
      else marker = Number((item.mark.match(/\d{1,3}/) || [0])[0]) || marker;
    }
    notes.push({
      id: 'N' + Math.random().toString(36).slice(2, 8).toUpperCase(),
      marker,
      text: textBody.replace(/^[.、．]\s*/, '').trim(),
      raw: item.mark ? item.mark + ' ' + textBody : textBody
    });
  }
  return notes;
}

function splitEntries(section) {
  const t = normalizeWidth(section)
    .split(/\r?\n/)
    .filter(line => {
      const s = line.trim();
      if (!s) return false;
      if (isPageNumberLine(s)) return false;
      if (/^万方数据$/.test(s)) return false;
      if (/^参考文献$/.test(s)) return false;
      if (/^[（(]?(?:责任编辑|責任編輯)/.test(s)) return false;
      return true;
    })
    .join('\n')
    .trim();
  if (!t) return [];
  let chunks;
  const bracketMarks = t.match(/\[\d{1,3}\]|〔\d{1,3}〕|【\d{1,3}】|[①-⑳]/g) || [];
  if (bracketMarks.length >= 2) {
    chunks = t.split(/(?=(?:\[\d{1,3}\]|〔\d{1,3}〕|【\d{1,3}】|[①-⑳]))/g);
  } else if (/^\s*\d+[.、]/m.test(t)) {
    chunks = t.split(/(?=^\s*\d+[.、])/gm)
      .filter(c => {
        const m = c.trim().match(/^(\d+)[.、]/);
        if (!m) return false;
        const num = Number(m[1]);
        return !(m[1].length === 4 && num >= 1500 && num <= 2099);   // 年份续行，不是条目号
      });
  } else {
    // 无编号：按行合并；遇到“作者：/作者.”开头且含书名号或年份的行另起一条
    const lines = t.split(/\n/).map(x => x.trim()).filter(Boolean);
    chunks = [];
    let cur = '';
    for (const line of lines) {
      const cnStart = /^[^\s，。；;:：]{1,14}[：:.]/.test(line) &&
        (/《/.test(line) || YEAR_RE.test(line));
      // 西文条目：Surname, … / Surname Initial., … 且有年份或出版社
      const enStart = /^[A-Z][A-Za-z'’.-]+(?:\s+[A-Z][A-Za-z'’.-]*\.?)*\s*[,，]/.test(line) &&
        (YEAR_RE.test(line) || PUB_RE.test(line));
      const startsNew = cur.length > 25 && (cnStart || enStart);
      if (startsNew) { chunks.push(cur); cur = line; }
      else cur = cur ? cur + '\n' + line : line;
    }
    if (cur) chunks.push(cur);
    if (chunks.length < 2) chunks = lines;
  }
  return chunks.map(s => s.trim()).filter(s => s.length >= 8 && looksLikeReferenceEntry(s));
}

/** 文末参考文献条目：比脚注宽松一些，允许只有书名/文献类型/年份/出版社 */
function looksLikeReferenceEntry(text) {
  const t = normalizeWidth(String(text || '')).trim();
  if (t.length < 8) return false;
  if (/https?:\/\//i.test(t)) return true;
  if (/《[^》]{2,}》/.test(t)) return true;
  if (/\[[JMDCNRPSAG]\]/i.test(t)) return true;
  if (YEAR_RE.test(t)) return true;
  if (PAGE_RE.test(t) || PUB_RE.test(t)) return true;
  return false;
}

const YEAR_RE = /(?<![0-9A-Za-z])(?:1[5-9]\d{2}|20\d{2})(?![0-9A-Za-z])/;
const PAGE_RE = /(?:pp?\.\s*[A-Za-z]?\d|第\s*[0-9一二三四五六七八九十百零]+\s*[页頁]|[0-9]+\s*[页頁]|卷\s*[0-9一二三四五六七八九十百零]+|第\s*[0-9一二三四五六七八九十百零]+\s*[册冊卷期号號])/i;
const PUB_RE = /(出版社|出版公司|書局|书局|书店|書店|印书馆|印書館|大学出版社|大學出版社|学报|學報|期刊|杂志|雜誌|University|Press|Publish|Verlag|Journal|Review|Archive|Society|Books)/i;
const META_LINE_RE = /(收稿日期|修回日期|作者简介|作者簡介|基金项目|基金項目|项目编号|項目編號|通讯作者|通訊作者|本文系)/;

function median(nums) {
  const a = nums.filter(n => Number.isFinite(n)).sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : 0;
}

/** 去掉脚注序号：①…⑳、〔1〕、【1】、[1]、（1）、1.，以及字体缺字造成的 �?〕 / 瑏瑢 */
function stripMarker(raw) {
  const s = normalizeWidth(raw).replace(/\u00a0/g, ' ').trim();
  return s
    .replace(/^[\uE000-\uF8FF]+\s*/, '')
    .replace(/^[\u744F-\u7469]+\s*/, '')   // 部分 PDF 把 ①…⑳ 映射成“瑏/瑐/瑑…”等汉字
    .replace(/^(?:\uFFFD|\?)+[〕】\]）)]?\s*/, '')
    .replace(/^(?:瑏[瑠瑡瑢瑣瑤瑥瑦瑧瑨瑩]|[瑠瑡瑢瑣瑤瑥瑦瑧瑨瑩])\s*/, '')
    .replace(/^[①-⑳]\s*/, '')
    .replace(/^[〔【\[（(]\s*\d{1,3}\s*[〕】\]）)]\s*/, '')
    .replace(/^\[\d{1,3}\]\s*/, '')
    .replace(/^\d{1,3}\s*[.、．]\s*/, '')
    .trim();
}

/** 出版年：取引文里最后一个“独立年份”，避免把标题内的 (1637－1800) 当出版年 */
function pickYear(s) {
  const re = /(?<![0-9A-Za-z第])(?:1[5-9]\d{2}|20\d{2})(?![0-9A-Za-z页頁])/g;
  let m;
  let last = '';
  while ((m = re.exec(s)) !== null) last = m[0];
  return last;
}

/** 西文题录：Author, Title, Place: Publisher, Year, p. N. */
function parseLatinEntry(s) {
  const latin = (s.match(/[A-Za-z]/g) || []).length;
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  // 只在基本是西文时按西文题录解析；中日文引文里夹英文刊名不能走这条路
  if (latin < 8 || cjk * 4 > latin) return null;
  const rawParts = s.split(/[，,]/).map(x => x.trim()).filter(Boolean);
  if (rawParts.length < 2) return null;
  const parts = [];
  for (const p of rawParts) {
    // 仅合并以英文小写起首的续行（and the …, of …, in …），不吞掉以 The 开头的书名
    if (parts.length && /^(?:and|of|the|in|on|for|with|to|from|de|la|le)\b/.test(p)) {
      parts[parts.length - 1] += '，' + p;
    } else parts.push(p);
  }
  // “Frederic J，Farre，…”：把缩写名后的单姓并回作者
  if (parts.length > 2 && /^[A-Z][A-Za-z.'-]{1,20}$/.test(parts[1])) {
    parts[0] += '，' + parts[1];
    parts.splice(1, 1);
  }
  const year = pickYear(s);
  // 机构作者（Church Missionary Society Archive, …）：直接以机构名作题名
  let corpTitle = '';
  if (parts.length >= 2 && /(Archive|Collection|Society|Library|Records|Papers|Mission|Committee)$/i.test(parts[0])) {
    corpTitle = parts[0];
  }
  let titleIdx = -1;
  if (corpTitle) titleIdx = 0;
  else for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    if (YEAR_RE.test(p) && p.replace(YEAR_RE, '').replace(/[－\-–—~至\s.]/g, '').length === 0) continue;
    if (PAGE_RE.test(p) && p.length < 14) continue;
    if (p.length >= 6) { titleIdx = i; break; }
  }
  if (titleIdx < 0) return null;
  let title = parts[titleIdx].replace(/[.。]+$/, '');
  // “标题. 出版者” 粘在同一段时，截掉最后一个句点后的出版者
  const cut = title.match(/^([\s\S]{12,}?)[.。]\s+([A-Z][^.]*)$/);
  if (cut && !YEAR_RE.test(cut[2])) title = cut[1];
  // 标题后直接跟年份/年份区间（缺逗号）
  title = title.replace(/[.。]?\s*(?:1[5-9]\d{2}|20\d{2})\s*(?:[－\-–—~至]\s*(?:1[5-9]\d{2}|20\d{2}))?\s*$/, '');
  title = title.replace(/^[“"《]+|[”"》]+$/g, '').trim();
  const authors = corpTitle ? '' : parts[0].replace(/[.。]+$/, '').trim();
  const venueParts = [];
  for (let i = titleIdx + 1; i < parts.length; i++) {
    const p = parts[i];
    if (YEAR_RE.test(p)) continue;
    if (PAGE_RE.test(p) && p.length < 16) continue;
    venueParts.push(p);
  }
  return {
    raw: s.replace(/\s+/g, ' ').trim(),
    title,
    authors,
    year,
    venue: venueParts.join('，').slice(0, 100)
  };
}

/** 在“作者．题名”里找分界：跳过缩写名里的句点 */
function splitAuthorTitle(prefix) {
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] !== '.' && prefix[i] !== '．') continue;
    const left = prefix.slice(0, i).trim();
    const right = prefix.slice(i + 1).trim();
    if (left.length < 2 || right.length < 2) continue;
    if (/^[A-Z]\.(?:\s*[A-Z]\.)*$/.test(left)) continue;   // 仅缩写名，如 A. P.
    if (!/^[A-Z0-9“"《（(]|[\u4e00-\u9fff]/.test(right)) continue;
    return { authors: left, title: right };
  }
  return null;
}

/** GB/T 7714 式：作者．题名［J/M/N/C…］．刊名/出版地，年，页码． */
function parseGbEntry(s) {
  const tm = s.match(/[\[〔【]\s*(?:J|M|N|C|D|R|P|A|G|S|EB\s*\/\s*OL)\s*[\]〕】]/i);
  if (!tm || tm.index < 2) return null;
  const prefix = s.slice(0, tm.index).replace(/[.．]\s*$/, '').trim();
  const rest = s.slice(tm.index + tm[0].length).replace(/^[.．\s]+/, '').trim();
  const at = splitAuthorTitle(prefix);
  if (!at || !at.title) return null;
  return {
    raw: s.replace(/\s+/g, ' ').trim(),
    title: at.title.replace(/^《|》$/g, '').trim(),
    authors: at.authors,
    year: pickYear(s),
    venue: rest.replace(/[.。]\s*$/, '').slice(0, 100)
  };
}

function parseEntry(raw) {
  const s = stripMarker(raw);
  const yearAll = pickYear(s);
  const gb = parseGbEntry(s);
  if (gb) return gb;
  const cjkLead = /^[\u4e00-\u9fff]/.test(s) ||
    /^[［【（(〔]/.test(s) ||
    /^[^\n]{0,30}[：:]\s*[“"《]/.test(s);
  const latin = cjkLead ? null : parseLatinEntry(s);
  if (latin) {
    return Object.assign({}, latin, { year: yearAll || latin.year });
  }
  let title = '';
  let authors = '';
  let venue = '';
  let titlePos = -1;

  // 中文引文常见结构：作者:《书名/篇名》，出版信息；书名号内可能再套《》
  const cm = s.match(/^([^：:]{1,80})[：:]\s*([\s\S]+)$/);
  if (cm && !/^[“"]/.test(s) && cm[1].length <= 40 && !/[。，,《》〈〉；;]/.test(cm[1]) && !/^(https?|doi)/i.test(s)) {
    const prefix = cm[1].trim();
    const rest = cm[2].trim();
    if (prefix && !/^\d+$/.test(prefix)) {
      authors = prefix.replace(/^(参见|參見|参据|參據)\s*/, '').trim();
      const restPos = cm[0].length - rest.length;
      if (/^《/.test(rest)) {
        // 取最外层书名号，允许标题内部再套《…》
        let depth = 0;
        let end = -1;
        for (let i = 0; i < rest.length; i++) {
          if (rest[i] === '《') depth++;
          else if (rest[i] === '》') {
            depth--;
            if (depth === 0) { end = i; break; }
          }
        }
        title = end > 0 ? rest.slice(1, end) : (rest.match(/^《([^》]{2,120})》/) ? rest.match(/^《([^》]{2,120})》/)[1] : '');
        titlePos = restPos + 1;
      } else if (/^[“"]/.test(rest) && rest.match(/^[“"]([^”"]{2,160})[”"]/)) {
        // 中文题名用引号括起，后面常跟括号内的原文题名：只取中文题名
        title = rest.match(/^[“"]([^”"]{2,160})[”"]/)[1];
        titlePos = restPos + 1;
      } else {
        let depth = 0;
        let end = -1;
        for (let i = 0; i < rest.length; i++) {
          const ch = rest[i];
          if (ch === '《') depth++;
          else if (ch === '》') depth = Math.max(0, depth - 1);
          else if ((ch === '，' || ch === ',' || ch === '。') && depth === 0) { end = i; break; }
        }
        title = (end >= 0 ? rest.slice(0, end) : rest).trim();
        titlePos = restPos;
      }
    }
  }

  if (!title && /^[“"]/.test(s)) {
    const qm = s.match(/^[“"]([^”"]{2,160})[”"]/);
    if (qm) {
      title = qm[1];
      titlePos = 1;
      const inner = title.match(/^([^：:]{1,12})[：:]\s*([\s\S]+)$/);
      if (inner) { authors = inner[1].replace(/^[“"]/, ''); title = inner[2]; titlePos = 1 + qm[1].indexOf(inner[2]); }
      else authors = '';
    }
  }

  if (!title) {
    const bm = s.match(/《([^》]{2,120})》/);
    if (bm) {
      title = bm[1].trim();
      titlePos = bm.index + 1;
      authors = s.slice(0, bm.index).replace(/[：:，,。.\s]+$/, '').trim();
    }
  }
  if (!title) {
    const q = s.match(/[“"]([^”"]{4,140})[”"]/);
    if (q) {
      title = q[1].trim();
      titlePos = q.index + 1;
      authors = s.slice(0, q.index).replace(/[：:，,。.\s]+$/, '').trim();
    } else {
      const parts = s.split(/[.。]\s+/).map(x => x.trim()).filter(Boolean);
      if (parts.length >= 3) { authors = parts[0]; title = parts[1]; }
      else if (parts.length === 2) title = parts[0];
      else title = s;
    }
  }
  title = title
    .replace(/\[[JMDCSNRP]\]/gi, '')
    .replace(/^《|》$/g, '')
    .replace(/^“([\s\S]*)”$/, '$1')
    .trim();
  if (title.length > 140) title = title.slice(0, 140);

  let at = titlePos;
  if (at < 0 || s.slice(at, at + title.length) !== title) at = s.indexOf(title);
  // 出版年取“题名之后”的第一个年份，避免把脚注里解释文字或标题内年代当成出版年
  let year = yearAll;
  if (at >= 0) {
    const tail = s.slice(at + title.length);
    const ym = tail.match(YEAR_RE);
    if (ym) year = ym[0];
    venue = tail.split(/(?:1[5-9]\d{2}|20\d{2})/)[0]
      .replace(/^[》\]】.。，,\s:：]+/, '')
      .replace(/^[”"]\s*[（(][^）)]*[）)]\s*[，,]?\s*/, '')
      .replace(/^[（(][^）)]*[A-Za-z][^）)]*[）)]\s*[，,]?\s*/, '')
      .replace(/[，,。.;；\s]+$/, '')
      .slice(0, 100);
  }
  authors = authors
    .replace(/^[\s\S]*?(?:转引自|轉引自|参见|參見|参据|參據)\s*/, '')
    .replace(/^[①-⑳\s]+/, '')
    .replace(/^[：:，,。.\s]+|[：:，,。.\s]+$/g, '')
    .trim();
  return { raw: s.replace(/\s+/g, ' ').trim(), title, authors, year, venue };
}

function dedupeRefs(refs) {
  const out = [];
  for (const r of refs) {
    const nr = norm(r.title);
    if (!nr) continue;
    const hit = out.find(o => {
      const no = norm(o.title);
      if (!no) return false;
      if (no === nr) return true;
      if (Math.abs(no.length - nr.length) > Math.max(4, Math.max(no.length, nr.length) * 0.2)) return false;
      if (similarity(no, nr) < 0.94) return false;
      return true;   // 同题名视为同一文献，年代差异多为版次/误识
    });
    if (!hit) { out.push(r); continue; }
    // 补齐缺失字段，保留先出现的条目
    if (!hit.authors && r.authors) hit.authors = r.authors;
    if (!hit.venue && r.venue) hit.venue = r.venue;
    if (!hit.year && r.year) hit.year = r.year;
  }
  return out;
}

/* ---------------- 页脚引文（按版面结构定位，不依赖序号字形） ---------------- */

/** 序号只作为辅助信号：①…⑳、〔1〕、【1】、[1]、（1）、1.、缺字标记、参见 */
function isFootnoteStart(text) {
  const s = String(text || '').trim();
  return /^[\uE000-\uF8FF]/.test(s) ||
    /^[\u744F-\u7469]/.test(s) ||
    /^(?:\uFFFD|\?)+[〕】\]）)]/.test(s) ||            // 字体缺字：〔1〕被导出为 �?〕
    /^[①-⑳]/.test(s) ||
    /^[〔【\[（(]\s*\d{1,3}\s*[〕】\]）)]/.test(s) ||
    /^\d{1,3}\s*[.、．]\s*\S/.test(s) ||
    /^(参见|參見|［[^］]{1,6}］)/.test(s);
}

function isPageNumberLine(text) {
  const s = normalizeWidth(String(text || '')).trim();
  if (!s) return true;
  return /^[—–\-－―·\s]*\d{1,4}[—–\-－―·\s]*$/.test(s) ||
    /^第?\s*\d{1,4}\s*[页頁]?$/.test(s);
}

function joinFootnoteLines(lines) {
  let out = '';
  for (const raw of lines) {
    const l = String(raw || '').trim();
    if (!l) continue;
    if (!out) { out = l; continue; }
    out += (/[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(l)) ? ' ' + l : l;
  }
  return out;
}

/** 是否像一条引文：中文书名号 / 西文题录 / 年份+页码·出版信息 / 档案出处 */
function looksLikeCitation(text) {
  const t = normalizeWidth(String(text || '')).trim();
  if (t.length < 6) return false;
  if (isPageNumberLine(t)) return false;
  // 作者简介 / 基金项目 / 收稿日期 不是引文
  if (META_LINE_RE.test(t)) return false;
  const hasBook = /《[^》]{2,120}》/.test(t);
  const hasQuote = /[“"][^”"]{4,160}[”"]/.test(t);
  const hasYear = YEAR_RE.test(t);
  const hasPage = PAGE_RE.test(t);
  const hasPub = PUB_RE.test(t);
  const hasArchive = /(藏|编|編|载|載|转引自|轉引自|参见|參見)/.test(t);
  if (hasBook || hasQuote) {
    if (hasYear || hasPage || hasPub) return true;
    if (hasArchive && hasBook) return true;
    return hasYear;
  }
  const latin = (t.match(/[A-Za-z]/g) || []).length;
  const cjk = (t.match(/[\u4e00-\u9fff]/g) || []).length;
  if (latin > cjk * 2 && latin >= 8) {
    if (hasYear && (hasPage || hasPub)) return true;
    // 西文短式引用：Author, Title, p. 12.（可无年份）
    if (hasPage && /[,，]/.test(t) && latin >= 12) return true;
    // 无页码无出版社，但“作者, 标题, 年份”结构完整
    if (hasYear && /[,，]/.test(t) && latin >= 20) return true;
  }
  if (hasYear && (hasPage || hasPub)) return true;
  return false;
}

function pageContentLines(page) {
  const pageH = (page && page.height) || 0;
  const boxes = page && Array.isArray(page.boxes) ? page.boxes : [];
  return boxes
    .filter(b => b && Array.isArray(b.box) && b.box.length === 4 && String(b.text || '').trim())
    .map(b => ({ text: String(b.text).trim(), x: b.box[0], top: b.box[1], w: b.box[2], h: b.box[3] }))
    .filter(l => l.top >= -2 && (!pageH || l.top < pageH + 4) && !isPageNumberLine(l.text) && !META_LINE_RE.test(l.text))
    .sort((a, b) => a.top - b.top);
}

/**
 * 从页末向上取连续的一段：字号不大于正文、行距明显更紧、紧贴页末。
 * 不要求存在 ①②③ 等序号，因此对 〔1〕、无序号、字体缺字的 PDF 同样有效。
 */
function footnoteBlock(page) {
  const lines = pageContentLines(page);
  if (lines.length < 2) return null;
  const pageH = (page && page.height) || (lines[lines.length - 1].top + lines[lines.length - 1].h);
  const bodyH = median(lines.filter(l => l.top < pageH * 0.6).map(l => l.h)) ||
    median(lines.map(l => l.h)) || 10;
  const gaps = [];
  for (let i = 0; i < lines.length - 1; i++) {
    gaps.push(Math.max(0, lines[i + 1].top - (lines[i].top + lines[i].h)));
  }

  let start = lines.length - 1;
  const inner = [];
  while (start > 0) {
    const above = lines[start - 1];
    const gap = gaps[start - 1];
    const ref = inner.length ? median(inner) : null;
    if (above.h > bodyH * 1.04) break;                       // 字号回到正文大小
    if (ref !== null && gap > Math.max(9, ref * 2.1)) break;  // 行距突然拉大（正文/表格与脚注分界）
    if (ref === null && gap > Math.max(16, bodyH * 1.8)) break;
    inner.push(gap);
    start--;
  }

  const block = lines.slice(start);
  if (!block.length) return null;
  if (block[0].top < pageH * 0.35) return null;
  if (median(block.map(l => l.h)) > bodyH * 1.05) return null;
  return { lines: block, bodyH };
}

/** 将脚注区拆成一条条脚注：优先序号，其次首行缩进，最后按行距 */
function splitFootnoteBlock(lines) {
  if (!lines || !lines.length) return [];
  const modeX = (arr) => {
    const xs = new Map();
    for (const x of arr) {
      const k = Math.round(x / 4) * 4;
      xs.set(k, (xs.get(k) || 0) + 1);
    }
    let best = 0;
    let most = -1;
    for (const [k, n] of xs) if (n > most) { best = k; most = n; }
    return best;
  };
  // 条目起点以“序号所在行”的缩进为准；正文续行通常缩进更深
  const markerXs = lines.filter(l => isFootnoteStart(l.text)).map(l => l.x);
  const entryX = markerXs.length ? modeX(markerXs) : modeX(lines.map(l => l.x));

  const groups = [];
  let cur = [];
  let prev = null;
  for (const l of lines) {
    const marker = isFootnoteStart(l.text);
    const atEntryX = Math.abs(l.x - entryX) <= 6;
    const prevAtEntryX = prev ? Math.abs(prev.x - entryX) <= 6 : false;
    const gap = prev ? Math.max(0, l.top - (prev.top + prev.h)) : 0;
    const newEntry = !cur.length ||
      (marker && cur.length > 0) ||
      (atEntryX && !prevAtEntryX) ||
      (gap > Math.max(12, (prev ? prev.h : 10) * 1.8));
    if (newEntry && cur.length) { groups.push(cur); cur = []; }
    cur.push(l);
    prev = l;
  }
  if (cur.length) groups.push(cur);
  return groups.map(g => joinFootnoteLines(g.map(l => l.text))).filter(Boolean);
}

/** 一条脚注里可能并列多条引文（用分号隔开）；仅在新片段像“新引文”时切分 */
function splitCitationSegments(text) {
  const normalized = String(text || '')
    .replace(/[。．.]\s*(?=(?:参见|參見|又见|又見|另见|另見))/g, '；');
  const parts = normalized.split(/[;；]/);
  const out = [];
  let cur = '';
  for (const p of parts) {
    const t = p.trim();
    if (cur && (/《/.test(t) || /^(参见|參見|［)/.test(t) || YEAR_RE.test(t))) {
      out.push(cur);
      cur = t;
    } else {
      cur = cur ? cur + '；' + p : p;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** 兜底：脚注与正文同字号、版面检测不出时，从页末向上取连续的“带序号/像引文”行 */
function footnoteTailByCitation(page) {
  const lines = pageContentLines(page);
  if (lines.length < 2) return null;
  const pageH = (page && page.height) || (lines[lines.length - 1].top + lines[lines.length - 1].h);
  let start = lines.length;
  while (start > 0) {
    const l = lines[start - 1];
    if (l.top < pageH * 0.45) break;
    const t = String(l.text || '').trim();
    if (isFootnoteStart(t) && t.length > 6) { start--; continue; }
    if (start < lines.length && looksLikeCitation(t)) { start--; continue; }
    break;
  }
  if (start >= lines.length || start === 0) return null;
  const block = lines.slice(start);
  if (!block.length || !looksLikeCitation(block.map(l => l.text).join(''))) return null;
  return { lines: block, bodyH: median(lines.map(l => l.h)) || 10 };
}

/** 文末“注释”式尾注：整页基本由 ①/〔1〕/PUA 序号条目组成时，按条目解析 */
function endnoteCitations(pages) {
  const n = (pages || []).length;
  if (!n) return [];
  const start = n <= 2 ? 0 : Math.max(1, Math.floor(n * 0.55));
  const texts = [];
  for (let i = start; i < n; i++) {
    const page = pages[i];
    if (!page || !Array.isArray(page.boxes) || !page.boxes.length) continue;
    const rawLines = page.boxes.map(b => String(b.text || '').trim()).filter(Boolean);
    const bodyLines = rawLines.filter(t => !isPageNumberLine(t) && !/^万方数据$/.test(t));
    if (!bodyLines.length) continue;
    const markers = bodyLines.filter(t => isFootnoteStart(t) && stripMarker(t).trim().length >= 2).length;
    const markerChars = bodyLines
      .filter(t => isFootnoteStart(t) && stripMarker(t).trim().length >= 2)
      .reduce((n, t) => n + stripMarker(t).length, 0);
    const bodyChars = bodyLines.reduce((n, t) => n + t.length, 0);
    // 该页应以注释条目为主（按字数占比判断），而不是正文 + 页底脚注
    if (markers >= 3 && bodyChars > 0 && markerChars >= bodyChars * 0.5) texts.push(...bodyLines);
  }
  if (!texts.length) return [];

  const groups = [];
  let cur = null;
  for (const t of texts) {
    if (isPageNumberLine(t) || /^万方数据$/.test(t) || /^参考文献$/.test(t)) continue;
    const hasContent = stripMarker(t).trim().length >= 2;
    if (isFootnoteStart(t) && hasContent) {
      if (cur) groups.push(cur);
      cur = [t];
    } else if (cur) {
      cur.push(t);
    }
  }
  if (cur) groups.push(cur);

  const out = [];
  for (const g of groups) {
    const text = joinFootnoteLines(g);
    if (text.length < 6) continue;
    for (const seg of splitCitationSegments(text)) {
      if (!looksLikeCitation(seg)) continue;
      const parsed = parseEntry(seg);
      if (!parsed.title || parsed.title.length < 2) continue;
      parsed.authors = String(parsed.authors || '').replace(/^(参见|參見|参据|參據)\s*/, '');
      out.push(parsed);
    }
  }
  return out;
}

function footnoteCitations(pages) {
  const out = [];
  for (const page of pages || []) {
    if (!page || !Array.isArray(page.boxes) || !page.boxes.length) continue;
    const block = footnoteBlock(page) || footnoteTailByCitation(page);
    if (!block) continue;
    for (const text of splitFootnoteBlock(block.lines)) {
      if (text.length < 6) continue;
      for (const seg of splitCitationSegments(text)) {
        if (!looksLikeCitation(seg)) continue;
        const parsed = parseEntry(seg);
        if (!parsed.title || parsed.title.length < 2) continue;
        parsed.authors = String(parsed.authors || '').replace(/^(参见|參見|参据|參據)\s*/, '');
        out.push(parsed);
      }
    }
  }
  return out;
}

/* ---------------- 匹配 ---------------- */

function matchTitle(title, candidates) {
  const nt = norm(title);
  if (!nt || nt.length < 2) return null;
  let best = null;
  for (const c of candidates) {
    const nc = norm(c.title);
    if (!nc) continue;
    let score = 0;
    if (nc === nt) score = 1;
    else if (nc.length >= 3 && nt.length >= 3 && (nc.includes(nt) || nt.includes(nc))) {
      const ratio = Math.min(nc.length, nt.length) / Math.max(nc.length, nt.length);
      score = ratio >= 0.55 ? 0.9 * ratio + 0.1 : 0;
    } else {
      score = similarity(nc, nt);
    }
    if (score >= 0.86 && (!best || score > best.score)) best = { c, score };
  }
  return best;
}

/* ---------------- 题录 / 研究名称 ---------------- */

function firstPageMeta(pages, body, fallbackTitle) {
  const page = pages && pages[0];
  let title = '';
  let authors = '';
  let venue = '';
  let year = '';
  let topText = '';
  const keywords = [];

  if (page && Array.isArray(page.boxes) && page.boxes.length) {
    const boxes = page.boxes.filter(b => b.box && b.box.length === 4 && b.text);
    const pageH = page.height || Math.max(...boxes.map(b => b.box[1] + b.box[3]));
    const heights = boxes.map(b => b.box[3]).sort((a, b) => a - b);
    const med = heights[Math.floor(heights.length / 2)] || 20;
    const titleBoxes = boxes
      .filter(b => b.box[1] > pageH * 0.04 && b.box[1] < pageH * 0.5 &&
        b.box[3] >= med * 1.3 && String(b.text).trim().length >= 4)
      .sort((a, b) => a.box[1] - b.box[1]);
    if (titleBoxes.length) {
      const first = titleBoxes[0];
      const group = [first];
      for (const b of titleBoxes.slice(1, 3)) {
        if (b.box[1] - (group[group.length - 1].box[1] + group[group.length - 1].box[3]) < med * 2.2) group.push(b);
        else break;
      }
      title = group.map(b => b.text).join('');
      const after = boxes
        .filter(b => b.box[1] > first.box[1] + first.box[3] && b.box[1] < pageH * 0.35 &&
          String(b.text).trim().length <= 40 && !/[。；;]/.test(b.text))
        .sort((a, b) => a.box[1] - b.box[1])[0];
      if (after) authors = String(after.text).replace(/^(作者|著者|撰稿)[：:]\s*/, '').trim();
      if (authors && /^[\s*＊·・—–\-－_=。，,、]+$/.test(authors)) authors = '';
      topText = boxes
        .filter(b => b.box[1] < pageH * 0.45)
        .sort((a, b) => a.box[1] - b.box[1])
        .map(b => String(b.text).trim())
        .join('\n');
    }
  }

  if (!title) {
    const firstLine = String(body || '').split(/\n/).map(s => s.trim()).find(Boolean);
    const hasBoxes = page && Array.isArray(page.boxes) && page.boxes.length > 0;
    title = hasBoxes ? (firstLine || fallbackTitle || '') : (fallbackTitle || firstLine || '');
  }
  const firstText = (page && page.text) || String(body || '').slice(0, 3000);
  if (!authors) {
    const am = firstText.match(/(?:作者|著者|撰稿)[：:]\s*([^\n]{2,40})/);
    if (am) authors = am[1].trim();
  }
  const ym = firstText.match(/(?:18|19|20)\d{2}/);
  if (ym) year = ym[0];
  const vm = (topText || firstText).match(/([^\n]{2,40}(?:学报|學報|期刊|杂志|雜誌|出版社|大学出版社|大學出版社|Journal|University|Press)[^\n]{0,30})/i);
  if (vm) venue = vm[1].trim().slice(0, 80);

  // 关键词：允许「关键词：」「〔关键词〕」「［关键词］」「Keywords:」，并按分号/逗号/空白拆开
  const kwText = normalizeWidth(String(body || ''));
  const kwRe = /(?:^|\n|[。.!！?？])\s*[\[〔【(]?\s*(?:关键词|关键字|Keywords?)\s*[\]〕】)]?\s*[：:]?\s*([^\n]{2,240})/gi;
  let m;
  while ((m = kwRe.exec(kwText)) !== null) {
    const raw = m[1]
      .split(/(?:中图分类号|文献标识码|文章编号|DOI|Abstract|摘要)\s*[：:]?/i)[0]
      .replace(/^[\s:：,，、;；.。]+/, '')
      .replace(/[\s:：,，、;；.。]+$/, '');
    raw.split(/[；;，,、\s]+/).map(s => s.trim()).filter(Boolean).forEach(k => {
      const token = k
        .replace(/^[\[\]()（）【】〔〕“”"'《》]+|[\[\]()（）【】〔〕“”"'《》]+$/g, '')
        .replace(/^[：:]+|[：:]+$/g, '')
        .trim();
      if (!token || token.length > 20) return;
      if (/^(?:中图分类号|文献标识码|文章编号|DOI)$/i.test(token)) return;
      if (!keywords.includes(token)) keywords.push(token);
    });
  }

  const researchName = String(title || '').replace(/^《|》$/g, '').slice(0, 60);
  return { title: title.trim(), authors, year, venue, keywords, researchName };
}

/* ---------------- 专题建议 ---------------- */

function suggestTopics(text, topicNames) {
  const nt = norm(text);
  if (!nt) return [];
  const out = [];
  for (const name of topicNames || []) {
    const nn = norm(name);
    if (!nn || nn.length < 2) continue;
    let score = 0;
    if (nt.includes(nn)) score = 1;
    else score = similarity(nt, nn);
    if (score >= 0.6) out.push({ name, score: Number(score.toFixed(2)) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 6);
}

/* ---------------- 入口 ---------------- */

/**
 * @param {object} rec 论据记录
 * @param {Array} pages OCR 页数据（可空）
 * @param {Array} topicNames 现有专题名
 * @param {Array} candidates 可匹配的文献/史料 [{id,kind,title,authors,year}]
 */
function analyze(rec, pages, topicNames, candidates) {
  const meta = firstPageMeta(pages, rec.body, rec.title);
  const section = referencesSection(rec.body);
  const noteSection = notesSection(rec.body);
  const notes = parseNotes(noteSection);
  const bodyRefs = splitEntries(section).map(parseEntry).map(r => Object.assign({}, r, { origin: 'references' }));
  const noteRefs = endnoteCitations(pages).map(r => Object.assign({}, r, { origin: 'endnote' }));
  const footRefs = footnoteCitations(pages).map(r => Object.assign({}, r, { origin: 'footnote' }));
  // 知网 HTML 的参考文献是作者给定的完整列表，重复条目往往对应正文不同的引注编号，保留原编号
  const isHtmlImport = /知网 HTML 导入/.test(String(rec.source || ''));
  const rawRefs = bodyRefs.concat(noteRefs, footRefs);
  const refs = (isHtmlImport ? rawRefs : dedupeRefs(rawRefs)).map(r => {
    const hit = matchTitle(r.title, candidates || []);
    return Object.assign({}, r, {
      id: 'R' + Math.random().toString(36).slice(2, 8).toUpperCase(),
      matchedKind: hit ? hit.c.kind : '',
      matchedId: hit ? hit.c.id : '',
      matchScore: hit ? Number(hit.score.toFixed(2)) : 0,
      status: hit ? 'matched' : 'unmatched'
    });
  });
  const suggestionText = [meta.title, meta.keywords.join(' '), meta.researchName].join(' ');
  const topics = suggestTopics(suggestionText, topicNames);
  return {
    meta, refs, notes, topics,
    generatedAt: new Date().toISOString(),
    hasReferenceSection: !!section,
    hasNotesSection: !!noteSection,
    footnoteCount: footRefs.length,
    endnoteCount: noteRefs.length
  };
}

module.exports = { analyze, referencesSection, notesSection, parseNotes, splitEntries, parseEntry, footnoteCitations, endnoteCitations, footnoteBlock, looksLikeCitation, norm, similarity, matchTitle };
