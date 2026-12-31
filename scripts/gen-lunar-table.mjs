/**
 * 生成 lib/data/lunar-table.txt —— 农历朔闰表（公元前 140 – 1911）。
 *
 * 数据来源：
 *   · 1900 – 1911：lunar-javascript（与紫金山天文台颁行农历一致）
 *   · 公元前 140 – 1899：date-chinese（《Calendrical Calculations》天文推算；
 *     与当时颁行历法在个别年份可能有一日之差，属文献学已知范围）
 *
 * 每行：农历年 正月初一JDN 月序(1=大月30天，索引0=正月) 闰月(0=无)
 * 运行时按 JDN 推算，1582-10-15 之前按儒略历显示（与陈垣《二十史朔闰表》一致）。
 *
 * 用法：
 *   node scripts/gen-lunar-table.mjs            # 生成
 *   node scripts/gen-lunar-table.mjs --probe 1768 1770
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { CalendarChinese } from 'date-chinese';

const require = createRequire(import.meta.url);
const { Lunar, LunarYear } = require('lunar-javascript');
const { julian } = require('astronomia');

/* ---------------- 儒略日工具（JDN 与历法无关） ---------------- */

export function jdnFromGregorian(y, m, d) {
  const a = Math.floor((14 - m) / 12);
  const yy = y + 4800 - a;
  const mm = m + 12 * a - 3;
  return d + Math.floor((153 * mm + 2) / 5) + 365 * yy +
    Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) - 32045;
}

