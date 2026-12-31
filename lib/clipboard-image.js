'use strict';

/**
 * 剪贴板图片读取（Electron 44+ 新版异步 Clipboard API）。
 * 旧版 clipboard.readImage() 已移除，新版链路：
 *   clipboard.read() → ClipboardItem[] → types 找 image/* → getType() → Blob → Buffer
 * 注意：本模块在 Electron 主进程中运行（需 require('electron')）。
 */

const { clipboard } = require('electron');

function extFromMime(mime) {
  const m = String(mime || '').split('/')[1] || 'png';
  if (m === 'jpeg') return 'jpg';
  if (m === 'svg+xml') return 'svg';
  if (m === 'x-icon') return 'ico';
  return m;
}

/** 读取剪贴板中的第一张图片。无图片时返回 null。 */
async function readClipboardImage() {
  let items = [];
  try { items = await clipboard.read(); } catch (e) { return null; }
  for (const item of items || []) {
    const types = (item && item.types) || [];
    const imgType = types.find(t => t && /^image\//.test(t));
    if (!imgType) continue;
    try {
      const blob = await item.getType(imgType);
      const buf = Buffer.from(await blob.arrayBuffer());
      if (buf && buf.length) return { buffer: buf, ext: extFromMime(imgType) };
    } catch (e) { /* 尝试下一个类型 */ }
  }
  return null;
}

module.exports = { readClipboardImage, extFromMime };
