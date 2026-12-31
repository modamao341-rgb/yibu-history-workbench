'use strict';

/**
 * 年号换算库：
 *  - 内置明清常用年号与民国纪年（BUILTIN）
 *  - 内置中国汉至清完整 Markdown 年号库（lib/data/年号库-汉-清.md，含公元前负数年份）
 *  - 支持用户自定义年号（extra，优先级最高）
 * 数据格式：{ name, start, end, note, group }
 *   start / end 为公历数字年份（公元前用负数，如 建元 = (-140, -135)）；
 *   extra 为元年对应的公历（如民国 extra=1912，即民国元年=1912）。
 *   group：中国 / 自定义，用于同名年号的优先级与界面分组。
 *
 * 换算支持到日（月、日可选）：
 *   双向换算：公历 → 农历（1768-6-11 → 乾隆33年四月廿七），年号 + 农历月日 → 公历（乾隆33 6 11 → 1768-7-24）。
 *   亦支持 乾隆33年6月11日 / 乾隆三十三年六月十一日 / 1768-6-11 / 前140。
 *   帝制年号（汉-清）的月日按农历（夏历）换算：闰月写作「闰六」「闰6」；民国起行公历，不做换算。
 *   同名年号按 自定义 > 中国 优先；可用前缀指定分组，如「中国:嘉庆3」。
 *   换算结果附带 atYear：该公历年同时期的全部在行年号。
 */

const fs = require('fs');
const path = require('path');
const lunar = require('./lunar');

const BUILTIN = [
  // ---- 明 ----
  { name: '洪武', start: 1368, end: 1398, note: '明太祖' },
  { name: '建文', start: 1399, end: 1402, note: '明惠帝' },
  { name: '永乐', start: 1403, end: 1424, note: '明成祖' },
  { name: '洪熙', start: 1425, end: 1425, note: '明仁宗' },
  { name: '宣德', start: 1426, end: 1435, note: '明宣宗' },
  { name: '正统', start: 1436, end: 1449, note: '明英宗' },
  { name: '景泰', start: 1450, end: 1457, note: '明代宗' },
  { name: '天顺', start: 1457, end: 1464, note: '明英宗' },
  { name: '成化', start: 1465, end: 1487, note: '明宪宗' },
  { name: '弘治', start: 1488, end: 1505, note: '明孝宗' },
  { name: '正德', start: 1506, end: 1521, note: '明武宗' },
  { name: '嘉靖', start: 1522, end: 1566, note: '明世宗' },
  { name: '隆庆', start: 1567, end: 1572, note: '明穆宗' },
  { name: '万历', start: 1573, end: 1620, note: '明神宗' },
  { name: '泰昌', start: 1620, end: 1620, note: '明光宗' },
  { name: '天启', start: 1621, end: 1627, note: '明熹宗' },
  { name: '崇祯', start: 1628, end: 1644, note: '明思宗' },
  // ---- 清 ----
  { name: '顺治', start: 1644, end: 1661, note: '清世祖' },
  { name: '康熙', start: 1662, end: 1722, note: '清圣祖' },
  { name: '雍正', start: 1723, end: 1735, note: '清世宗' },
  { name: '乾隆', start: 1736, end: 1795, note: '清高宗' },
  { name: '嘉庆', start: 1796, end: 1820, note: '清仁宗' },
  { name: '道光', start: 1821, end: 1850, note: '清宣宗' },
  { name: '咸丰', start: 1851, end: 1861, note: '清文宗' },
  { name: '同治', start: 1862, end: 1874, note: '清穆宗' },
  { name: '光绪', start: 1875, end: 1908, note: '清德宗' },
  { name: '宣统', start: 1909, end: 1911, note: '清末帝' },
  // ---- 民国 ----
  { name: '民国', start: 1912, end: 1949, note: '民国纪年（元年=1912）', extra: 1912 }
];

