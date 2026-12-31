'use strict';
// OCR 引擎自检：node scripts/test-ocr.js
// 用内置样例图验证 PP-OCRv6 small 的检测、识别、横排/竖排阅读顺序与坐标输出。
const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');
const ocr = require('../lib/ocr');

let bad = 0;
const check = (ok, name, detail) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ' -> ' + detail : ''}`);
  if (!ok) bad++;
};

(async () => {
  const hBuf = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-text.png'));
  const t0 = Date.now();
  const h = await ocr.recognize(hBuf, { layout: 'auto' });
  check(h.layout === 'horizontal', '横排样例判为横排', h.layout);
  check(h.boxes.length === 3, '横排检出 3 行', String(h.boxes.length));
  check(h.text.includes('乾隆三十三年六月十一日'), '识别出“乾隆三十三年六月十一日”', h.text.split('\n')[0]);
  check(h.text.includes('琉球国中山王尚穆咨'), '识别出“琉球国中山王尚穆咨”');
  check(h.text.includes('福建巡抚衙门档案为申报事'), '识别出“福建巡抚衙门档案为申报事”');
  check(h.boxes.every(b => b.box && b.box.length === 4 && b.box[2] > 0 && b.box[3] > 0), '每行都有像素坐标框');
  check(h.boxes.every(b => b.score > 0.9), '识别置信度均高于 0.9');
  console.log(`     横排耗时 ${Date.now() - t0}ms，${h.width}×${h.height}`);

  const vBuf = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-vertical.png'));
  const v = await ocr.recognize(vBuf, { layout: 'auto' });
  check(v.layout === 'vertical', '竖排样例判为竖排', v.layout);
  check(v.boxes.length === 2, '竖排检出 2 列', String(v.boxes.length));
  check(v.text.split('\n')[0] === '琉球国中山王', '竖排自右向左：第一列为“琉球国中山王”', v.text.split('\n')[0]);
  check(v.text.split('\n')[1] === '尚穆咨福建', '竖排第二列为“尚穆咨福建”');
  check(v.boxes[0].box[3] > v.boxes[0].box[2] * 1.5, '竖排框为竖长条（宽<高）');

  const v2 = await ocr.recognize(vBuf, { layout: 'horizontal' });
  check(v2.layout === 'horizontal', '可强制按横排排序', v2.layout);

  // 繁体竖排（旧刻本常见）
  const tBuf = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-trad-vertical.png'));
  const tr = await ocr.recognize(tBuf, { layout: 'auto' });
  check(tr.layout === 'vertical', '繁体竖排判为竖排', tr.layout);
  check(tr.text === '琉球國中山王\n尚穆咨福建等處\n咨報難番撫卹事', '繁体竖排逐字识别正确', tr.text.replace(/\n/g, ' / '));
  check(tr.boxes.length === 3, '繁体竖排检出 3 列', String(tr.boxes.length));

  // 上下两栏竖排：先上栏从右到左，再下栏从右到左
  const twoBuf = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-two-bands.png'));
  const two = await ocr.recognize(twoBuf, { layout: 'auto' });
  const twoExpect = '琉球國中山王\n尚穆咨福建等處\n咨報難番撫卹事\n嘉慶五年二月\n冊封使臣至國\n行禮如儀';
  check(two.layout === 'vertical', '上下栏页判为竖排', two.layout);
  check(two.text === twoExpect, '自动检测上下栏并按栏排序', two.text.replace(/\n/g, ' / '));
  const twoBands = await ocr.recognize(twoBuf, { layout: 'bands' });
  check(twoBands.text === twoExpect, '手动“上下栏”排序一致', twoBands.text.replace(/\n/g, ' / '));
  const twoPlain = await ocr.recognize(twoBuf, { layout: 'vertical' });
  check(twoPlain.text.split('\n')[0].includes('琉球國中山王') && twoPlain.text.split('\n')[0].includes('嘉慶五年二月'),
    '强制“竖排不分栏”会把上下栏并读（对照）', twoPlain.text.split('\n')[0]);

  // 双栏横排：先读左栏，再读右栏（不能跨栏左右串读）
  const colBuf = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-two-columns.png'));
  const col = await ocr.recognize(colBuf, { layout: 'auto' });
  const colLines = col.text.split('\n');
  const idxLeft5 = colLines.findIndex(x => x.includes('左栏第五行'));
  const idxRight1 = colLines.findIndex(x => x.includes('右栏第一行'));
  check(col.layout === 'horizontal', '双栏页判为横排', col.layout);
  check(idxLeft5 >= 0 && idxRight1 >= 0 && idxLeft5 < idxRight1, '双栏按左栏→右栏排序', `${idxLeft5} < ${idxRight1}`);
  check(colLines[0].includes('清代册封制度与琉球关系研究'), '通栏标题排在最前', colLines[0]);

  // 倒置扫描（方向分类模型纠 180°）
  const png = PNG.sync.read(hBuf);  const rot = new PNG({ width: png.width, height: png.height });
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const s = (y * png.width + x) * 4;
      const d = ((png.height - 1 - y) * png.width + (png.width - 1 - x)) * 4;
      rot.data[d] = png.data[s]; rot.data[d + 1] = png.data[s + 1];
      rot.data[d + 2] = png.data[s + 2]; rot.data[d + 3] = 255;
    }
  }
  const rr = await ocr.recognize(PNG.sync.write(rot), { layout: 'auto' });
  check(rr.text.includes('乾隆三十三年六月十一日'), '倒置图片自动纠正方向', rr.text.split('\n')[0]);

  if (bad) { console.log(`\n${bad} 项失败`); process.exit(1); }
  console.log('\nALL OCR TESTS PASS');
})().catch(e => { console.error('OCR 测试异常：', e); process.exit(1); });
