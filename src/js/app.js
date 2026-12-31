'use strict';

/* views 注册表在 util.js 中已声明（var views = {}） */
const App = {
  info: null,
  search: { keyword: '', scope: 'all' },
  navList: { source: [], evidence: [] },

  go(hash) { location.hash = hash; },

  /** 界面主题：paper（宣纸暖白，默认）/ ivory（象牙书页）/ dark（松烟暗色） */
  applyTheme(theme) {
    const t = (theme === 'ivory' || theme === 'dark') ? theme : 'paper';
    if (t === 'paper') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = t;
    try { localStorage.setItem('hist-theme', t); } catch (e) { /* ignore */ }
    try { if (window.bridge) window.bridge.invoke('ui:theme', t).catch(() => {}); } catch (e) { /* ignore */ }
    const btn = document.getElementById('btn-theme-quick');
    if (btn) {
      const names = { paper: '宣纸（暖白）', ivory: '象牙（书页）', dark: '松烟（暗色）' };
      btn.title = `当前主题：${names[t]}（点击切换）`;
      btn.innerHTML = t === 'dark'
        ? '<svg class="btn-ico" viewBox="0 0 24 24"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>'
        : (t === 'ivory'
          ? '<svg class="btn-ico" viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>'
          : '<svg class="btn-ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>');
    }
  },

  async cycleTheme() {
    const order = ['paper', 'ivory', 'dark'];
    const cur = document.documentElement.dataset.theme || 'paper';
    const next = order[(order.indexOf(cur) + 1) % order.length];
    App.applyTheme(next);
    try { await api('settings:set', { theme: next }); } catch (e) { /* ignore */ }
    const labels = { paper: '宣纸（暖白）', ivory: '象牙（书页）', dark: '松烟（暗色）' };
    toast('已切换为' + labels[next] + '主题');
    if (location.hash === '#/settings') route();
  },

  /** 侧栏折叠 / 展开（记忆到本机 localStorage） */
  applySidebar(collapsed) {
    if (collapsed) document.documentElement.dataset.sidebar = 'collapsed';
    else delete document.documentElement.dataset.sidebar;
    try { localStorage.setItem('hist-sidebar', collapsed ? 'collapsed' : 'open'); } catch (e) { /* ignore */ }
    const btn = document.getElementById('btn-toggle-sidebar');
    if (btn) btn.setAttribute('aria-pressed', collapsed ? 'true' : 'false');
  },

  toggleSidebar() {
    const collapsed = document.documentElement.dataset.sidebar === 'collapsed';
    App.applySidebar(!collapsed);
  },

  // 记住最近查看的史料 / 论据：从详情返回列表时定位到这一条（只存内存，关闭软件即清空）
  returnToId: '',
  returnEvidenceId: '',

  /** 清空所有“上次查看位置”记忆：启动、回到列表或其他界面时调用 */
  resetViewMemory() {
    this.returnToId = '';
    this.returnEvidenceId = '';
    if (views.detail) views.detail.tabScroll = {};
    if (views.evidenceDetail) views.evidenceDetail.tabScroll = {};
  },

  openSource(id) {
    if (id && id !== 'new') App.returnToId = id;
    location.hash = '#/source/' + id;
  },

  openEvidence(id) {
    if (id && id !== 'new') App.returnEvidenceId = id;
    location.hash = '#/evidence/' + id;
  },

  /** 获取当前记录在列表中的上一条 / 下一条 ID */
  neighborOf(kind, id) {
    const list = (App.navList && App.navList[kind]) || [];
    const idx = list.indexOf(id);
    if (idx < 0) return { prev: '', next: '', index: -1, total: list.length };
    return {
      prev: idx > 0 ? list[idx - 1] : '',
      next: idx + 1 < list.length ? list[idx + 1] : '',
      index: idx,
      total: list.length
    };
  },

  /** 路由切换或关闭窗口前，把当前编辑页尚未落盘的已入库改动静默保存 */
  async flushPendingSaves() {
    try {
      if (views.detail && typeof views.detail.flush === 'function') await views.detail.flush();
    } catch (e) { /* ignore */ }
    try {
      if (views.evidenceDetail && typeof views.evidenceDetail.flush === 'function') await views.evidenceDetail.flush();
    } catch (e) { /* ignore */ }
    try {
      if (views.proof && views.proof.dirty && typeof views.proof.save === 'function') await views.proof.save(true);
    } catch (e) { /* ignore */ }
  },

  async refreshInfo() {
    App.info = await api('app:info');
    const lp = document.getElementById('lib-path');
    if (lp && App.info) {
      lp.textContent = '库位置：' + App.info.root;
      lp.title = App.info.root;
    }
    const st = document.getElementById('topbar-stats');
    if (st && App.info) st.textContent = `史料 ${App.info.total} 条 · 论据 ${App.info.evidence || 0} 篇 · 专题 ${App.info.topics} 个 · 卡片 ${App.info.cards} 张`;
    const setCnt = (id, n) => {
      const el = document.getElementById(id);
      if (el) el.textContent = n > 0 ? String(n) : '';
    };
    if (App.info) {
      setCnt('nav-cnt-library', App.info.total || 0);
      setCnt('nav-cnt-evidence', App.info.evidence || 0);
      setCnt('nav-cnt-topics', App.info.topics || 0);
      setCnt('nav-cnt-cards', App.info.cards || 0);
    }
  }
};

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [pathPart, queryPart] = raw.split('?');
  const segs = pathPart.split('/').filter(Boolean).map(decodeURIComponent);
  const params = {};
  if (queryPart) new URLSearchParams(queryPart).forEach((v, k) => { params[k] = v; });
  return { name: segs[0] || 'home', id: segs[1] || '', params };
}

