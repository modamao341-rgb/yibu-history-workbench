'use strict';
// 数据层自检：node scripts/test-lib.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const store = require('../lib/store');
const seed = require('../lib/seed');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'histlib-'));
store.init(tmp);
const seeded = store.seedIfEmpty(seed);
console.log('seed:', seeded, 'total:', store.info().total);

// 年号换算
const cases = [['嘉靖3', 1524], ['万历十二年', 1584], ['康熙', null], ['元年-洪武', null], ['洪武元年', 1368], ['民国26', 1937], ['1524', 1524], ['光绪三十四年', 1908], ['一百二十', NaN]];
for (const [inp, exp] of cases) {
  const r = store.convertReign(inp);
  console.log(`convert ${inp} -> ce=${r.ce} display="${r.display}" warn="${r.warn}"`);
}

// —— 日期换算（本次新增）——
const dateCases = [
  ['乾隆33 6 11', 1768, 7, 24],            // 农历六月十一 → 公历 7-24（本次新增换算）
  ['乾隆33年6月11日', 1768, 7, 24],
  ['乾隆三十三年六月十一日', 1768, 7, 24],
  ['1768-6-11', 1768, 6, 11],              // 直接写公历，不换算
  ['1768 6 11', 1768, 6, 11],
  ['乾隆 6 11', 1741, 12, null],           // 年 6、月十一月（农历十一月起于公历 12 月）
  ['乾隆33', 1768, null, null],
  ['乾隆元年', 1736, null, null],
  ['乾隆33 13', null, null, null],    // 月份越界 → 拒绝
  ['1768-13-2', null, null, null],    // 公历路径月份越界 → 拒绝
  ['万历十二年以后', 1584, null, null]  // 尾随文字忽略
];
for (const [inp, ce, mo, dy] of dateCases) {
  const r = store.convertReign(inp);
  const pass = r.ce === ce && (r.month == null ? mo == null : r.month === mo) && (r.day == null ? dy == null : r.day === dy);
  console.log(`${pass ? 'ok  ' : 'FAIL'} convertDate ${JSON.stringify(inp)} -> ce=${r.ce} month=${r.month} day=${r.day} (expect ${ce}/${mo}/${dy}) display="${r.display}"`);
  if (!pass) process.exitCode = 1;
}

// —— 年号库仅保留中国（不含日本/琉球）——
const libCases = [
  ['尚真3', null],        // 琉球年号已移除
  ['明治3', null],        // 日本年号已移除
  ['日本:嘉庆3', null],   // 日本分组已移除
  ['中国:嘉庆3', 1798],   // 中国分组可用
  ['嘉庆3', 1798],        // 无前缀默认中国
  ['令和', null],
  ['宽永2', null]         // 日本年号已移除
];
for (const [inp, ce] of libCases) {
  const r = store.convertReign(inp);
  console.log(`${r.ce === ce ? 'ok  ' : 'FAIL'} convertLib ${inp} -> ce=${r.ce} (expect ${ce})`);
  if (r.ce !== ce) process.exitCode = 1;
}
const nhList = store.nianhaoList();
const groups = new Set(nhList.builtin.map(x => x.group));
console.log(`年号库总量 ${nhList.total}，分组：${[...groups].join(' / ')}`);
if (groups.has('日本') || groups.has('琉球')) { console.log('FAIL 年号库仍包含日本/琉球分组'); process.exitCode = 1; }
if (!groups.has('中国')) { console.log('FAIL 年号库缺少中国分组'); process.exitCode = 1; }

// —— 汉-清年号库已植入（本次新增）——
const hanCases = [
  ['建元1', -140],        // 西汉（公元前）
  ['建元5年', -136],
  ['前140', -140],        // 直接输入公元前公历
  ['-140', -140],
  ['贞观3', 629],         // 唐（来自汉-清库）
  ['元丰2', 1079],        // 宋（来自汉-清库）
  ['洪武3', 1370],        // 内置明清与汉-清库同年段 → 取内置（带帝号说明）
  ['宣统3', 1911],        // 内置 1909-1911 优先于库内 1909-1912
  ['民国26', 1937]        // 民国元年=1912（修正基准年）
];
for (const [inp, ce] of hanCases) {
  const r = store.convertReign(inp);
  console.log(`${r.ce === ce ? 'ok  ' : 'FAIL'} convertHan ${inp} -> ce=${r.ce} (expect ${ce}) display="${r.display}"`);
  if (r.ce !== ce) process.exitCode = 1;
}
const bceDisplay = store.convertReign('建元1');
const bceOk = bceDisplay.ok && bceDisplay.display.includes('公元前 140');
console.log(`${bceOk ? 'ok  ' : 'FAIL'} 公元前年号显示 -> "${bceDisplay.display}"`);
if (!bceOk) process.exitCode = 1;

const chinaCount = nhList.builtin.filter(x => (x.group || '中国') === '中国').length;
console.log(`中国分组年号 ${chinaCount} 条`);
if (chinaCount < 400) { console.log('FAIL 汉-清年号库未并入中国分组'); process.exitCode = 1; }
const xuantong = nhList.builtin.filter(x => x.name === '宣统');
if (xuantong.length !== 1 || xuantong[0].end !== 1911) { console.log('FAIL 宣统应只保留内置一条 1909-1911'); process.exitCode = 1; }
const jianyuan = nhList.builtin.filter(x => x.name === '建元');
console.log(`建元同年号不同年段 ${jianyuan.length} 条：${jianyuan.map(x => `${x.start}-${x.end}`).join('、')}`);
if (jianyuan.length !== 3) { console.log('FAIL 汉-清库同年号不同年段未全部保留'); process.exitCode = 1; }

// —— 同时期纪年：仅中国年号 ——
const atCases = [
  ['乾隆33 6 11', [['中国', '乾隆', 33]]],
  ['1768', [['中国', '乾隆', 33]]],
  ['1644', [['中国', '崇祯', 17], ['中国', '顺治', 1]]]
];
for (const [inp, exp] of atCases) {
  const at = store.convertReign(inp).atYear || [];
  const ok = exp.every(([g, n, y]) => at.some(x => x.group === g && x.name === n && x.yearNum === y))
    && at.every(x => x.group !== '日本' && x.group !== '琉球');
  console.log(`${ok ? 'ok  ' : 'FAIL'} atYear ${inp} -> ${at.map(x => `${x.group}:${x.name}${x.yearNum}`).join(' ')}`);
  if (!ok) process.exitCode = 1;
}
// 同名提示：同分组给年段
const aliasGL = store.convertReign('甘露3').alias;
console.log(`${aliasGL.includes('256-260') ? 'ok  ' : 'FAIL'} 同组同年号异年段提示 -> ${aliasGL}`);
if (!aliasGL.includes('256-260')) process.exitCode = 1;

// 查询
console.log('query all:', store.query({}).length);
console.log('search note "胡惟庸":', store.query({ keyword: '胡惟庸', scope: 'note' }).map(s => s.title));
console.log('search body "一条鞭法":', store.query({ keyword: '一条鞭法', scope: 'body' }).length);
console.log('year range 1368-1600:', store.query({ yearFrom: 1368, yearTo: 1600 }).length);
console.log('topic 明清政治制度:', store.query({ topic: '明清政治制度' }).length);
console.log('timeline asc:', store.query({ sort: 'ceAsc' }).slice(0, 3).map(s => `${s.ceYear}:${s.reignRaw}`));
const seedInfo = store.info();
const seedCards = store.listCards();
const seedNh = store.nianhaoList();
const seedOcrSrc = store.query({ keyword: '太祖本纪' })[0];
const seedOcrDoc = seedOcrSrc ? store.ocrGet(seedOcrSrc.id) : null;
const seedPackOk = seedInfo.total === 5 && seedInfo.evidence === 2 && seedInfo.topics === 3 && seedCards.length === 3
  && seedNh.custom.some(x => x.name === '弘光') && seedNh.custom.some(x => x.name === '永历')
  && !!seedOcrDoc && seedOcrDoc.originalFile === '明史卷一_太祖一.png' && seedOcrDoc.pages[0].boxes.length === 11;
console.log(`${seedPackOk ? 'ok  ' : 'FAIL'} 参赛版全分区示例初始化 -> sources=${seedInfo.total} evidence=${seedInfo.evidence} topics=${seedInfo.topics} cards=${seedCards.length} customYears=${seedNh.custom.length}`);
if (!seedPackOk) process.exitCode = 1;

