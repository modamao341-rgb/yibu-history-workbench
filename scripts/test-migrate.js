'use strict';
// 迁移逻辑自检：node scripts/test-migrate.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const store = require('../lib/store');
const seed = require('../lib/seed');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'histmig-'));
const libA = path.join(tmp, '库A');
const libB = path.join(tmp, '深层目录', '库B');

store.init(libA);
store.seedIfEmpty(seed);
const before = store.info();
console.log('A 位置：', libA, '史料', before.total);

// 1) 迁移到新位置
const r = store.migrateLibrary(libB);
console.log('迁移后 root =', r.root, '史料', r.total, '旧库归档 =', r.archived ? '是' : '否');

// 2) 新位置文件确实存在
const newMd = fs.readdirSync(path.join(libB, '史料')).filter(f => f.endsWith('.md')).length;
console.log('B 位置 md 文件数 =', newMd, newMd === before.total ? 'OK' : 'FAIL');

// 3) 迁移后数据仍可正常读写
const list = store.query({ sort: 'ceAsc' });
console.log('迁移后可查询，共', list.length, '条，首条 =', list[0].title);
const saved = store.saveSource({ title: '迁移后新增', reignRaw: '嘉靖3', ceYear: 1524, source: '测试', categories: [], topics: ['迁移测试'], status: '未整理', body: '正文', note: '' });
console.log('迁移后新增史料 OK:', saved.id, store.info().total);

// 4) 旧库被归档（而非删除）
const oldExists = fs.existsSync(libA);
console.log('旧库原路径已改名归档（原路径不存在）:', !oldExists ? 'OK' : '仍存在');

// 5) 防呆：迁移到自身 / 迁移到内部 / 迁移到已有史料目录
for (const [label, target] of [['自身', libB], ['内部', path.join(libB, '子目录')], ['已有史料目录', libA]]) {
  try {
    if (label === '已有史料目录' && !fs.existsSync(path.join(libA, '史料'))) { console.log(`防呆 ${label}: 跳过（旧库已归档）`); continue; }
    store.migrateLibrary(target);
    console.log(`防呆 ${label}: FAIL（未拦截）`);
  } catch (e) {
    console.log(`防呆 ${label}: OK 已拦截 ->`, e.message.slice(0, 40));
  }
}

console.log('\nALL MIGRATE TESTS DONE');