const ROUTE_ALIASES = { source: 'detail', topic: 'topic' };
let routeSeq = 0;

async function route() {
  const seq = ++routeSeq;
  const { name, id, params } = parseRoute();
  // 切换路由前先静默落盘已入库编辑页的未保存改动
  await App.flushPendingSaves();
  if (seq !== routeSeq) return;

  const key = (name === 'evidence' && id) ? 'evidenceDetail' : (ROUTE_ALIASES[name] || name);
  const view = views[key] || views.home;
  // 离开精校页时释放 PDF 文档与画布（避免多次打开后内存累积）
  if (views.proof && typeof views.proof.unmount === 'function') views.proof.unmount();
  // 离开详情页就丢掉页签滚动记忆；下次打开从顶部开始
  if (name !== 'source' && views.detail) views.detail.tabScroll = {};
  if (!(name === 'evidence' && id) && views.evidenceDetail) views.evidenceDetail.tabScroll = {};
  // 从其他界面进入列表页时不沿用上一次的“返回定位”
  if (name !== 'library' && name !== 'source') App.returnToId = '';
  if (name !== 'evidence') App.returnEvidenceId = '';
  const el = document.getElementById('view');
  el.innerHTML = '';
  el.scrollTop = 0;
  document.querySelectorAll('#nav a').forEach(a => {
    const r = a.dataset.route;
    a.classList.toggle('active', r === name || (name === 'source' && r === 'library') || (name === 'proof' && r === 'library') || (name === 'topic' && r === 'topics'));
  });
  try {
    await view.render(el, { id, params });
  } catch (e) {
    el.appendChild(h('div', { class: 'card' }, h('p', { class: 'muted' }, '视图加载失败：' + e.message)));
    console.error(e);
  }
}

window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', () => { App.flushPendingSaves(); });

document.addEventListener('DOMContentLoaded', async () => {
  App.resetViewMemory();
  App.applySidebar(document.documentElement.dataset.sidebar === 'collapsed');
  await App.refreshInfo();
  route();
  // 主题在界面渲染后再同步（启动时已由 boot.js 按 localStorage 预应用，不会闪）
  api('settings:get').then(s => App.applyTheme(s && s.theme)).catch(() => {});

  const sbBtn = document.getElementById('btn-toggle-sidebar');
  if (sbBtn) sbBtn.addEventListener('click', () => App.toggleSidebar());
  const tmBtn = document.getElementById('btn-theme-quick');
  if (tmBtn) tmBtn.addEventListener('click', () => App.cycleTheme());
  const scBtn = document.getElementById('btn-shortcuts');
  if (scBtn) scBtn.addEventListener('click', () => { if (window.Shortcuts) Shortcuts.showHelp(); });

  document.getElementById('btn-new-source').addEventListener('click', () => App.openSource('new'));
  document.getElementById('btn-import').addEventListener('click', async () => {
    try {
      const r = await api('sources:import');
      if (r && r.canceled) return;
      toast(`导入完成：新增 ${r.imported} 条` + (r.errors && r.errors.length ? `，失败 ${r.errors.length} 条` : ''));
      await App.refreshInfo();
      route();
    } catch (e) { toast('导入失败：' + e.message, 'err'); }
  });

  const gs = document.getElementById('global-search');
  gs.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      const q = gs.value.trim();
      const hash = location.hash || '';
      if (hash.startsWith('#/evidence') && views.evidence) {
        views.evidence.state.keyword = q;
        if (hash === '#/evidence') route();
        else App.go('#/evidence');
        return;
      }
      if (hash.startsWith('#/corpus') && views.corpus && q.length >= 1) {
        views.corpus.state.keyword = q;
        App.go('#/corpus');
        return;
      }
      App.search = { keyword: q, scope: 'all' };
      if (hash.startsWith('#/library')) route();
      else App.go('#/library');
    } else if (e.key === 'Escape') {
      gs.blur();
    }
  });
});
