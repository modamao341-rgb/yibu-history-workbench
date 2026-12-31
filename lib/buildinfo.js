'use strict';

/**
 * 读取打包时写入的编译时间。
 * 开发模式（npm start）不读取旧文件，避免把上一次打包时间当成当前版本。
 */

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, 'data', 'build-info.json');

function read(packaged) {
  let data = null;
  try { data = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { /* 未打包或文件缺失 */ }
  return {
    packaged: !!packaged,
    at: packaged && data && data.builtAt ? String(data.builtAt) : '',
    version: (data && data.version) || ''
  };
}

module.exports = { read };