/** 内置 Markdown 年号库（随应用打包，位于 lib/data/）：仅保留中国年号 */
const MD_LIBS = [
  { file: '年号库-汉-清.md', group: '中国', note: '汉至清年号' }
];
// 年份允许负数（公元前），如 "建元": (-140, -135)
const ENTRY_RE = /"([^"]+)":\s*\((-?\d+)\s*,\s*(-?\d+)\)/g;
let mdCache = null;
/** 被用户“删除”的内置年号分类（中国）：仅隐藏，不删数据文件，可随时恢复 */
let hiddenGroups = new Set();

function setHiddenGroups(list) {
  hiddenGroups = new Set((list || []).map(String));
}

/** 解析内置 Markdown 年号库（形如 `"宽永": (1624, 1644)`），只读一次并缓存 */
function mdEntries() {
  if (mdCache) return mdCache;
  mdCache = [];
  for (const lib of MD_LIBS) {
    let text = '';
    try {
      text = fs.readFileSync(path.join(__dirname, 'data', lib.file), 'utf8');
    } catch (e) { continue; }   // 数据文件缺失时静默跳过（不影响中国年号）
    const seen = new Set();
    let m;
    ENTRY_RE.lastIndex = 0;
    while ((m = ENTRY_RE.exec(text)) !== null) {
      // 去重键含年段：同库同名不同年段是不同时代的同年号（如 建元/甘露/永平），须全部保留
      const k = `${m[1]}|${m[2]}|${m[3]}`;
      if (seen.has(k)) continue;
      seen.add(k);
      mdCache.push({ name: m[1], start: Number(m[2]), end: Number(m[3]), note: lib.note, group: lib.group });
    }
  }
  return mdCache;
}

/** 两段年份是否重叠（end 缺省视为单年） */
function overlap(a, b) {
  const ae = a.end == null ? a.start : a.end;
  const be = b.end == null ? b.start : b.end;
  return a.start <= be && b.start <= ae;
}

/** 内置年号总表：BUILTIN + Markdown 年号库（只算一次；年号库是静态数据） */
let builtinCache = null;
function builtinEntries() {
  if (builtinCache) return builtinCache;
  const out = BUILTIN.map(r => Object.assign({}, r, { group: r.group || '中国' }));
  const key = r => `${r.name}|${r.start}|${r.end}`;
  const seen = new Set(out.map(key));
  for (const r of mdEntries()) {
    const k = key(r);
    if (seen.has(k)) continue;                                  // 完全同年段 → 去重（如明治/大正/昭和、洪武…崇祯）
    // 同分组同名且年段重叠 → 保留内置条目（自带帝号说明），如 宣统 1909-1911（库作 1909-1912）
    if (out.some(o => (o.group || '中国') === r.group && o.name === r.name && overlap(o, r))) continue;
    seen.add(k);
    out.push(r);
  }
  builtinCache = out;
  return out;
}

/** 换算用全表：自定义 > 内置（中国）——数组顺序即同名冲突时的优先级 */
function allEntries(extra) {
  const custom = (extra || []).filter(r => r && r.name)
    .map(r => Object.assign({}, r, { group: r.group || '自定义' }));
  return custom.concat(builtinEntries().filter(r => !hiddenGroups.has(r.group || '中国')));
}

const GROUP_ORDER = ['自定义', '中国'];

/**
 * 某公历年同时期的全部年号（中国 / 自定义），按分组优先级排序。
 * 用于换算处「同时期纪年」展示：1644 → 中国 崇祯 17、顺治 1 ……
 * @param {number} year 公历年（负数为公元前）
 * @param {Array} extra 用户自定义年号
 * @returns {Array<{group,name,start,end,note,yearNum}>}
 */