// 新建 / 更新
const saved = store.saveSource({ title: '测试史料', reignRaw: '嘉靖30', source: '测试出处', categories: ['测试/分类'], topics: ['测试专题'], status: '待考证', body: '正文==名词{人物}==测试', note: '笔记' });
console.log('saved:', saved.id, saved.ceYear, saved.title);
const rec = store.getRecord(saved.id);
console.log('reload ok:', rec.body, '|', rec.note, '| topics:', rec.topics);
store.pushHistory(saved.id, 'note', '旧笔记');
console.log('history:', store.getHistory(saved.id).length);

// 导出
const outDir = path.join(tmp, '导出');
console.log('export:', store.exportToFolder([saved.id], outDir, { withHighlights: false }));
const exported = fs.readFileSync(path.join(outDir, fs.readdirSync(outDir)[0]), 'utf8');
console.log('--- 导出内容（无高亮） ---\n' + exported.slice(0, 400));

// 导入
const imported = store.importFiles([path.join(outDir, fs.readdirSync(outDir)[0])]);
console.log('import:', imported, 'total now:', store.info().total);

// —— 月/日：MD 往返 + 排序稳定性（本次新增）——
const dSrc = store.saveSource({ title: '日期史料', reignRaw: '乾隆33 6 11', ceYear: 1768, ceMonth: 6, ceDay: 11, source: '测试出处', body: '正文', note: '' });
console.log(`saveWithDate -> ce=${dSrc.ceYear} month=${dSrc.ceMonth} day=${dSrc.ceDay}`);
if (dSrc.ceYear !== 1768 || dSrc.ceMonth !== 6 || dSrc.ceDay !== 11) { console.log('FAIL 保存未保留月日'); process.exitCode = 1; }
const dMd = fs.readdirSync(outDir);
const dTxt = store.serializeSource(dSrc.id, {});
const hasFields = dTxt.includes('公历月: 6') && dTxt.includes('公历日: 11');
console.log(`${hasFields ? 'ok  ' : 'FAIL'} MD frontmatter 含 公历月/公历日`);
if (!hasFields) process.exitCode = 1;
const dReload = store.getRecord(dSrc.id);
console.log(`${dReload.ceMonth === 6 && dReload.ceDay === 11 ? 'ok  ' : 'FAIL'} 重载后月日一致 -> ${dReload.ceMonth}/${dReload.ceDay}`);
if (!(dReload.ceMonth === 6 && dReload.ceDay === 11)) process.exitCode = 1;

// 同年史料：有日期的按月日升序排前，无日期的排后
store.saveSource({ title: '同年无日期', reignRaw: '乾隆40', ceYear: 1775, source: '测试出处', body: 'a', note: '' });
store.saveSource({ title: '同年月末', reignRaw: '乾隆40 12', ceYear: 1775, ceMonth: 12, source: '测试出处', body: 'b', note: '' });
store.saveSource({ title: '同年月初', reignRaw: '乾隆40 1 5', ceYear: 1775, ceMonth: 1, ceDay: 5, source: '测试出处', body: 'c', note: '' });
const seqAsc = store.query({ sort: 'ceAsc' }).filter(s => s.ceYear === 1775).map(s => s.title);
console.log('同年内升序:', seqAsc.join(' → '));
if (seqAsc.join(',') !== '同年月初,同年月末,同年无日期') { console.log('FAIL 同年排序'); process.exitCode = 1; }
const seqDesc = store.query({ sort: 'ceDesc' }).filter(s => s.ceYear === 1775).map(s => s.title);
console.log('同年内降序:', seqDesc.join(' → '));
if (seqDesc.join(',') !== '同年月末,同年月初,同年无日期') { console.log('FAIL 同年降序排序'); process.exitCode = 1; }
const yf = store.query({ yearFrom: 1775, yearTo: 1775 }).length;
console.log(`按年筛选(1775)命中: ${yf}（应含全部 3 条带日期史料）`);
if (yf < 3) { console.log('FAIL 按年筛选未覆盖月日史料'); process.exitCode = 1; }
const searchDate = store.query({ keyword: '1768-6-11', scope: 'ce' }).length;
console.log(`按完整日期检索(1768-6-11)命中: ${searchDate}`);
if (searchDate < 1) { console.log('FAIL 按完整日期检索失败'); process.exitCode = 1; }

// —— 农历换算（本次新增）——
const nl = require('../lib/nianhao');
const lc = [
  ['乾隆33 6 11', 1768, 7, 24, 'lunar'],
  ['乾隆三十三年六月十一日', 1768, 7, 24, 'lunar'],
  ['康熙23年十二月廿五', 1685, 1, 29, 'lunar'],
  ['光绪二十六年正月初一', 1900, 1, 31, 'lunar'],
  ['宣统三年十二月二十五', 1912, 2, 12, 'lunar'],
  ['民国26 6 11', 1937, 6, 11, undefined]
];
for (const [txt, y, m, d, cal] of lc) {
  const r = nl.convert(txt);
  const ok = r.ok && r.ce === y && r.month === m && r.day === d && (r.calendar || undefined) === cal;
  console.log(`${ok ? 'ok  ' : 'FAIL'} 农历换算 ${txt} -> ${r.ce}-${r.month}-${r.day}（${r.calendar || '公历'}）`);
  if (!ok) { console.log('     ', r.warn || r.display); process.exitCode = 1; }
}
// 闰月校验：乾隆33年无闰月、乾隆35年闰五月
const badLeap = nl.convert('乾隆33 闰6 11');
console.log(`${!badLeap.ok && /没有闰六月/.test(badLeap.warn) ? 'ok  ' : 'FAIL'} 不存在的闰月被拒 -> ${badLeap.warn}`);
if (badLeap.ok || !/没有闰六月/.test(badLeap.warn)) process.exitCode = 1;
const goodLeap = nl.convert('乾隆35 闰5 1');
console.log(`${goodLeap.ok && goodLeap.ce === 1770 && goodLeap.month === 6 && goodLeap.day === 23 ? 'ok  ' : 'FAIL'} 闰五月换算 -> ${goodLeap.ce}-${goodLeap.month}-${goodLeap.day}`);
if (!(goodLeap.ok && goodLeap.ce === 1770 && goodLeap.month === 6 && goodLeap.day === 23)) process.exitCode = 1;
// 小月三十：乾隆33年六月只有 29 天
const badDay = nl.convert('乾隆33 6 30');
console.log(`${!badDay.ok && /只有 29 天/.test(badDay.warn) ? 'ok  ' : 'FAIL'} 小月三十被拒 -> ${badDay.warn}`);
if (badDay.ok || !/只有 29 天/.test(badDay.warn)) process.exitCode = 1;
// 保存后公历年月日与农历换算一致（模拟详情页：换算结果随保存写入）
const lconv = nl.convert('乾隆33 6 11');
const lunarSrc = store.saveSource({ title: '农历史料', reignRaw: '乾隆33 6 11', ceYear: lconv.ce, ceMonth: lconv.month, ceDay: lconv.day, source: '测试出处', body: '正文', note: '' });
const lunarRec = store.getRecord(lunarSrc.id);
const lunarOk = lunarRec.ceYear === 1768 && lunarRec.ceMonth === 7 && lunarRec.ceDay === 24;
console.log(`${lunarOk ? 'ok  ' : 'FAIL'} 农历纪年入库 -> ${lunarRec.ceYear}-${lunarRec.ceMonth}-${lunarRec.ceDay}`);
if (!lunarOk) process.exitCode = 1;
store.deleteSources([lunarSrc.id]);

// —— 公历 → 农历（输入公历，自动显示农历）——
const solarCases = [
  ['1768-6-11', 1768, 4, 27, '乾隆33年四月二十七'],   // 公历 6-11 → 农历四月廿七
  ['1768年6月11日', 1768, 4, 27, '乾隆33年四月二十七'],
  ['1768-1-15', 1767, 11, 26, '乾隆32年十一月二十六'],  // 岁首前属上一年农历
  ['1582-10-15', 1582, 9, 19, '万历10年九月十九']
];
for (const [txt, ly, lm, ld, name] of solarCases) {
  const r = nl.convert(txt);
  const ok = r.ok && r.lunar && r.lunar.year === ly && r.lunar.month === lm && r.lunar.day === ld &&
    r.display.includes(name) && r.display.includes('（农历）');
  console.log(`${ok ? 'ok  ' : 'FAIL'} 公历→农历 ${txt} -> ${r.lunar ? `${r.lunar.year}-${r.lunar.month}-${r.lunar.day}` : '无'}｜${r.display}`);
  if (!ok) process.exitCode = 1;
}
const noLunar = nl.convert('1937-7-7');
console.log(`${noLunar.ok && !noLunar.lunar && !/（农历）/.test(noLunar.display) ? 'ok  ' : 'FAIL'} 民国及以后行公历、不换算农历 -> ${noLunar.display}`);
if (!(noLunar.ok && !noLunar.lunar)) process.exitCode = 1;
const badSolar = nl.convert('1768-2-30');
console.log(`${!badSolar.ok && /不存在/.test(badSolar.warn) ? 'ok  ' : 'FAIL'} 不存在的公历日期被拒 -> ${badSolar.warn}`);
if (badSolar.ok || !/不存在/.test(badSolar.warn)) process.exitCode = 1;
// 公历输入入库后：frontmatter 记农历，列表摘要与导出也带农历
const sconv = nl.convert('1768-6-11');
const solarSrc = store.saveSource({ title: '公历农历史料', reignRaw: '1768-6-11', ceYear: sconv.ce, ceMonth: sconv.month, ceDay: sconv.day, source: '测试出处', body: '正文', note: '' });
const solarRec = store.getRecord(solarSrc.id);
const solarSum = store.query({ ids: [solarSrc.id] })[0];
const solarMd = store.serializeSource(solarSrc.id, { withHighlights: true });
const solarOk = solarRec.lunarText === '乾隆33年四月二十七' &&
  solarSum && solarSum.lunarText === '乾隆33年四月二十七' &&
  solarMd.includes('农历纪年: 乾隆33年四月二十七');
