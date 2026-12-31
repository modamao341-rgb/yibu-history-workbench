'use strict';
/**
 * 农历（夏历）换算 —— 读 lib/data/lunar-table.txt（由 scripts/gen-lunar-table.mjs 生成）。
 *
 * 用法：
 *   lunar.lunarToSolar(1768, 6, false, 11)  // 乾隆33年六月十一日 → {ok:true, year:1768, month:7, day:24}
 *   lunar.solarToLunar(1768, 7, 24)         // → {ok:true, year:1768, month:6, leap:false, day:11}
 *
 * 说明：
 *   · 表覆盖公元前 140 – 1911 年（汉至清），1912 年起民国行公历，无需换算。
 *   · 1582-10-15 之前按儒略历给出日期（与陈垣《二十史朔闰表》、张培瑜《三千五百年历日天象》一致），
 *     之后按格里历（公历）。
 *   · 年份口径与应用一致：负数表示公元前（-140 = 公元前 140 年），无公元 0 年。
 */

const fs = require('fs');
const path = require('path');

const REFORM_JDN = 2299161;          // 1582-10-15

/* ---------------- 儒略日 ---------------- */

function jdnFromGregorian(y, m, d) {
  const a = Math.floor((14 - m) / 12);
  const yy = y + 4800 - a;
  const mm = m + 12 * a - 3;
  return d + Math.floor((153 * mm + 2) / 5) + 365 * yy +
    Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) - 32045;
}

function jdnFromJulian(y, m, d) {
  const a = Math.floor((14 - m) / 12);
  const yy = y + 4800 - a;
  const mm = m + 12 * a - 3;
  return d + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - 32083;
}

function gregorianFromJdn(J) {
  let l = J + 68569;
  const n = Math.floor((4 * l) / 146097);
  l -= Math.floor((146097 * n + 3) / 4);
  const i = Math.floor((4000 * (l + 1)) / 1461001);
  l = l - Math.floor((1461 * i) / 4) + 31;
  const j = Math.floor((80 * l) / 2447);
  const day = l - Math.floor((2447 * j) / 80);
  l = Math.floor(j / 11);
  const month = j + 2 - 12 * l;
  const year = 100 * (n - 49) + i + l;
  return { year, month, day };
}

function julianFromJdn(J) {
  const c = J + 32082;
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor((1461 * d) / 4);
  const m = Math.floor((5 * e + 2) / 153);
  const day = e - Math.floor((153 * m + 2) / 5) + 1;
  const month = m + 3 - 12 * Math.floor(m / 10);
  const year = d - 4800 + Math.floor(m / 10);
  return { year, month, day };
}

/** JDN → 当时行用的历日（1582-10-15 起格里历，之前儒略历） */
function civilFromJdn(J) {
  return J >= REFORM_JDN ? gregorianFromJdn(J) : julianFromJdn(J);
}

/** 当时行用的历日 → JDN */
function jdnFromCivil(y, m, d) {
  const beforeReform = y < 1582 || (y === 1582 && (m < 10 || (m === 10 && d < 15)));
  return beforeReform ? jdnFromJulian(y, m, d) : jdnFromGregorian(y, m, d);
}

/* ---------------- 农历表 ---------------- */

let table = null;      // Map<年份, { start, lens:number[], leap:number }>
let years = null;      // 升序年份数组（供公历→农历二分）

function load() {
  if (table) return table;
  table = new Map();
  years = [];
  const file = path.join(__dirname, 'data', 'lunar-table.txt');
  const txt = fs.readFileSync(file, 'utf8');
  for (const line of txt.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s[0] === '#') continue;
    const [y, start, bits, leap] = s.split(/\s+/);
    const year = Number(y);
    if (!Number.isFinite(year) || !bits) continue;
    table.set(year, {
      start: Number(start),
      lens: bits.split('').map(c => (c === '1' ? 30 : 29)),
      leap: Number(leap) || 0
    });
    years.push(year);
  }
  years.sort((a, b) => a - b);
  return table;
}

/** 该农历年是否有表数据（公元前 140 – 1911） */
function hasYear(y) {
  load();
  return table.has(Number(y));
}

/** 该农历年的闰月（0 = 无） */
function leapMonthOf(y) {
  load();
  const row = table.get(Number(y));
  return row ? row.leap : 0;
}

