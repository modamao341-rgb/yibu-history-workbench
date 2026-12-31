'use strict';

/**
 * electron-builder 的 beforePack 钩子：保证任何打包方式都会刷新编译时间，
 * 避免有人绕过 npm 脚本直接执行 electron-builder 时「关于」显示旧时间。
 */

const { stamp } = require('./stamp-build');

module.exports = async function beforePack() {
  stamp();
};