console.log(`${solarOk ? 'ok  ' : 'FAIL'} 公历入库存农历（详情 / 列表摘要 / 导出） -> ${solarRec.lunarText}`);
if (!solarOk) process.exitCode = 1;
store.deleteSources([solarSrc.id]);

// 公元前史料：入库、显示与排序
const bceSrc = store.saveSource({ title: '西汉建元简牍', reignRaw: '建元元年', ceYear: -140, source: '测试出处', body: '正文', note: '' });
const bceFirst = store.query({ sort: 'ceAsc' })[0];
const bceSortOk = bceFirst.id === bceSrc.id && bceFirst.ceYear === -140;
console.log(`${bceSortOk ? 'ok  ' : 'FAIL'} 公元前年份排在最前 -> ${bceFirst.ceYear} 年 ${bceFirst.title}`);
if (!bceSortOk) process.exitCode = 1;
const bceReload = store.getRecord(bceSrc.id);
console.log(`${bceReload.ceYear === -140 ? 'ok  ' : 'FAIL'} 公元前年份 MD 往返 -> ${bceReload.ceYear}`);
if (bceReload.ceYear !== -140) process.exitCode = 1;
store.deleteSources([bceSrc.id]);

// 专题
console.log('topics:', store.listTopics().map(t => `${t.name}:${t.count}`));
store.saveTopic({ id: store.listTopics()[0].id, name: store.listTopics()[0].name + 'X' });
console.log('after rename:', store.query({}).filter(s => s.topics.some(t => t.endsWith('X'))).length);
store.assignTopics([saved.id], '新专题A', true);
console.log('assign:', store.getRecord(saved.id).topics);

// 卡片
console.log('card:', store.addCardRef('测试名词', '人名', saved.id, '摘录片段', '备注').term);
console.log('cards:', store.listCards().length);

// 批量
console.log('bulk:', store.bulkEdit([saved.id], { status: '已结题' }));
console.log('delete:', store.deleteSources([saved.id]));

// —— OCR 导入 / 精校（不跑模型，只测数据层与原件管理）——
const ocrFixture = path.join(__dirname, 'fixtures', 'sample-text.png');
const prepped = store.ocrPrepare([ocrFixture]);
const prepOk = prepped.length === 1 && prepped[0].kind === 'image' &&
  fs.existsSync(path.join(tmp, '_originals', prepped[0].id, prepped[0].file));
console.log(`${prepOk ? 'ok  ' : 'FAIL'} OCR 原件入库 -> ${prepped[0] && prepped[0].id}`);
if (!prepOk) process.exitCode = 1;
const ocrRec = store.ocrCommit({
  id: prepped[0].id, file: prepped[0].file, title: 'OCR 样例',
  layout: 'auto', engine: 'ppocr-v5',
  pages: [{ width: 1100, height: 300, layout: 'horizontal', text: '乾隆三十三年六月十一日',
    boxes: [{ text: '乾隆三十三年六月十一日', score: 0.98, box: [56, 48, 463, 30] }] }]
});
const ocrGot = store.ocrGet(ocrRec.id);
const commitOk = ocrGot.pages.length === 1 && ocrGot.originalFile === prepped[0].file &&
  ocrGot.body.includes('〔第 1 页〕') && ocrGot.body.includes('乾隆三十三年六月十一日') &&
  ocrGot.pages[0].boxes[0].box.join(',') === '56,48,463,30';
console.log(`${commitOk ? 'ok  ' : 'FAIL'} OCR 入库（正文分页 + 原始文件 + 坐标框）-> ${ocrGot.pages.length} 页`);
if (!commitOk) process.exitCode = 1;
store.ocrSave({
  id: ocrRec.id, layout: 'horizontal',
  pages: [
    { width: 1100, height: 300, layout: 'horizontal', boxes: [{ text: '故宫博物院', score: 0.99, box: [10, 20, 200, 30] }] },
    { width: 1100, height: 300, layout: 'horizontal', boxes: [{ text: '第二页文字', score: 0.97, box: [10, 20, 200, 30] }] }
  ]
});
const ocrSaved = store.ocrGet(ocrRec.id);
const saveOk = ocrSaved.pages.length === 2 && ocrSaved.body.includes('故宫博物院') &&
  ocrSaved.body.includes('〔第 2 页〕') && ocrSaved.body.includes('第二页文字') && ocrSaved.layout === 'horizontal';
console.log(`${saveOk ? 'ok  ' : 'FAIL'} 精校保存（改写正文 / 页数 / 排版）-> ${ocrSaved.pages.length} 页`);
if (!saveOk) process.exitCode = 1;
store.deleteSources([ocrRec.id]);
const cleanupOk = !fs.existsSync(path.join(tmp, '_originals', ocrRec.id)) &&
  !fs.existsSync(path.join(tmp, '_state', 'ocr', ocrRec.id + '.json'));
console.log(`${cleanupOk ? 'ok  ' : 'FAIL'} 删除史料时清理 OCR 原件与页数据`);
if (!cleanupOk) process.exitCode = 1;

// 年号库分类：删除（隐藏）/ 恢复（仅中国）
const nhAll = store.nianhaoList();
const cnCount = nhAll.builtin.filter(x => (x.group || '中国') === '中国').length;
const nhAfterDel = store.nianhaoDeleteGroup('中国');
const nhListDel = store.nianhaoList();
const delOk = nhAfterDel.hidden.includes('中国') && nhListDel.total === nhAll.total - cnCount;
console.log(`${delOk ? 'ok  ' : 'FAIL'} 删除中国分类（隐藏 ${cnCount} 条）-> 隐藏=${nhListDel.hidden.join(',')} 总数 ${nhAll.total}→${nhListDel.total}`);
if (!delOk) process.exitCode = 1;
const noQianlong = store.convertReign('乾隆33');
const grpWarn = store.convertReign('中国:乾隆33');
const atNoCn = store.convertReign('1768').atYear.every(x => x.group !== '中国');
const hiddenOk = !noQianlong.ok && /已删除/.test(noQianlong.warn) && /已删除/.test(grpWarn.warn) && atNoCn;
console.log(`${hiddenOk ? 'ok  ' : 'FAIL'} 删除后不参与换算 / 同时期纪年 -> ${noQianlong.warn}`);
if (!hiddenOk) process.exitCode = 1;
store.nianhaoRestoreGroup('中国');
const backQianlong = store.convertReign('乾隆33');
const restoreOk = backQianlong.ok && backQianlong.ce === 1768 && store.nianhaoList().total === nhAll.total;
console.log(`${restoreOk ? 'ok  ' : 'FAIL'} 恢复中国分类 -> 乾隆33 = ${backQianlong.ce}`);
if (!restoreOk) process.exitCode = 1;

// 论据库：一篇文献一条 + 子论据摘录
const firstSourceId = store.query({})[0].id;
const evRec = store.saveSource({
  kind: 'evidence', title: '论据测试文献', docType: '论文', authors: '张三、李四',
  year: '2020', venue: '《测试学报》', volume: '第 3 期', citePages: '12–18', doi: '10.0000/test',
  relatedSourceIds: [firstSourceId], topics: ['测试专题'], body: '文献原文正文', note: ''
});
const evLoaded = store.getRecord(evRec.id);
const evMdOk = evLoaded.kind === 'evidence' && evLoaded.authors === '张三、李四' &&
  evLoaded.citePages === '12–18' && evLoaded.docType === '论文' &&
  evLoaded.relatedSourceIds.length === 1 && evLoaded.relatedSourceIds[0] === firstSourceId;