function reignsAt(year, extra) {
  const y = Number(year);
  if (year == null || year === '' || Number.isNaN(y)) return [];
  const hits = allEntries(extra).filter(r =>
    r.start != null && (r.end == null ? y >= r.start : (y >= r.start && y <= r.end)));
  const seen = new Set();
  const out = [];
  for (const r of hits) {
    const group = r.group || '中国';
    const k = `${group}|${r.name}|${r.start}|${r.end}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const base = r.extra != null ? r.extra : r.start;   // 元年对应的公历年
    out.push({
      group, name: r.name, start: r.start, end: r.end, note: r.note || '',
      yearNum: y >= base ? y - base + 1 : null          // 该年在本年号中的第几年
    });
  }
  out.sort((a, b) =>
    (GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group)) ||
    (a.start - b.start) ||
    (a.name.length - b.name.length));
  return out;
}

const CN_DIGITS = {
  '零': 0, '〇': 0, '一': 1, '壹': 1, '二': 2, '贰': 2, '两': 2, '三': 3, '叁': 3,
  '四': 4, '肆': 4, '五': 5, '伍': 5, '六': 6, '陆': 6, '七': 7, '柒': 7,
  '八': 8, '捌': 8, '九': 9, '玖': 9, '十': 10, '拾': 10, '百': 100, '佰': 100
};

/** 解析阿拉伯数字或中文数字（支持 十三 / 二十 / 一百零五 / 廿三 / 初五 等） */
function toNumber(raw) {
  if (raw == null) return NaN;
  const s0 = String(raw).trim();
  if (!s0) return NaN;
  if (/^\d+$/.test(s0)) return parseInt(s0, 10);
  // 农历日写法：初五 / 廿三 / 廿九 / 卅
  const s = s0
    .replace(/^初/, '')
    .replace(/^廿/, '二十')
    .replace(/^卅/, '三十')
    .replace(/^卌/, '四十');
  let section = 0; // 百位及以上
  let num = 0;     // 十位及以下
  let has = false;
  for (const ch of s) {
    const d = CN_DIGITS[ch];
    if (d === undefined) return NaN;
    has = true;
    if (d >= 100) {
      section += (num || 1) * d;
      num = 0;
    } else if (d === 10) {
      num = (num || 1) * 10;   // 十 → 10；二十 → 20
    } else if (num >= 10) {
      num += d;                 // 十三 → 13
    } else {
      num = num * 10 + d;       // 二百五十 → 250
    }
  }
  const total = section + num;
  return has && total > 0 ? total : NaN;
}

/**
 * 把 "33 6 11" / "33年6月11日" / "三十三·六·十一" 拆成 [年, 月, 日] 文本片段。
 * 注意：不能先删空格再解析——"乾隆33 6 11" 删空格会变成 33611。
 */
function splitParts(s) {
  return String(s == null ? '' : s)
    .replace(/[\u0020\u3000\t]+/g, '-')          // 空格作分隔
    .replace(/[年月日]/g, '-')                    // 年月日作分隔
    .replace(/[、，,．。・·•\/]+/g, '-')          // 其它常用分隔符
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .split('-')
    .filter(x => x !== '');
}

/** 公历年份文本："1768" / "公元前 140"（负数年份视为公元前） */
function ceYearText(y) {
  const n = Number(y);
  if (y == null || y === '' || Number.isNaN(n)) return '';
  return n < 0 ? `公元前 ${Math.abs(n)}` : String(n);
}

/** 年段文本："1736-1795" / "公元前 140-公元前 135" / "1450" */
function rangeText(start, end) {
  if (start == null) return '';
  const a = ceYearText(start);
  if (end == null || end === start) return a;
  return `${a}-${ceYearText(end)}`;
}

/** 换算结果 → 公历日期文本："1768 年 6 月 11 日" / "公元前 140 年" */
function ceText(r) {
  if (!r || r.ce == null) return '';
  let s = `${ceYearText(r.ce)} 年`;
  if (r.month != null) s += ` ${r.month} 月`;
  if (r.day != null) s += ` ${r.day} 日`;
  return s;
}

/** 校验月/日，返回错误提示或空串 */
function checkMD(m, d) {
  if (m != null && (m < 1 || m > 12)) return `月份数值需在 1–12，收到「${m}」`;
  if (d != null && (d < 1 || d > 31)) return `日期数值需在 1–31，收到「${d}」`;
  return '';
}

/** 该年号年是否行农历（夏历）：中国帝制年号（1911 年及以前）行农历，民国与自定义行公历 */
function lunarMode(reign, ce) {
  const group = reign.group || '中国';
  if (group === '自定义') return 'solar';
  if (group === '中国') return ce <= 1911 ? 'lunar' : 'solar';
  return 'solar';
}

const CN_DIGIT = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const CN_MONTH_NAME = { '正': 1, '元': 1, '冬': 11, '腊': 12, '臘': 12 };
/** 1–30 → 农历日：初一 / 初十 / 十一 / 二十 / 廿三（写作 二十三）/ 三十 */
function cnDayText(n) {
  const d = Number(n);
  if (!Number.isFinite(d) || d < 1 || d > 30) return String(n);
  if (d <= 10) return '初' + CN_DIGIT[d];
  if (d < 20) return '十' + CN_DIGIT[d - 10];
  if (d === 20) return '二十';
  if (d < 30) return '二十' + CN_DIGIT[d - 20];
  return '三十';
}

/** 农历月日文本："六月十一" / "闰六月十一" */
function lunarDateText(l) {
  if (!l) return '';
  return `${lunar.monthText(l.month, l.leap)}${cnDayText(l.day)}`;
}

/**
 * 公历日期 → 农历（并给出当时的年号）。
 * 用于「输入公历、自动显示农历」：1768-6-11 → 乾隆33年四月廿七（农历）。
 * 朔闰表覆盖公元前 140 – 1911 年；1912 年起民国行公历，返回 out-of-range。
 * @param {number} ceYear 公历年（负数为公元前）
 * @param {number} ceMonth
 * @param {number} ceDay
 * @param {Array} extra 用户自定义年号
 * @param {string} [group] 年号分组（中国 / 日本 / 琉球），默认中国；该组无年号时退回中国
 * @returns {{ok:boolean, text?:string, lunar?:object, reign?:object, code?:string}}
 */
function solarLunar(ceYear, ceMonth, ceDay, extra, group) {
  if (ceYear == null || ceYear === '') return { ok: false, code: 'no-date' };
  const y = Number(ceYear);
  if (!Number.isFinite(y)) return { ok: false, code: 'no-date' };
  if (ceMonth == null || ceDay == null || ceMonth === '' || ceDay === '') return { ok: false, code: 'no-day' };
  const m = Number(ceMonth);
  const d = Number(ceDay);
  if (!Number.isFinite(m) || !Number.isFinite(d)) return { ok: false, code: 'no-day' };

  const cv = lunar.solarToLunar(y, m, d);
  if (!cv.ok) return { ok: false, code: cv.code };

  // 农历年在岁首附近会与公历年相差一年，年号按农历年计
  const pick = g => reignsAt(cv.year, extra).filter(r => r.group === g && r.yearNum != null);
  let rs = pick(group || '中国');
  if (!rs.length) rs = pick('中国');
  const reign = rs.length ? { name: rs[0].name, yearNum: rs[0].yearNum, group: rs[0].group } : null;
  const text = (reign ? `${reign.name}${reign.yearNum}年` : '') + lunarDateText(cv);
  return {
    ok: true,
    text,
    lunar: { year: cv.year, month: cv.month, leap: cv.leap, day: cv.day },
    reign
  };
}

/**
 * 将输入的纪年文本换算为公历（可精确到日）。
 * @param {string} text 例："乾隆33 6 11" / "嘉靖3" / "万历十二年" / "民国26" / "1768-6-11" / "前140"
 * @param {Array} extra 用户自定义年号列表
 * @returns {{ok,ce,month,day,display,warn,alias,atYear,...}} atYear=该公历年同时期的全部年号
 */
function convert(text, extra) {
  const raw = String(text == null ? '' : text).trim();
  const result = {
    input: raw, ok: false, reign: null, yearNum: null,
    ce: null, month: null, day: null, display: '', note: '', warn: '', alias: '',
    atYear: []
  };
  if (!raw) return result;

  // 可选分组前缀：「中国:嘉庆3」「自定义:...」
  let input = raw;
  let group = null;
  const gm = input.match(/^\s*(中国|自定义)\s*[:：·]\s*/);
  if (gm) {
    group = gm[1];
    input = input.slice(gm[0].length).trim();
    if (!input) { result.warn = `已选择「${group}」分组，请接着输入年号`; return result; }
  }

  const all = allEntries(extra);

  // 直接输入公历（可带月日、可为公元前）：1524 / 1768-6-11 / 1768 6 11 / 1768年6月11日 / 前140 / -140
  const ceM = input.match(/^(公元前|前)?\s*(-?)(\d{1,4})(?!\d)/);
  if (ceM && (ceM[1] || ceM[3].length >= 3)) {
    const year = (ceM[1] || ceM[2] === '-') ? -Number(ceM[3]) : Number(ceM[3]);
    const p = splitParts(input.slice(ceM[0].length));
    const m = p.length > 0 ? toNumber(p[0]) : NaN;
    const d = p.length > 1 ? toNumber(p[1]) : NaN;
    const month = Number.isNaN(m) ? null : m;
    const day = Number.isNaN(d) ? null : d;
    const err = checkMD(month, day);
    if (err) { result.warn = err; return result; }
    if (p.length > 1 && month == null) { result.warn = `「${p[0]}」不是有效月份，如需写日期请用 1768-6-11`; return result; }
    result.ok = true;
    result.ce = year;
    result.month = month;
    result.day = day;
    result.calendar = 'solar';

    // 输入公历 → 顺带换算农历（公元前 140 – 1911 年；1912 年起行公历，不换算）
    let lunarPart = '';
    if (month != null && day != null) {
      const sl = solarLunar(year, month, day, extra);
      if (sl.ok) {
        result.lunar = sl.lunar;
        result.lunarText = sl.text;
        lunarPart = ` → ${sl.text}（农历）`;
      } else if (sl.code === 'bad-date') {
        result.ok = false;
        result.warn = `公历 ${ceText(result)}不存在，请核对日期`;
        return result;
      }
    }
    result.display = `${year < 0 ? '' : '公历 '}${ceText(result)}${lunarPart}`;
    result.atYear = reignsAt(year, extra);
    return result;
  }

  // 年号匹配：分组前缀优先，其次按名字长度从长到短、按数组顺序（自定义 > 中国）
  let pool = all;
  if (group) {
    if (hiddenGroups.has(group)) {
      result.warn = `「${group}」分类已删除，可在「年号库」恢复后再用`;
      return result;
    }
    pool = all.filter(e => e.group === group);
    if (!pool.length) { result.warn = `年号库中没有「${group}」分组（可用：中国 / 自定义）`; return result; }
  }
  const names = pool.map(r => r.name).sort((a, b) => b.length - a.length);
  let reign = null;
  for (const n of names) {
    if (input.startsWith(n)) { reign = pool.find(r => r.name === n); break; }
  }
  if (!reign) {
    // 命中的年号属于“已删除”的分类时给出明确提示
    const hiddenHit = builtinEntries().find(r => hiddenGroups.has(r.group || '中国') && input.startsWith(r.name));
    result.warn = hiddenHit
      ? `「${hiddenHit.name}」属于已删除的「${hiddenHit.group || '中国'}」分类，可在「年号库」恢复`
      : '未匹配到年号，可到「年号库」自行增补';
    return result;
  }

  result.reign = reign.name;
  result.reignGroup = reign.group || '中国';
  result.note = reign.note || '';

  // 同名年号提示（如 嘉庆：中国 1796-1820 / 日本 1387-1389；甘露：同组另有 256-260）
  const alts = all.filter(r => r.name === reign.name &&
    (r.group !== reign.group || r.start !== reign.start || r.end !== reign.end));
  if (alts.length) {
    const cross = alts.filter(r => r.group !== reign.group);
    const same = alts.filter(r => r.group === reign.group);
    const parts = [];
    if (cross.length) parts.push(cross.map(r => `${r.group} ${rangeText(r.start, r.end)}`).join('、'));
    if (same.length) parts.push(same.map(r => rangeText(r.start, r.end)).join('、'));
    result.alias = `同名另有：${parts.join('；')}` +
      (cross.length ? `（可用「${cross[0].group}:${reign.name}」指定）` : '');
  }

  let rest = input.slice(reign.name.length);
  rest = rest.replace(/^元(?=[年月日\u0020\u3000]|$)/, '1');   // 元年 → 1年
  const parts = splitParts(rest);

  if (!parts.length) {
    result.ok = true;
    result.display = `${reign.name}（${rangeText(reign.start, reign.end)} 年）`;
    return result;
  }
  const num = toNumber(parts[0]);
  if (Number.isNaN(num)) {
    result.warn = `「${parts[0]}」无法识别为年数，可输入如 嘉靖3 / 万历十二年`;
    return result;
  }

  // 月 / 日（可选；尾随的非数字段视为说明文字，忽略）
  let month = null;
  let day = null;
  let leap = false;
  if (parts.length > 1) {
    let tok = String(parts[1]).trim();
    if (/^闰/.test(tok)) { leap = true; tok = tok.replace(/^闰/, ''); }
    else if (/闰$/.test(tok)) { leap = true; tok = tok.replace(/闰$/, ''); }
    let m = toNumber(tok);
    if (Number.isNaN(m)) m = CN_MONTH_NAME[tok] || NaN;   // 正月 / 冬月 / 腊月 / 元月
    if (!Number.isNaN(m)) month = m;
  }
  if (parts.length > 2 && month != null) {
    const d = toNumber(parts[2]);
    if (!Number.isNaN(d)) day = d;
  }
  const err = checkMD(month, day);
  if (err) { result.ok = false; result.warn = err; return result; }

  const base = reign.extra != null ? reign.extra : reign.start;
  const ce = base + num - 1;
  result.ok = true;
  result.yearNum = num;
  result.ce = ce;
  result.month = month;
  result.day = day;

  // 帝制年号的月日为农历，换算成当时行用的公历（1582 年前为儒略历）
  let convNote = '';
  if (month != null && lunarMode(reign, ce) === 'lunar') {
    if (!lunar.hasYear(ce)) {
      convNote = '（该年农历表暂缺，按公历同月日处理）';
    } else {
      const cv = lunar.lunarToSolar(ce, month, leap, day == null ? 1 : day);
      if (!cv.ok && cv.code === 'no-leap') {
        result.ok = false;
        result.warn = `${reign.name}${parts[0]}年没有${lunar.monthText(month, true)}` +
          (cv.leap ? `（该年闰${lunar.monthText(cv.leap, false)}）` : '（该年无闰月）');
        return result;
      }
      if (!cv.ok && cv.code === 'bad-day') {
        result.ok = false;
        result.warn = `${reign.name}${parts[0]}年${lunar.monthText(month, leap)}只有 ${cv.len} 天，请核对日期`;
        return result;
      }
      if (cv.ok) {
        result.calendar = 'lunar';
        result.lunar = { year: ce, month, leap, day };
        result.ce = cv.year;
        result.month = cv.month;
        result.day = day == null ? null : cv.day;
      }
    }
  }

  if (result.calendar === 'lunar') {
    result.display = `${reign.name}${parts[0]}年${lunar.monthText(month, leap)}` +
      `${day == null ? '' : cnDayText(day) + '日'}（农历） → ${result.ce < 0 ? '' : '公历 '}${ceText(result)}${convNote}`;
  } else {
    result.display = `${reign.name}${parts[0]}年${month ? ` ${month} 月` : ''}${day ? ` ${day} 日` : ''} → ${ce < 0 ? '' : '公历 '}${ceText(result)}${convNote}`;
  }
  if (reign.end && ce > reign.end) result.warn = `注意：${ceYearText(ce)} 已超出 ${reign.name} 年号范围（${rangeText(reign.start, reign.end)}）`;
  result.atYear = reignsAt(result.ce, extra);
  return result;
}

module.exports = {
  BUILTIN, MD_LIBS, convert, toNumber, builtinEntries, allEntries, mdEntries,
  ceText, ceYearText, rangeText, splitParts, reignsAt, lunarMode, cnDayText,
  lunarDateText, solarLunar, lunar, setHiddenGroups
};
