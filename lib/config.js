'use strict';

/**
 * 应用级配置（存储在 userData/config.json，位于史料库之外）。
 * 关键用途：记录史料库根目录位置 —— 史料库可以整体迁移到任意位置，
 * 而这个配置文件始终留在 userData，保证程序每次启动都能找到库。
 */

const fs = require('fs');
const path = require('path');

let file = null;
let cache = {};

function init(userDataDir) {
  file = path.join(userDataDir, 'config.json');
  try {
    cache = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch (e) {
    cache = {};
  }
  return cache;
}

function get(key) { return cache[key]; }

function set(key, value) {
  cache[key] = value;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cache, null, 2), 'utf8');
  } catch (e) {
    // 配置写入失败不应中断主流程
    console.error('config 写入失败：', e.message);
  }
}

module.exports = { init, get, set };