console.log(`${evMdOk ? 'ok  ' : 'FAIL'} 论据题录 MD 往返 -> ${evLoaded.authors} / ${evLoaded.citePages}`);
if (!evMdOk) process.exitCode = 1;

const evList = store.query({ kind: 'evidence' });
const srcList = store.query({});
const evQueryOk = evList.some(x => x.id === evRec.id) && !srcList.some(x => x.id === evRec.id) &&
  store.info().evidence >= 1;
console.log(`${evQueryOk ? 'ok  ' : 'FAIL'} 论据与史料查询隔离 -> 论据 ${evList.length} 条 / 史料 ${srcList.length} 条`);
if (!evQueryOk) process.exitCode = 1;

const exA = store.saveExcerpt(evRec.id, { text: '这是一段测试论据。', page: 12, note: '判断', topics: ['测试专题'], sourceIds: [firstSourceId] });
const exB = store.saveExcerpt(evRec.id, { text: '第二段论据。', page: 13 });
const exList = store.listExcerpts(evRec.id);
const exOk = exList.length === 2 && exA.page === 12 && exList[0].id === exB.id &&
  store.query({ kind: 'evidence' }).find(x => x.id === evRec.id).excerptCount === 2;
console.log(`${exOk ? 'ok  ' : 'FAIL'} 子论据新增 / 计数 -> ${exList.length} 条`);
if (!exOk) process.exitCode = 1;
store.saveExcerpt(evRec.id, { id: exA.id, text: '修改后的论据。', page: 12, topics: ['测试专题'], sourceIds: [] });
const exUpdated = store.listExcerpts(evRec.id).find(x => x.id === exA.id);
console.log(`${exUpdated.text === '修改后的论据。' ? 'ok  ' : 'FAIL'} 子论据编辑 -> ${exUpdated.text}`);
if (exUpdated.text !== '修改后的论据。') process.exitCode = 1;
const evSearch = store.query({ kind: 'evidence', keyword: '修改后的论据' });
console.log(`${evSearch.some(x => x.id === evRec.id) ? 'ok  ' : 'FAIL'} 子论据内容参与检索 -> ${evSearch.length} 条`);
if (!evSearch.some(x => x.id === evRec.id)) process.exitCode = 1;
store.deleteExcerpt(evRec.id, exB.id);
console.log(`${store.listExcerpts(evRec.id).length === 1 ? 'ok  ' : 'FAIL'} 子论据删除 -> ${store.listExcerpts(evRec.id).length} 条`);
if (store.listExcerpts(evRec.id).length !== 1) process.exitCode = 1;
store.deleteSources([evRec.id]);
const evClean = !fs.existsSync(path.join(tmp, '_state', 'evidence', evRec.id + '.json'));
console.log(`${evClean ? 'ok  ' : 'FAIL'} 删除文献时清理子论据文件`);
if (!evClean) process.exitCode = 1;

// 论据库：自动识别题录 / 引用文献
const refChild = store.saveSource({ kind: 'evidence', title: '琉球国志略', authors: '李四', year: '1990', venue: '中华书局', body: '', note: '' });
const refParent = store.saveSource({
  kind: 'evidence', title: '清代册封与琉球关系研究', authors: '张三', year: '2024', venue: '《测试学报》',
  body: '张三\n2024年 《测试学报》\n关键词：中琉关系；册封\n\n参考文献\n[1] 李四：《琉球国志略》，中华书局，1990年，第12页。\n[2] 王五. 清代册封研究[J]. 历史研究, 2018(3): 45-60.',
  note: ''
});
const analysisRes = store.analyzeEvidence(refParent.id);
const analysedRefs = store.listReferences(refParent.id);
const refMatchOk = analysedRefs.length === 2 &&
  analysedRefs[0].matchedId === refChild.id && analysedRefs[0].status === 'matched' &&
  analysedRefs[1].status === 'unmatched' &&
  /清代/.test(analysisRes.analysis.meta.researchName);
console.log(`${refMatchOk ? 'ok  ' : 'FAIL'} 自动识别引用文献并匹配 -> ${analysedRefs.map(r => `${r.title || r.raw.slice(0, 8)}:${r.status}`).join(' / ')}`);
if (!refMatchOk) process.exitCode = 1;
const createdFromRef = store.createEvidenceFromReference(refParent.id, analysedRefs[1].id);
const refsAfterCreate = store.listReferences(refParent.id);
const createdRefOk = refsAfterCreate[1].status === 'created' && refsAfterCreate[1].matchedId === createdFromRef.id;
console.log(`${createdRefOk ? 'ok  ' : 'FAIL'} 未收录引用可一键收录为文献 -> ${createdFromRef.title}`);
if (!createdRefOk) process.exitCode = 1;
store.updateReference(refParent.id, refsAfterCreate[0].id, { status: 'ignored' });
console.log(`${store.listReferences(refParent.id)[0].status === 'ignored' ? 'ok  ' : 'FAIL'} 引用可忽略 / 恢复`);
if (store.listReferences(refParent.id)[0].status !== 'ignored') process.exitCode = 1;
store.deleteSources([refParent.id, refChild.id, createdFromRef.id]);

// 页脚引文：正文没有参考文献段时，从页底提取
const reference = require('../lib/reference');
const footPages = [{
  height: 1000,
  boxes: [
    { box: [50, 200, 600, 30], text: '正文内容' },
    { box: [50, 900, 620, 20], text: '[1] 李四：《脚注测试书》，测试出版社，2020年，第12页。' }
  ]
}];
const footRefs = reference.footnoteCitations(footPages);
const footAnalysis = reference.analyze({ title: '脚注论文', body: '正文内容（无参考文献段）' }, footPages, [], []);
const footOk = footRefs.length === 1 && footRefs[0].title === '脚注测试书' &&
  footAnalysis.refs.length === 1 && footAnalysis.footnoteCount === 1;
console.log(`${footOk ? 'ok  ' : 'FAIL'} 页脚引文识别 -> ${footRefs.map(r => r.title).join(' / ') || '无'}`);
if (!footOk) process.exitCode = 1;

// 多层书名号 + 跨行脚注
const nested = reference.parseEntry('陈尚胜:《朝鲜王朝对华观的演变———《朝天录》和《燕行录》初探》，山东大学出版社1999年版。');
const nestedOk = nested.title === '朝鲜王朝对华观的演变———《朝天录》和《燕行录》初探' && nested.authors === '陈尚胜';
console.log(`${nestedOk ? 'ok  ' : 'FAIL'} 多层书名号标题解析 -> ${nested.title}`);
if (!nestedOk) process.exitCode = 1;
const footMulti = reference.footnoteCitations([{
  height: 1000,
  boxes: [
    { box: [50, 880, 600, 18], text: '①［韩］姜希孟:《私淑斋集》，载韩国民族文化推进会编《影印标点韩国文集丛刊》' },
    { box: [50, 900, 600, 18], text: '第 12 册，市民族文化推进会1996年版，第12页。' }
  ]
}]);
const multiOk = footMulti.length === 1 && footMulti[0].title === '私淑斋集' && footMulti[0].year === '1996';
console.log(`${multiOk ? 'ok  ' : 'FAIL'} 跨行脚注合并 -> ${footMulti.map(r => r.title).join(' / ')}`);
if (!multiOk) process.exitCode = 1;

// 不依赖序号字形：按“字号更小 + 贴页末 + 行距”定位脚注区，且能读西文题录
const layoutPages = [{
  height: 1000,
  boxes: [
    { box: [50, 300, 600, 12], text: '正文第一行，用于确定正文字号。' },
    { box: [50, 330, 600, 12], text: '正文第二行，页面中部的正文内容。' },
    { box: [50, 700, 600, 12], text: '正文最后一行。' },
    { box: [50, 780, 600, 10], text: '作者简介：某某，历史学博士。' },
    { box: [40, 820, 600, 10], text: '\uFFFD?〕George. H. Kerr，Okinawa:the History of an Island People，p. 281.' },
    { box: [40, 845, 600, 10], text: '\uFFFD?〕Teruya Yoshihiko，Bernard.J.Bettelheim and Okinawa:A Study of the first Protestant Missionary to the Island Kingdom，1846 － 1854，University of Colorado，1969，p. 5.' }
  ]
}];
const layoutRefs = reference.footnoteCitations(layoutPages);
const layoutOk = layoutRefs.length === 2 &&
  layoutRefs[0].title === 'Okinawa:the History of an Island People' &&
  layoutRefs[0].authors === 'George. H. Kerr' &&
  layoutRefs[0].year === '' &&
  layoutRefs[1].title.indexOf('Bernard.J.Bettelheim and Okinawa') === 0 &&
  layoutRefs[1].year === '1969';