export function gregorianFromJdn(J) {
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

export function julianFromJdn(J) {
  const c = J + 32082;
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor((1461 * d) / 4);
  const m = Math.floor((5 * e + 2) / 153);
  const day = e - Math.floor((153 * m + 2) / 5) + 1;
  const month = m + 3 - 12 * Math.floor(m / 10);
  const year = d - 4800 + Math.floor(m / 10);
  return { year, month, day };
}

/** 1582-10-15 起格里历，之前儒略历（与陈垣表、张培瑜表一致） */
export const REFORM_JDN = 2299161;
export function civilFromJdn(J) {
  return J >= REFORM_JDN ? gregorianFromJdn(J) : julianFromJdn(J);
}

/* ---------------- date-chinese 取值（只用 fromGregorian / newYear） ---------------- */

const dc = new CalendarChinese();
const probe = new CalendarChinese();

/** JDE（date-chinese 的"午夜"值）→ JDN */
function jdeToJdn(jde) {
  const g = new julian.CalendarGregorian().fromJDE(jde + 0.5);
  return jdnFromGregorian(Math.trunc(g.year), g.month, Math.trunc(g.day));
}

/** 某个 JDN 对应的农历（用公历前推日期查询，避开 toJDE 的闰月 bug） */
function lunarAtJdn(J) {
  const g = gregorianFromJdn(J);
  probe.fromGregorian(g.year, g.month, g.day);
  return { m: probe.month, leap: !!probe.leap, day: probe.day, epochYear: probe.yearFromEpochCycle() };
}

const astro = y => (y < 0 ? y + 1 : y);      // app 纪年（负数=公元前）→ 天文纪年

function startOfYear(y) {
  if (y >= 1900 && y <= 1912) {
    const s = Lunar.fromYmd(y, 1, 1).getSolar();
    return jdnFromGregorian(s.getYear(), s.getMonth(), s.getDay());
  }
  return jdeToJdn(dc.newYear(astro(y)));
}

/** 农历年各月（含闰月）的月长，从正月初一起累加 */
function monthsOfYear(y) {
  let start = startOfYear(y);
  const end = startOfYear(y + 1);
  let months;

  if (y >= 1900 && y <= 1911) {
    const ms = LunarYear.fromYear(y).getMonths();
    const i = ms.findIndex(x => x.getMonth() === 1);
    months = [];
    let seen = 0;
    for (let k = i; k < ms.length; k++) {
      const mm = ms[k].getMonth();
      if (mm < 0) {                       // 闰月紧跟其本月
        months.push({ m: -mm, leap: true, len: ms[k].getDayCount() });
        continue;
      }
      months.push({ m: mm, leap: false, len: ms[k].getDayCount() });
      if (++seen === 12) {
        const nx = ms[k + 1];             // 闰十二月
        if (nx && nx.getMonth() === -12) months.push({ m: 12, leap: true, len: nx.getDayCount() });
        break;
      }
    }
  } else {
    // 从 newYear(y) 起逐朔前进，直到读到下一年正月（newYear 偶尔会偏一个月，以回读月号为准）
    months = [];
    let cur = start;
    let guard = 0;
    while (true) {
      const info = lunarAtJdn(cur);
      if (info.day !== 1) throw new Error(`朔日校验失败 y=${y} JDN=${cur}`);
      if (months.length > 0 && info.m === 1 && info.epochYear === astro(y) + 1) break;
      if (months.length === 0 && info.m !== 1) {          // 多出来的上一年十二月
        let next = null;
        for (const gap of [29, 30]) if (lunarAtJdn(cur + gap).day === 1) { next = cur + gap; break; }
        if (next == null) throw new Error(`找不到下月朔 y=${y} JDN=${cur}`);
        start = next;
        cur = next;
        if (++guard > 3) throw new Error(`年初偏移过大 y=${y}`);
        continue;
      }
      let next = null;
      for (const gap of [29, 30]) {
        if (lunarAtJdn(cur + gap).day === 1) { next = cur + gap; break; }
      }
      if (next == null) throw new Error(`找不到下月朔 y=${y} JDN=${cur}`);
      months.push({ m: info.m, leap: info.leap, len: next - cur });
      cur = next;
      if (++guard > 16) throw new Error(`月份过多 y=${y}`);
    }
  }

  // 月号一律按位置重排：12 个月即正月…十二月；13 个月由闰月位置决定（闰月重复前一号）
  if (months.length === 12) {
    months.forEach((mo, i) => { mo.m = i + 1; mo.leap = false; });
  } else if (months.length === 13) {
    let li = months.findIndex(x => x.leap);
    if (li < 0) {
      for (let i = 1; i < months.length; i++) {
        const d = months[i].m - months[i - 1].m;
        if (d !== 0 && d !== 1) { li = i; break; }
      }
    }
    if (li < 0) throw new Error(`闰月位置未知 y=${y}`);
    months.forEach((mo, i) => {
      mo.leap = i === li;
      mo.m = i < li ? i + 1 : (i === li ? li : i);
    });
  } else {
    throw new Error(`月份数异常 y=${y} n=${months.length}`);
  }

  if (process.env.LUNAR_DEBUG) {
    console.error('DBG', y, 'start', start, 'end', end, months.map(x => `${x.m}${x.leap ? '闰' : ''}(${x.len})`).join(' '));
  }

  const seq = months.filter(x => !x.leap).map(x => x.m).join(',');
  if (seq !== '1,2,3,4,5,6,7,8,9,10,11,12') throw new Error(`月序异常 y=${y} -> ${seq}`);
  if (months.filter(x => x.leap).length > 1) throw new Error(`闰月异常 y=${y}`);
  if (months.some(x => x.len !== 29 && x.len !== 30)) throw new Error(`月长异常 y=${y}`);
  const total = months.reduce((s, x) => s + x.len, 0);
  if (start + total !== end) throw new Error(`年长不吻合 y=${y} ${start}+${total}!=${end}`);
  return { start, months };
}

/* ---------------- 主流程 ---------------- */

const FROM = -140;
const TO = 1911;
const OUT = path.join(process.cwd(), 'lib', 'data', 'lunar-table.txt');

function build() {
  const lines = [
    '# 农历朔闰表（自动生成，勿手改；生成脚本 scripts/gen-lunar-table.mjs）',
    '# 农历年 正月初一JDN 月序(1=大月30天，第1位为正月) 闰月(0=无)',
    '# 1900 年起据 lunar-javascript（颁行农历）；此前据 date-chinese 天文推算',
    '# 1582-10-15 之前按儒略历显示，与陈垣《二十史朔闰表》一致'
  ];
  const t0 = Date.now();
  const failed = [];
  let count = 0;
  for (let y = FROM; y <= TO; y++) {
    if (y === 0) continue;              // 无公元 0 年
    try {
      const { start, months } = monthsOfYear(y);
      const bits = months.map(x => (x.len === 30 ? '1' : '0')).join('');
      const leap = months.find(x => x.leap);
      lines.push(`${y} ${start} ${bits} ${leap ? leap.m : 0}`);
      count++;
    } catch (e) {
      failed.push(`${y}(${e.message})`);
    }
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, lines.join('\n') + '\n', 'utf8');
  console.log(`写入 ${OUT}：${count} 年，${(fs.statSync(OUT).size / 1024).toFixed(1)} KB，耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (failed.length) console.log(`未能推算 ${failed.length} 年（运行时按公历同月日兜底）：${failed.join(', ')}`);
}

if (process.argv[2] === '--scan') {
  const fails = [];
  for (let y = FROM; y <= TO; y++) {
    try { monthsOfYear(y); } catch (e) { fails.push([y, e.message]); }
  }
  console.log('失败年份数', fails.length);
  console.log(fails.map(f => `${f[0]}: ${f[1]}`).join('\n'));
} else if (process.argv[2] === '--probe') {
  const a = Number(process.argv[3] || 1768);
  const b = Number(process.argv[4] || a);
  for (let y = a; y <= b; y++) {
    const r = monthsOfYear(y);
    const c = civilFromJdn(r.start);
    console.log(y, `${c.year}-${c.month}-${c.day}`, r.months.map(x => `${x.m}${x.leap ? '闰' : ''}(${x.len})`).join(' '));
  }
} else {
  build();
}
