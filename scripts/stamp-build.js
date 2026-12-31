'use strict';

/**
 * 写入打包时间，供「设置 → 关于」显示。
 *
 * 调用位置（任一都会刷新）：
 *   · npm run dist / dist:fast / dist:dir（脚本开头）
 *   · electron-builder beforePack（直接调用 electron-builder 时兜底）
 *   · npm run release（先测试/冒烟，再走 dist）
 */

const fs = require('fs');
const path = require('path');

function stamp() {
  const root = path.join(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const out = path.join(root, 'lib', 'data', 'build-info.json');
  const builtAt = new Date().toISOString();
  fs.writeFileSync(out, JSON.stringify({ builtAt, version: pkg.version }, null, 2) + '\n', 'utf8');
  console.log('[build] 编译时间 ' + builtAt + '（v' + pkg.version + '）');
  return { builtAt, version: pkg.version };
}

module.exports = { stamp };

if (require.main === module) stamp();