console.log(`${layoutOk ? 'ok  ' : 'FAIL'} 无序号/缺字脚注按版面识别 -> ${layoutRefs.map(r => r.title).join(' / ') || '无'}`);
if (!layoutOk) process.exitCode = 1;

// 出版年取题名之后的年份，不被脚注解释文字里的年份带偏
const longNote = reference.parseEntry('①《明太祖实录》卷223，中研院史语所1966年版，第3267页。李成桂虽努力靠拢明帝国，参见孙卫国:《试论朝鲜王朝之慕华思想》，《社会科学辑刊》2008年第1期。');
const yearOk = longNote.title === '明太祖实录' && longNote.year === '1966';
console.log(`${yearOk ? 'ok  ' : 'FAIL'} 注释含解释文字时出版年正确 -> ${longNote.year}`);
if (!yearOk) process.exitCode = 1;

// 文末参考文献：标题段 + [n] 编号，中英文混排
const endBody = [
  '正文内容……',
  '',
  '参考文献',
  '[1] 吴妍：《19世纪中叶西方传教士与西医在琉球传播初探》，《海交史研究》2022年第1期，第102—111页。',
  '[2] George H. Kerr, Okinawa: the History of an Island People, Boston: Tuttle Pub, 2000, p. 252.',
  '[3] 西里喜行：《清末中琉日关系史研究》，胡连诚等译，北京：社会科学文献出版社，2010年。'
].join('\n');
const endRefs = reference.analyze({ title: '测试', body: endBody }, [], [], []).refs;
const endOk = endRefs.length === 3 && endRefs[0].title === '19世纪中叶西方传教士与西医在琉球传播初探' &&
  endRefs[1].title === 'Okinawa: the History of an Island People' && endRefs[2].year === '2010';
console.log(`${endOk ? 'ok  ' : 'FAIL'} 文末参考文献（编号）-> ${endRefs.length} 条`);
if (!endOk) process.exitCode = 1;

// 无「参考文献」标题，但结尾是行首 [n] 连续编号
const noHeadBody = '正文内容……\n\n[1] 张存武：《清韩宗藩贸易》，中央研究院近代史研究所，1978年。\n[2] 刘家驹：《清朝初期的中韩关系》，文史哲出版社，1986年。\n[3] 庄吉发：《清太宗嗣位与朝鲜丁卯之役》，《清史论集》，文史哲出版社，2000年。';
const noHeadRefs = reference.analyze({ title: '测试', body: noHeadBody }, [], [], []).refs;
const noHeadOk = noHeadRefs.length === 3 && noHeadRefs[1].title === '清朝初期的中韩关系';
console.log(`${noHeadOk ? 'ok  ' : 'FAIL'} 无标题的结尾参考文献 -> ${noHeadRefs.length} 条`);
if (!noHeadOk) process.exitCode = 1;

// 文末参考文献无编号：中文按“作者：”起条，西文按“姓, 名”起条
const plainBody = [
  '参考文献',
  '张存武：《清韩宗藩贸易》，中央研究院近代史研究所，1978年。',
  'George H. Kerr, Okinawa: the History of an Island People, Boston: Tuttle Pub, 2000, p. 252.',
  '西里喜行：《清末中琉日关系史研究》，社会科学文献出版社，2010年。'
].join('\n');
const plainRefs = reference.analyze({ title: '测试', body: plainBody }, [], [], []).refs;
const plainOk = plainRefs.length === 3 && plainRefs[1].title === 'Okinawa: the History of an Island People';
console.log(`${plainOk ? 'ok  ' : 'FAIL'} 无编号参考文献（中英混排）-> ${plainRefs.length} 条`);
if (!plainOk) process.exitCode = 1;

// 双栏论文常见：全角编号 ［１］、GB/T 式“作者．题名［Ｊ］．刊名，年”、标题带冒号、后接责任编辑/英文摘要
const gbBody = [
  '正文内容……',
  '参考文献：',
  '［１］程亚文．东亚海洋纷争出路在哪？［Ｎ］．中国国防报，２００７－１１－２７．',
  '［２］李甦平，何成轩．东亚与和合———儒释道的一种诠释',
  '［Ｍ］．南昌：百花洲文艺出版社，２００５．',
  '［３］Shannon Tow．Southeast Asia in the Sino-U.S. Strategic Balance［Ｊ］．Contemporary Southeast Asia，２００４，（３）．',
  '责任编辑：赵昆',
  'Abstract: Whenever every country in East Asia develops ocean affairs.'
].join('\n');
const gbRefs = reference.analyze({ title: '测试', body: gbBody }, [], [], []).refs;
const gbOk = gbRefs.length === 3 &&
  gbRefs[0].title === '东亚海洋纷争出路在哪?' && gbRefs[0].authors === '程亚文' && gbRefs[0].year === '2007' &&
  gbRefs[1].title === '东亚与和合———儒释道的一种诠释' && gbRefs[1].year === '2005' &&
  gbRefs[2].authors === 'Shannon Tow' && gbRefs[2].year === '2004';
console.log(`${gbOk ? 'ok  ' : 'FAIL'} 参考文献：+全角［１］+GB/T 题录 -> ${gbRefs.length} 条`);
if (!gbOk) {
  gbRefs.forEach((r, i) => console.log(`   ${i + 1}. ${r.title} | ${r.authors} | ${r.year}`));
  process.exitCode = 1;
}

// 关键词：〔关键词〕/［关键词］带括号、无冒号、空格分隔、全角分号
const kwCases = [
  { body: '〔关键词〕19世纪中叶 西方传教士 西医 琉球 伯德令', want: ['19世纪中叶', '西方传教士', '西医', '琉球', '伯德令'] },
  { body: '［关键词］事大政策;尊周思明;华夷之辨;天下秩序;宗藩关系', want: ['事大政策', '尊周思明', '华夷之辨', '天下秩序', '宗藩关系'] },
  { body: '关键词：东亚视阈；海域纷争；战略博弈；联动效应', want: ['东亚视阈', '海域纷争', '战略博弈', '联动效应'] }
];
const kwOk = kwCases.every(c => {
  const got = reference.analyze({ title: '关键词测试', body: c.body }, [], [], []).meta.keywords;
  return got.length === c.want.length && c.want.every((w, i) => got[i] === w);
});
console.log(`${kwOk ? 'ok  ' : 'FAIL'} 关键词识别（括号/空格/全角分隔）`);
if (!kwOk) {
  kwCases.forEach(c => {
    console.log('   ', JSON.stringify(c.body.slice(0, 12)), '->', JSON.stringify(reference.analyze({ title: 'x', body: c.body }, [], [], []).meta.keywords));
  });
  process.exitCode = 1;
}

// 论据文献按段排版：硬折行合并，标题/关键词/参考文献/脚注保持独立
const textflow = require('../lib/textflow');
const flowSrc = [
  '〔第 1 页〕',
  '',
  '一、东海与南海',
  '19世纪以降，西方资本主义国家对于东方世界的好奇与探索、扩张与殖民从未停歇，打',
  '开东方大国中国和日本的门户成为以英国为首的诸多国家的迫切想法。',
  '据统计，1800年到1846年间有超过二十艘西方船只到过琉球。',
  '〔关键词〕东亚视阈；海域纷争；战略博弈',
  '①《明太祖实录》卷223，中研院史语所1966年版。'
].join('\n');
const flowed = textflow.flowText(flowSrc);
const flowOk = flowed.includes('19世纪以降，西方资本主义国家对于东方世界的好奇与探索、扩张与殖民从未停歇，打开东方大国中国和日本的门户成为以英国为首的诸多国家的迫切想法。') &&
  flowed.includes('一、东海与南海') && flowed.includes('〔关键词〕东亚视阈；海域纷争；战略博弈') &&
  flowed.includes('①《明太祖实录》') && !/\n开东方大国/.test(flowed);
console.log(`${flowOk ? 'ok  ' : 'FAIL'} 论据正文按段合并硬折行`);
if (!flowOk) { console.log(flowed); process.exitCode = 1; }

