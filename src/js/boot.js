'use strict';

/* 尽早应用上次选择的主题与侧栏状态，避免启动时闪一下默认布局 */
try {
  const t = localStorage.getItem('hist-theme');
  if (t === 'ivory' || t === 'dark') document.documentElement.dataset.theme = t;
  if (localStorage.getItem('hist-sidebar') === 'collapsed') document.documentElement.dataset.sidebar = 'collapsed';
} catch (e) { /* ignore */ }

/* 全局错误捕获：便于排查渲染进程问题 */
window.__errors = [];
window.addEventListener('error', e => {
  window.__errors.push(String(e.message || (e.error && e.error.message) || 'unknown error'));
  console.error('[global]', e.message);
});
window.addEventListener('unhandledrejection', e => {
  const r = e.reason;
  window.__errors.push('promise: ' + String(r && r.message ? r.message : r));
});