/** 月份在当年月序中的下标（含闰月），不成立返回 -1 */
function monthIndex(row, month, leap) {
  let idx = 0;
  for (let m = 1; m <= 12; m++) {
    if (m === month) {
      if (!leap) return idx;
      return row.leap === month ? idx + 1 : -1;
    }
    idx++;
    if (row.leap === m) idx++;
  }
  return -1;
}

/** 表内年份（应用口径：负数=公元前） */
function rowOf(y) {
  load();
  return table.get(Number(y)) || null;
}

/** 农历 → 当时行用的公历日期 */
function lunarToSolar(y, month, leap, day) {
  const row = rowOf(y);
  if (!row) return { ok: false, code: 'no-table' };
  const m = Number(month);
  const d = Number(day);
  if (!Number.isFinite(m) || m < 1 || m > 12) return { ok: false, code: 'bad-month' };
  if (leap && row.leap !== m) return { ok: false, code: 'no-leap', leap: row.leap };
  const idx = monthIndex(row, m, !!leap);
  if (idx < 0) return { ok: false, code: 'bad-month' };
  const len = row.lens[idx];
  if (!Number.isFinite(d) || d < 1 || d > len) return { ok: false, code: 'bad-day', len };
  let off = d - 1;
  for (let i = 0; i < idx; i++) off += row.lens[i];
  const jdn = row.start + off;
  const c = civilFromJdn(jdn);
  // 天文纪年（有 0 年）→ 应用口径（无 0 年）
  return { ok: true, year: c.year <= 0 ? c.year - 1 : c.year, month: c.month, day: c.day, jdn };
}

/** 当时行用的公历日期 → 农历（年份按应用口径：负数表示公元前，无公元 0 年） */
function solarToLunar(y, month, day) {
  load();
  const yy = Number(y);
  const mm = Number(month);
  const dd = Number(day);
  // 应用纪年 → 天文纪年（公元前 1 年 = 天文 0 年）；儒略日算法用天文纪年
  const astro = yy < 0 ? yy + 1 : yy;
  const jdn = jdnFromCivil(astro, mm, dd);
  // 校验日期真实存在（如 1768-2-30、1582-10-5 至 10-14 改历空档）
  const back = civilFromJdn(jdn);
  if (back.year !== astro || back.month !== mm || back.day !== dd) return { ok: false, code: 'bad-date' };
  if (astro === 1582 && mm === 10 && dd >= 5 && dd <= 14) return { ok: false, code: 'bad-date' };
  // 年份区间按 JDN 二分：找到 start <= jdn 的最大年份
  let lo = 0;
  let hi = years.length - 1;
  let hit = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (table.get(years[mid]).start <= jdn) { hit = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  if (hit < 0) return { ok: false, code: 'out-of-range' };
  const row = table.get(years[hit]);
  let off = jdn - row.start;
  let idx = 0;
  while (idx < row.lens.length && off >= row.lens[idx]) { off -= row.lens[idx]; idx++; }
  if (idx >= row.lens.length) return { ok: false, code: 'out-of-range' };
  // 下标 → 月号 / 是否闰
  let m = 0;
  let leap = false;
  let i = 0;
  for (let k = 1; k <= 12; k++) {
    if (i === idx) { m = k; break; }
    i++;
    if (row.leap === k) {
      if (i === idx) { m = k; leap = true; break; }
      i++;
    }
  }
  if (!m) return { ok: false, code: 'out-of-range' };
  return { ok: true, year: years[hit], month: m, leap, day: off + 1, jdn };
}

/** 月份中文写法（用于提示）：6 → "六月"，闰 6 → "闰六月" */
const CN_MONTH = ['', '正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
function monthText(month, leap) {
  const m = Number(month);
  const name = CN_MONTH[m] ? `${CN_MONTH[m]}月` : `${m} 月`;
  return (leap ? '闰' : '') + name;
}

module.exports = {
  REFORM_JDN,
  jdnFromGregorian, jdnFromJulian, gregorianFromJdn, julianFromJdn,
  civilFromJdn, jdnFromCivil,
  hasYear, leapMonthOf, lunarToSolar, solarToLunar, monthText,
  /* 供测试：强制重新读表 */
  _reset() { table = null; years = null; }
};