// OCR 入库时论据文献自动按段排版（史料仍保持逐行）
fs.mkdirSync(path.join(tmp, '_originals', 'Sevflowtest'), { recursive: true });
const flowRec = store.ocrCommit({
  id: 'Sevflowtest', file: 'flow.pdf', title: '按段排版测试', kind: 'evidence',
  pages: [{
    width: 600, height: 800, layout: 'auto',
    text: '这是一段被硬折行拆开的文字，前半句在这里，\n后半句接着上一行继续。\n第二段另起一行，也应当独立成段。\n\n参考文献\n[1] 张三：《测试书》，测试出版社，2020年，第1页。',
    boxes: []
  }],
  layout: 'auto', engine: 'pdf-text', source: '测试'
});
const flowSaved = store.getRecord(flowRec.id);
const ocrFlowOk = flowSaved.kind === 'evidence' &&
  flowSaved.body.includes('这是一段被硬折行拆开的文字，前半句在这里，后半句接着上一行继续。') &&
  flowSaved.body.includes('第二段另起一行，也应当独立成段。') &&
  !/\n后半句接着上一行继续。/.test(flowSaved.body);
console.log(`${ocrFlowOk ? 'ok  ' : 'FAIL'} 论据 OCR 入库按段排版（记录仍为论据）`);
if (!ocrFlowOk) { console.log(flowSaved.body); process.exitCode = 1; }
store.deleteSources([flowRec.id]);

// 文末参考文献：目录里的“参考文献……58”不能当作正文后的标题
const tocBody = [
  '目录',
  '参考文献.....................................................58',
  '第一章 正文',
  '正文内容。',
  '参考文献',
  '[1] 张三：《甲书》，甲出版社，2000年，第1页。',
  '[2] 李四：《乙书》，乙出版社，2001年，第2页。'
].join('\n');
const tocSection = reference.referencesSection(tocBody);
const tocRefs = reference.splitEntries(tocSection).map(reference.parseEntry);
const tocOk = tocSection && tocRefs.length === 2 && tocRefs[0].title === '甲书';
console.log(`${tocOk ? 'ok  ' : 'FAIL'} 参考文献标题跳过目录 -> ${tocRefs.length} 条`);
if (!tocOk) process.exitCode = 1;

// 尾注：整页由序号条目组成（含 ① / PUA 序号）
const endPages = [{
  height: 1000,
  boxes: [
    { box: [50, 100, 600, 10], text: '① 张三：《甲书》，甲出版社，2000年，第1页。' },
    { box: [50, 120, 600, 10], text: '② 李四：《乙书》，乙出版社，2001年，第2页。' },
    { box: [50, 140, 600, 10], text: '③ 王五：《丙书》，丙出版社，2002年，第3页。' },
    { box: [50, 160, 600, 10], text: '④ 赵六：《丁书》，丁出版社，2003年，第4页。' }
  ]
}];
const noteRefsTest = reference.endnoteCitations(endPages);
const noteOk = noteRefsTest.length === 4 && noteRefsTest[0].title === '甲书' && noteRefsTest[3].year === '2003';
console.log(`${noteOk ? 'ok  ' : 'FAIL'} 文末尾注（①…）-> ${noteRefsTest.length} 条`);
if (!noteOk) process.exitCode = 1;

// 全角数字 / 全角括号脚注：先转半角再判断是否像引文
const fullwidthRefs = reference.footnoteCitations([{
  height: 1000,
  boxes: [
    { box: [50, 100, 600, 12], text: '正文内容。' },
    { box: [50, 860, 600, 10], text: '① 张三：《甲书》，甲出版社，２０００年，第１页。' },
    { box: [50, 880, 600, 10], text: '② 李四：《乙书》，乙出版社，２００１年，第２页。' }
  ]
}]);
const fwOk = fullwidthRefs.length === 2 && fullwidthRefs[0].year === '2000';
console.log(`${fwOk ? 'ok  ' : 'FAIL'} 全角数字脚注 -> ${fullwidthRefs.length} 条`);
if (!fwOk) process.exitCode = 1;

// 阅读视图：隐藏文末参考文献与脚注段落
const cleanText = require('../lib/textflow').stripExtracted([
  '〔第 1 页〕',
  '',
  '这是一段正文。',
  '参考文献',
  '[1] 张三：《甲书》，甲出版社，2000年，第1页。',
  '〔第 2 页〕',
  '',
  '① 李四：《乙书》，乙出版社，2001年，第2页。',
  '第二页正文。'
].join('\n'));
const cleanOk = cleanText.includes('这是一段正文') && cleanText.includes('第二页正文') &&
  !cleanText.includes('甲书') && !cleanText.includes('乙书');
console.log(`${cleanOk ? 'ok  ' : 'FAIL'} 阅读视图隐藏已提取的参考文献/脚注`);
if (!cleanOk) { console.log(cleanText); process.exitCode = 1; }

// 备份/恢复
const bakDir = fs.mkdtempSync(path.join(os.tmpdir(), 'histbak-'));
const bak = store.backupTo(bakDir);
console.log('backup at:', bak);
const info = store.restoreFrom(bak);
console.log('restored total:', info.total);

// —— 名词卡片：自动收录该名词在全库的全部出现 ——
const T = '齐鲲测试词';
const cA = store.saveSource({ title: '卡片测试甲', reignRaw: '乾隆30', source: '测试出处', body: `臣${T}恭纪。`, note: '' });
const cB = store.saveSource({ title: '卡片测试乙', reignRaw: '乾隆31', source: '测试出处', body: `==${T}{人物}==再纪。`, note: '' });
const cC = store.saveSource({ title: '卡片测试丙', reignRaw: '乾隆32', source: '测试出处', body: '毫不相关的内容', note: `笔记里也提到${T}。` });
const cardA = store.addCardRef(T, '人名', cA.id, '手工摘录片段', '');
const g1 = store.listCards().find(x => x.term === T);
const n1 = g1 ? g1.refs.length : -1;
console.log(`卡片引用（应 3）：${n1} -> ${g1 ? g1.refs.map(r => r.sourceTitle).join('、') : ''}`);
if (!g1 || n1 !== 3) { console.log('FAIL 名词卡片未收录全部出现史料'); process.exitCode = 1; }
else {
  if (g1.refs[0].sourceId !== cA.id || g1.refs[0].excerpt !== '手工摘录片段') { console.log('FAIL 手工摘录被覆盖'); process.exitCode = 1; }
  if (!g1.refs.every(r => r.excerpt)) { console.log('FAIL 存在缺少出现处摘录的引用'); process.exitCode = 1; }
}
// 删除其中一条，计数应同步下降
store.deleteSources([cC.id]);
const g2 = store.listCards().find(x => x.term === T);
const n2 = g2 ? g2.refs.length : -1;
if (!g2 || n2 !== 2) { console.log('FAIL 删除史料后卡片引用未清理: ' + n2); process.exitCode = 1; }
// 之后新增一条含该词的史料，重新打开卡片页应自动补入
const cD = store.saveSource({ title: '卡片测试丁', reignRaw: '乾隆33', source: '测试出处', body: `又有${T}。`, note: '' });
const g3 = store.listCards().find(x => x.term === T);
const n3 = g3 ? g3.refs.length : -1;
if (!g3 || n3 !== 3) { console.log('FAIL 新史料未自动补入卡片: ' + n3); process.exitCode = 1; }
console.log(`卡片引用随史料变化：建立 ${n1} -> 删一条 ${n2} -> 新增一条 ${n3}`);
store.deleteSources([cA.id, cB.id, cD.id]);
store.deleteCard(cardA.id);

// —— 跨行高亮（OCR 正文常见硬换行）：从标记识别到导出/摘要/卡片摘录全链路 ——
const mdlib = require('../lib/md');
const multiBody = '宿遷縣\n一百二十里至紅花埠\n又八十里至郯城縣';
const mlRec = store.saveSource({
  title: '跨行高亮测试', reignRaw: '乾隆34', source: '测试出处',
  body: `==${multiBody}{地名}==`, note: '==跨行\n笔记词{制度}=='
});
const mlReload = store.getRecord(mlRec.id);
const mlPlain = mdlib.stripHighlights(mlReload.body);
const mlHtml = mdlib.highlightToHtml(mlReload.body);
const mlOk = mlReload.body === `==${multiBody}{地名}==`
  && mlPlain === multiBody
  && /<mark class="hl hl-[^"]+" title="地名">宿遷縣/.test(mlHtml);
console.log(`${mlOk ? 'ok  ' : 'FAIL'} 跨行高亮 MD 往返 + 去标记 -> ${JSON.stringify(mlPlain)}`);
if (!mlOk) process.exitCode = 1;

const mlSum = store.query({}).find(s => s.id === mlRec.id);
const sumOk = !!mlSum && mlSum.excerpt.indexOf('==') < 0 && mlSum.excerpt.indexOf('{地名}') < 0 && mlSum.excerpt.indexOf('宿遷縣') >= 0;
console.log(`${sumOk ? 'ok  ' : 'FAIL'} 列表摘要/无标题回退不含高亮标记 -> ${JSON.stringify(mlSum && mlSum.excerpt)}`);
if (!sumOk) process.exitCode = 1;

