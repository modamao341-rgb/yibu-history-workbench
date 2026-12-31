'use strict';
// 图片附件功能自检：node scripts/test-attachments.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const store = require('../lib/store');
const seed = require('../lib/seed');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'histatt-'));
const lib = path.join(tmp, '史料库');

store.init(lib);
store.seedIfEmpty(seed);

// 取第一条史料
const first = store.query({})[0];
console.log('测试史料：', first.title, first.id);

// 1) 保存附件（模拟剪贴板 PNG）
const pngBuf = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100ffff03000006000557bfabd40000000049454e44ae426082', 'hex');
const r1 = store.saveAttachment(first.id, '测试截图.png', pngBuf);
console.log('1) 保存附件 OK:', r1.filename, '共', r1.count, '张');

// 2) 再保存一张（模拟 JPG）
const jpgBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const r2 = store.saveAttachment(first.id, '档案照片.jpg', jpgBuf);
console.log('2) 第二张附件 OK:', r2.filename, '共', r2.count, '张');

// 3) 列表
const list = store.listAttachments(first.id);
console.log('3) 列表 OK:', list.length, '张', list.map(x => x.filename).join(', '));

// 4) frontmatter 中已登记
const rec = store.getRecord(first.id);
console.log('4) frontmatter 附件字段:', JSON.stringify(rec.attachments));

// 5) 文件确实存在于磁盘
const attDir = path.join(lib, '_attachments', first.id);
const diskFiles = fs.readdirSync(attDir);
console.log('5) 磁盘文件 OK:', diskFiles.length, '个');

// 6) 删除一张
const del = store.deleteAttachment(first.id, r1.filename);
console.log('6) 删除 OK: 剩余', del.count, '张');
const listAfter = store.listAttachments(first.id);
console.log('   删除后列表:', listAfter.length, '张');

// 7) 迁移后附件跟随
const lib2 = path.join(tmp, '新位置', '史料库');
store.migrateLibrary(lib2);
const listMigrated = store.listAttachments(first.id);
console.log('7) 迁移后附件列表 OK:', listMigrated.length, '张');
const migratedFiles = fs.readdirSync(path.join(lib2, '_attachments', first.id));
console.log('   迁移后磁盘文件:', migratedFiles.length, '个');

// 8) 删除史料时附件目录一并清理
store.deleteSources([first.id]);
const attAfterDelete = fs.existsSync(path.join(lib2, '_attachments', first.id));
console.log('8) 删除史料后附件目录已清理:', !attAfterDelete ? 'OK' : 'FAIL');

console.log('\nALL ATTACHMENT TESTS DONE');
