'use strict';
/** 农历表校验：对照有明确"农历/公历"双日期的史实 */
const lunar = require('../lib/lunar');

const cases = [
  /* 说明, 农历年, 月, 闰, 日, 期望公历（1582 前为儒略历） */
  ['崇祯十七年正月初一', 1644, 1, false, 1, [1644, 2, 8]],
  ['顺治元年五月初二（清军入京）', 1644, 5, false, 2, [1644, 6, 6]],
  ['顺治十一年三月十八（康熙生）', 1654, 3, false, 18, [1654, 5, 4]],
  ['康熙五十年八月十三（乾隆生）', 1711, 8, false, 13, [1711, 9, 25]],
  ['康熙六十一年十一月十三（康熙崩）', 1722, 11, false, 13, [1722, 12, 20]],
  ['乾隆二十五年十月初六（嘉庆生）', 1760, 10, false, 6, [1760, 11, 13]],
  ['乾隆四十七年八月初十（道光生）', 1782, 8, false, 10, [1782, 9, 16]],
  ['嘉庆四年正月初三（乾隆崩）', 1799, 1, false, 3, [1799, 2, 7]],
  ['道光十一年六月初九（咸丰生）', 1831, 6, false, 9, [1831, 7, 17]],
  ['道光十五年十月初十（慈禧生）', 1835, 10, false, 10, [1835, 11, 29]],
  ['咸丰六年三月二十三（同治生）', 1856, 3, false, 23, [1856, 4, 27]],
  ['同治十年六月二十八（光绪生）', 1871, 6, false, 28, [1871, 8, 14]],
  ['光绪二十六年正月初一（1900 春节）', 1900, 1, false, 1, [1900, 1, 31]],
  ['光绪三十二年正月十四（宣统生）', 1906, 1, false, 14, [1906, 2, 7]],
  ['宣统三年十二月二十五（清帝退位次日）', 1911, 12, false, 25, [1912, 2, 12]],
  /* 闰月：1770 闰五月 / 1906 闰四月 */
  ['乾隆三十五年闰五月初一', 1770, 5, true, 1, null],
  ['光绪三十二年闰四月十五', 1906, 4, true, 15, null]
];

let fail = 0;
for (const [name, y, m, leap, d, want] of cases) {
  const r = lunar.lunarToSolar(y, m, leap, d);
  if (!r.ok) { console.log('FAIL', name, JSON.stringify(r)); fail++; continue; }
  const got = [r.year, r.month, r.day];
  const okStr = want ? (got.join('-') === want.join('-') ? 'OK  ' : 'FAIL') : 'INFO';
  if (okStr === 'FAIL') fail++;
  console.log(okStr, name, '→', got.join('-'), want ? `（期望 ${want.join('-')}）` : '');
  // 反向校验
  const back = lunar.solarToLunar(r.year, r.month, r.day);
  const backOk = back.ok && back.year === y && back.month === m && back.day === d && !!back.leap === !!leap;
  if (!backOk) { console.log('  反向 FAIL', JSON.stringify(back)); fail++; }
}

/* 结构校验：每年 12/13 个月、月长 29/30、闰月号合法、年与年首尾相接 */
const fs = require('fs');
const path = require('path');
const txt = fs.readFileSync(path.join(__dirname, '..', 'lib', 'data', 'lunar-table.txt'), 'utf8').split(/\r?\n/).filter(s => s && s[0] !== '#');
let prev = null;
let n = 0;
for (const line of txt) {
  const [y, start, bits, leap] = line.trim().split(/\s+/);
  const lens = bits.split('').map(c => (c === '1' ? 30 : 29));
  if (lens.length !== 12 && lens.length !== 13) { console.log('FAIL 月数', y); fail++; }
  if (lens.some(l => l !== 29 && l !== 30)) { console.log('FAIL 月长', y); fail++; }
  if (bits.length === 12 && Number(leap) !== 0) { console.log('FAIL 12 月却有闰', y); fail++; }
  if (bits.length === 13 && !(Number(leap) >= 1 && Number(leap) <= 12)) { console.log('FAIL 闰月号', y); fail++; }
  if (prev && prev.y + 1 === Number(y)) {
    const gap = Number(start) - (prev.start + prev.lens.reduce((a, b) => a + b, 0));
    if (gap !== 0) { console.log('FAIL 接续', prev.y, '→', y, 'gap', gap); fail++; }
  }
  prev = { y: Number(y), start: Number(start), lens };
  n++;
}
console.log(`结构校验 ${n} 年完成`);

/* 与 lunar-javascript（1900-1911）逐日对照 */
const { Solar } = require('lunar-javascript');
let cmp = 0, bad = 0;
for (let y = 1900; y <= 1911; y++) {
  for (let m = 1; m <= 12; m++) {
    for (let d = 1; d <= 28; d++) {
      const l = Solar.fromYmd(y, m, d).getLunar();
      let lm = l.getMonth();
      const leap = lm < 0; if (leap) lm = -lm;
      const mine = lunar.solarToLunar(y, m, d);
      cmp++;
      if (!mine.ok || mine.month !== lm || mine.day !== l.getDay() || !!mine.leap !== leap) {
        bad++;
        if (bad <= 8) console.log('FAIL 对照', `${y}-${m}-${d}`, 'mine', JSON.stringify(mine), 'ref', [lm, leap, l.getDay()]);
      }
    }
  }
}
console.log(`与 lunar-javascript 对照 ${cmp} 天，不一致 ${bad}`);
fail += bad;

console.log(fail === 0 ? 'ALL PASS' : `FAILURES: ${fail}`);
process.exit(fail === 0 ? 0 : 1);