const noTitle = store.saveSource({ body: `==宿遷縣\n一百二十里{地名}==继续`, note: '' });
const titleOk = noTitle.title.indexOf('{地名}') < 0 && noTitle.title.indexOf('==') < 0 && noTitle.title.indexOf('宿遷縣') >= 0 && noTitle.title.indexOf('\n') < 0;
console.log(`${titleOk ? 'ok  ' : 'FAIL'} 无标题史料回退标题不含标记 -> ${JSON.stringify(noTitle.title)}`);
if (!titleOk) process.exitCode = 1;

const MT = '跨行测试词';
const mlCardSrc = store.saveSource({ title: '跨行卡片测试', reignRaw: '乾隆35', source: '测试出处', body: `==${MT}\n续行文字{人物}==`, note: '' });
store.addCardRef(MT, '人名', mlCardSrc.id, '', '');
const gM = store.listCards().find(x => x.term === MT);
const gmOk = !!gM && gM.refs.length === 1
  && gM.refs[0].excerpt.indexOf('{人物}') < 0 && gM.refs[0].excerpt.indexOf('==') < 0
  && gM.refs[0].excerpt.indexOf(MT) >= 0;
console.log(`${gmOk ? 'ok  ' : 'FAIL'} 跨行高亮里的名词可被卡片扫到、摘录干净 -> ${JSON.stringify(gM && gM.refs[0].excerpt)}`);
if (!gmOk) process.exitCode = 1;

// 检索：跨越高亮标记边界、跨 OCR 换行都应命中
const searchSrc = store.saveSource({ title: '跨行检索测试', reignRaw: '乾隆36', source: '测试出处', body: '==宿遷縣{地名}==一百二十里\n至紅花埠', note: '' });
const hit1 = store.query({ keyword: '宿遷縣一百二十里' }).some(s => s.id === searchSrc.id);
const hit2 = store.query({ keyword: '一百二十里 至紅花埠' }).some(s => s.id === searchSrc.id);
console.log(`${hit1 && hit2 ? 'ok  ' : 'FAIL'} 检索跨越高亮标记/换行 -> 标记边界=${hit1} 换行=${hit2}`);
if (!hit1 || !hit2) process.exitCode = 1;

store.deleteSources([mlRec.id, noTitle.id, mlCardSrc.id, searchSrc.id]);
if (gM) store.deleteCard(gM.id);

// 导出：论据 Markdown 保留表格 / 参考文献，并把正文图片复制为相对路径
const expId = store.saveSource({
  kind: 'evidence', title: '导出图片测试', source: '测试出处',
  note: '这是文献笔记。',
  body: '| 列A | 列B |\n| --- | --- |\n| 1 | 2 |\n\n参考文献\n\n[1]李四.测试参考专著[M].北京:测试出版社,1990.'
}).id;
const att = store.saveAttachment(expId, '测试图.png', Buffer.from('89504e470d0a1a0a', 'hex'));
const expRec = store.getRecord(expId);
expRec.body += `\n\n![测试图](attachment:///${expId}/${encodeURIComponent(att.filename)})`;
store.saveSource(Object.assign({}, expRec, { action: '编辑论据' }));
const expDir = path.join(tmp, '导出图片');
const expRes = store.exportToFolder([expId], expDir, { withAssets: true });
const expMdName = fs.readdirSync(expDir).find(f => f.endsWith('.md'));
const expMd = fs.readFileSync(path.join(expDir, expMdName), 'utf8');
const expAssetDir = fs.readdirSync(expDir).find(f => f.endsWith('_files'));
const expOk = expRes.count === 1 && expRes.assets === 1
  && expMd.includes('| 列A | 列B |')
  && expMd.includes('参考文献')
  && expMd.includes('[1]李四')
  && expMd.includes('文献出处')
  && expMd.includes('# 文献原文')
  && expMd.includes('# 文献笔记')
  && !expMd.includes('史料出处')
  && !expMd.includes('史料原文')
  && expMd.includes('_files/')
  && !expMd.includes('attachment://')
  && !!expAssetDir
  && fs.readdirSync(path.join(expDir, expAssetDir)).length === 1;
const expBack = mdlib.parse(expMd);
const expRoundOk = expBack.kind === 'evidence' && expBack.source === '测试出处'
  && expBack.body.includes('| 列A | 列B |') && expBack.note.includes('这是文献笔记');
console.log(`${expOk ? 'ok  ' : 'FAIL'} 论据导出 Markdown（表格/参考文献/图片相对路径）-> ${JSON.stringify(expRes)}`);
console.log(`${expRoundOk ? 'ok  ' : 'FAIL'} 导出论据 Markdown 可重新解析（文献标签）`);
if (!expOk || !expRoundOk) process.exitCode = 1;
store.deleteSources([expId]);

// —— 古籍库：分词与作者启发式（不建库）——
const corpus = require('../lib/corpus');
const tok = corpus.tokenize('琉球海防');
const fq = corpus.ftsQuery('琉球');
const ga = corpus.guessAuthor('琉球志\n清　张三撰\n\n正文');
const corpOk = tok === '琉球 球海 海防' && fq === '"琉球"' && ga.author === '张三';
console.log(`${corpOk ? 'ok  ' : 'FAIL'} 古籍库 bigram 分词/查询/作者提取 -> ${JSON.stringify(tok)} / ${JSON.stringify(ga)}`);
if (!corpOk) process.exitCode = 1;

// —— 史料 ⇄ 论据反向关联 + 批量修改文献类型 ——
const blSrc = store.saveSource({ title: '反链测试史料', source: '测试档案', body: '反链正文内容' });
const blEv1 = store.saveSource({ kind: 'evidence', title: '直接关联论文', docType: '论文', authors: '甲', year: '2024', relatedSourceIds: [blSrc.id], body: '正文' });
const blEv2 = store.saveSource({ kind: 'evidence', title: '子论据关联专著', docType: '其他', authors: '乙', year: '2025', body: '正文' });
store.saveExcerpt(blEv2.id, { text: '引用自反链测试史料的关键摘录', page: 12, sourceIds: [blSrc.id] });
const backlinks = store.listBacklinks(blSrc.id);
const blOk = backlinks.length === 2
  && backlinks.some(x => x.id === blEv1.id && x.direct && x.excerpts.length === 0)
  && backlinks.some(x => x.id === blEv2.id && !x.direct && x.excerpts.length === 1 && x.excerpts[0].page === 12);
console.log(`${blOk ? 'ok  ' : 'FAIL'} 史料反向关联查询（直接关联 + 子论据关联）-> ${backlinks.length} 篇`);
if (!blOk) process.exitCode = 1;
const bulkN = store.bulkEdit([blEv2.id], { docType: '专著' });
const blEv2After = store.getRecord(blEv2.id);
const bulkDocTypeOk = bulkN === 1 && blEv2After.docType === '专著';
console.log(`${bulkDocTypeOk ? 'ok  ' : 'FAIL'} 批量修改论据文献类型 -> ${blEv2After.docType}`);
if (!bulkDocTypeOk) process.exitCode = 1;
store.deleteSources([blSrc.id, blEv1.id, blEv2.id]);

// —— 本地 MinerU 解析模块（ZIP 解包 / HTML→GFM 表格 / Schema 2.0 / 插图暂存与入库）——
const zlib = require('zlib');
const mineru = require('../lib/mineru');

