'use strict';

/**
 * 发布流程：先跑数据层测试与开发版冒烟，通过后再打 NSIS 安装包。
 * 打包产物不再做第二次冒烟（产物与刚测过的代码是同一份）。
 *
 * 用法：npm run release
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const root = path.join(__dirname, '..');
const run = (cmd, args, opts) => spawnSync(cmd, args, Object.assign({ cwd: root, stdio: 'inherit' }, opts || {}));

function fail(msg) {
  console.error('\n[release] ' + msg);
  process.exit(1);
}

/* 1. 数据层测试 */
console.log('\n[1/3] 数据层测试');
let r = run(process.execPath, ['scripts/test-lib.js']);
if (r.status !== 0) fail('数据层测试失败，已停止打包');

/* 2. 开发版界面冒烟（只在打包前跑一次） */
console.log('\n[2/3] 界面冒烟（开发版）');
const out = path.join(os.tmpdir(), 'hist-release-smoke-' + Date.now() + '.txt');
const electron = require('electron');
r = run(electron, ['.', '--smoke'], { env: Object.assign({}, process.env, { HIST_SMOKE_OUT: out }) });
let text = '';
try { text = fs.readFileSync(out, 'utf8'); } catch (e) { /* 没有结果文件按失败处理 */ }
try { fs.unlinkSync(out); } catch (e) { /* ignore */ }
const m = text.match(/合计\s+(\d+)\s+项：通过\s+(\d+)，失败\s+(\d+)/);
if (!m || Number(m[3]) !== 0) {
  if (text) console.error(text.slice(-3000));
  fail('界面冒烟未通过，已停止打包');
}
console.log(`[2/3] 冒烟通过：${m[1]} 项`);

/* 3. 打包（不跑产物冒烟） */
console.log('\n[3/3] 打包 NSIS 安装包');
const npmCli = process.env.npm_execpath;
r = npmCli
  ? run(process.execPath, [npmCli, 'run', 'dist'])
  : run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'dist'], { shell: process.platform === 'win32' });
if (r.status !== 0) fail('打包失败');

const setup = path.join(root, 'dist', '乙部史学研究工作台-1.0.0-setup.exe');
if (!fs.existsSync(setup)) fail('未找到安装包：' + setup);
const mb = (fs.statSync(setup).size / 1048576).toFixed(1);
console.log(`\n[release] 完成：${setup}（${mb} MB）`);
console.log('[release] 产物未再跑冒烟，使用前请确认安装包来源与版本。');
