'use strict';
/**
 * 把运行时静态资源复制到 src/vendor：
 *   · pdf.js（PDF 渲染）
 *   · 霞鹜文楷（界面与正文字体，SIL OFL）
 * 用法：node scripts/copy-vendor.js   （npm run vendor / npm run dist 会自动执行）
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dstRoot = path.join(root, 'src', 'vendor');

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(from)) {
    const a = path.join(from, f);
    const b = path.join(to, f);
    if (fs.statSync(a).isDirectory()) copyDir(a, b);
    else fs.copyFileSync(a, b);
  }
}

/* ---------------- pdf.js ---------------- */
const pdfSrc = path.join(root, 'node_modules', 'pdfjs-dist');
const pdfDst = path.join(dstRoot, 'pdfjs');
if (!fs.existsSync(pdfSrc)) {
  console.error('未找到 pdfjs-dist，请先 npm install');
  process.exit(1);
}
fs.mkdirSync(pdfDst, { recursive: true });
for (const f of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
  fs.copyFileSync(path.join(pdfSrc, 'build', f), path.join(pdfDst, f));
}
copyDir(path.join(pdfSrc, 'cmaps'), path.join(pdfDst, 'cmaps'));
copyDir(path.join(pdfSrc, 'standard_fonts'), path.join(pdfDst, 'standard_fonts'));

/* ---------------- 霞鹜文楷（仅 regular / bold 两个字重） ---------------- */
const fontSrc = path.join(root, 'node_modules', 'lxgw-wenkai-webfont');
const fontDst = path.join(dstRoot, 'fonts', 'lxgw-wenkai');
if (fs.existsSync(fontSrc)) {
  fs.mkdirSync(path.join(fontDst, 'files'), { recursive: true });
  for (const css of ['lxgwwenkai-regular.css', 'lxgwwenkai-bold.css', 'OFL.txt']) {
    fs.copyFileSync(path.join(fontSrc, css), path.join(fontDst, css));
  }
  let n = 0;
  for (const f of fs.readdirSync(path.join(fontSrc, 'files'))) {
    if (!/^lxgwwenkai-(regular|bold)-subset-\d+\.woff2$/.test(f)) continue;
    fs.copyFileSync(path.join(fontSrc, 'files', f), path.join(fontDst, 'files', f));
    n++;
  }
  console.log(`霞鹜文楷已复制：${n} 个字体分片`);
} else {
  console.log('未找到 lxgw-wenkai-webfont，跳过字体复制');
}

console.log('运行时资源已复制到 src/vendor');