// 构造一个最小合法 Deflate ZIP（含 middle_json.json 与 images/fig.png）验证零依赖解包
function makeTestZip(files) {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = buf => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const nb = Buffer.from(name, 'utf8');
    const comp = zlib.deflateRawSync(data);
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nb.length, 26);
    locals.push(lh, nb, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nb.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nb);
    offset += lh.length + nb.length + comp.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const sampleMiddle = {
  schema: 'docvortex.middle',
  schema_version: '2.0',
  metadata: { file_suffix: 'pdf', producer: { name: 'mineru', version: '4.4.6' } },
  extensions: {
    docvortex_layout: {
      version: 1,
      pages: [
        { page_idx: 0, width_pt: 595, height_pt: 842 },
        { page_idx: 1, width_pt: 595, height_pt: 842 }
      ]
    }
  },
  pages: [
    {
      page_idx: 0,
      blocks: [
        { type: 'header', index: 0, bbox: [0.1, 0.02, 0.9, 0.05], content: [{ type: 'text', content: '历史研究 2025 年第 1 期' }] },
        { type: 'doc_title', index: 1, bbox: [0.15, 0.08, 0.85, 0.14], level: 1, content: [{ type: 'text', content: '清代琉球册封贡船考' }] },
        { type: 'text', index: 2, bbox: [0.1, 0.16, 0.9, 0.28], content: [
          { type: 'text', content: '乾隆三十三年，' },
          { type: 'text', content: '中山王尚穆', styles: ['bold'] },
          { type: 'text', content: '遣使进贡，航程记为 ' },
          { type: 'equation_inline', content: 'd = 120' }
        ] },
        { type: 'table', index: 3, bbox: [0.1, 0.30, 0.9, 0.52], content: [
          { type: 'table_caption', content: [{ type: 'text', content: '表 1 贡船记录' }] },
          { type: 'table_body', content: '<table><tr><th colspan="2">朝代与年份</th><th>使臣</th></tr><tr><td rowspan="2">清</td><td>1768</td><td>尚穆</td></tr><tr><td>1800</td><td>尚温</td></tr></table>' }
        ] },
        { type: 'image', index: 4, bbox: [0.15, 0.55, 0.85, 0.78], content: [
          { type: 'image_body', content: '', image_path: 'images/fig1.png' },
          { type: 'image_caption', content: [{ type: 'text', content: '图 1 航路示意图' }] }
        ] },
        { type: 'page_footnote', index: 5, bbox: [0.1, 0.82, 0.9, 0.90], content: [{ type: 'text', content: '① 参见《清高宗实录》卷八一二。' }] },
        { type: 'page_number', index: 6, bbox: [0.48, 0.94, 0.52, 0.97], content: [{ type: 'text', content: '12' }] }
      ]
    },
    {
      page_idx: 1,
      blocks: [
        { type: 'paragraph_title', index: 0, bbox: [0.1, 0.08, 0.5, 0.12], level: 2, content: [{ type: 'text', content: '参考文献' }] },
        { type: 'ref_text', index: 1, bbox: [0.1, 0.14, 0.9, 0.22], content: [{ type: 'text', content: '[1] 张三. 清代琉球海防史研究[M]. 北京: 中华书局, 2020.' }] }
      ]
    }
  ]
};

const zipBuf = makeTestZip({
  'middle_json.json': Buffer.from(JSON.stringify(sampleMiddle), 'utf8'),
  'images/fig1.png': tinyPng
});
const zipEntries = mineru.readZipEntries(zipBuf);
const zipOk = zipEntries.has('middle_json.json') && zipEntries.get('images/fig1.png').equals(tinyPng);
console.log(`${zipOk ? 'ok  ' : 'FAIL'} MinerU 零依赖 ZIP 解包 -> entries=${zipEntries.size}`);
if (!zipOk) process.exitCode = 1;

// 模拟完整 ocrPrepare → ocrStageAttachment → convertMiddleJson → ocrCommit → ocrSave 往返
const samplePngPath = path.join(tmp, 'mineru-sample.png');
fs.writeFileSync(samplePngPath, tinyPng);
const prepMineru = store.ocrPrepare([samplePngPath])[0];
const converted = mineru.convertMiddleJson(sampleMiddle, zipEntries, {
  sourceId: prepMineru.id,
  stripHeadersFooters: true,
  extractImages: true,
  saveAttachment: (name, buf) => store.ocrStageAttachment(prepMineru.id, name, buf)
});
const convNoStrip = mineru.convertMiddleJson(sampleMiddle, zipEntries, {
  sourceId: prepMineru.id,
  stripHeadersFooters: false,
  extractImages: false
});
const convOk = converted.pages.length === 2
  && converted.filteredBlocks === 2
  && converted.attachmentsCount === 1
  && converted.pages[0].boxes.length === 5
  && converted.pages[0].boxes[0].blockType === 'doc_title'
  && converted.pages[0].boxes[0].text === '## 清代琉球册封贡船考'
  && converted.pages[0].boxes[1].text.includes('**中山王尚穆**')
  && converted.pages[0].boxes[1].text.includes('$d = 120$')
  && converted.pages[0].boxes[2].text.includes('| 朝代与年份 |  | 使臣 |')
  && converted.pages[0].boxes[2].text.includes('| 清 | 1768 | 尚穆 |')
  && converted.pages[0].boxes[3].text.includes(`attachment:///${prepMineru.id}/`)
  && converted.pages[0].boxes[3].text.includes('图 1 航路示意图')
  && converted.pages[0].boxes[4].blockType === 'page_footnote'
  && convNoStrip.filteredBlocks === 0
  && convNoStrip.pages[0].boxes.some(b => b.blockType === 'header');
console.log(`${convOk ? 'ok  ' : 'FAIL'} MinerU Schema 2.0 转换（过滤页眉页码 / 表格 / 插图 / 坐标）-> blocks=${converted.pages[0].boxes.length}, filtered=${converted.filteredBlocks}, imgs=${converted.attachmentsCount}`);
if (!convOk) process.exitCode = 1;

const mRec = store.ocrCommit({
  id: prepMineru.id,
  file: prepMineru.file,
  title: '清代琉球册封贡船考',
  kind: 'evidence',
  engine: 'mineru-standard',
  source: 'MinerU 导入：mineru-sample.png',
  pages: converted.pages,
  attachments: converted.attachments
});
const mFull = store.getRecord(mRec.id);
const mAtts = store.listAttachments(mRec.id);
const mOcr = store.ocrGet(mRec.id);
store.ocrSave({ id: mRec.id, pages: mOcr.pages, layout: 'auto' });
const mOcrAfter = store.ocrGet(mRec.id);
const mAna = store.analyzeEvidence(mRec.id);
const mineruCommitOk = mAtts.length === 1
  && mFull.ocr && mFull.ocr.engine === 'mineru-standard'
  && mFull.body.includes('## 清代琉球册封贡船考')
  && mFull.body.includes('| 清 | 1768 | 尚穆 |')
  && mFull.bodyFlow === mFull.body
  && mOcrAfter.pages[0].boxes[2].blockType === 'table'
  && mAna && mAna.analysis && mAna.analysis.refs.length >= 1;
console.log(`${mineruCommitOk ? 'ok  ' : 'FAIL'} MinerU 入库/附件/精校保存保留 blockType/论据引文解析 -> atts=${mAtts.length}, refs=${mAna && mAna.analysis ? mAna.analysis.refs.length : 0}`);
if (!mineruCommitOk) process.exitCode = 1;
store.deleteSources([mRec.id]);

// 未提交任务取消时 ocrDiscard 清理暂存插图
const prepCancel = store.ocrPrepare([samplePngPath])[0];
store.ocrStageAttachment(prepCancel.id, 'temp.png', tinyPng);
store.ocrDiscard(prepCancel.id);
const discardAttOk = !fs.existsSync(path.join(tmp, '_attachments', prepCancel.id));
console.log(`${discardAttOk ? 'ok  ' : 'FAIL'} MinerU 取消导入时自动清理暂存插图目录`);
if (!discardAttOk) process.exitCode = 1;

// —— 示例数据只写入一次：删光后重启不再复活 ——
store.deleteSources(store.query({ kind: 'all' }).map(s => s.id));
for (const t of store.listTopics()) store.deleteTopic(t.id);
const again = store.seedIfEmpty(seed);
const afterDel = store.info().total;
const topicsAfterDel = store.listTopics().length;
console.log(`删光后再次 seedIfEmpty -> ${again}（应 0）；史料 ${afterDel}（应 0）；专题 ${topicsAfterDel}（应 0）`);
if (again !== 0 || afterDel !== 0 || topicsAfterDel !== 0) { console.log('FAIL 示例数据/专题被自动复活'); process.exitCode = 1; }

// —— 显式重建（设置页「清空库并重建示例数据」）——
const rebuilt = store.reseed(seed);
const rebuiltTotal = store.info().total;
const rebuiltEv = store.info().evidence;
const rebuiltTopics = store.listTopics().length;
console.log(`reseed -> ${rebuilt} 条；史料 ${rebuiltTotal}；论据 ${rebuiltEv}；专题 ${rebuiltTopics}`);
if (rebuilt !== 5 || rebuiltTotal !== 5 || rebuiltEv !== 2 || rebuiltTopics !== 3) { console.log('FAIL 清空库并重建示例数据失败'); process.exitCode = 1; }
// 重建之后同样不会再自动复活
store.deleteSources(store.query({ kind: 'all' }).map(s => s.id));
if (store.seedIfEmpty(seed) !== 0 || store.info().total !== 0) { console.log('FAIL 重建后仍会自动复活'); process.exitCode = 1; }
const rebuilt2 = store.reseed(seed);
console.log(`再次重建 -> ${rebuilt2} 条，史料 ${store.info().total} 条，论据 ${store.info().evidence} 篇`);

console.log('\nALL LIB TESTS DONE');
