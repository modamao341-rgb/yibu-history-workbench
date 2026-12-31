'use strict';

const { app, BrowserWindow, Menu, ipcMain, dialog, protocol, clipboard, ClipboardItem, net } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const store = require('./lib/store');
const config = require('./lib/config');
const corpus = require('./lib/corpus');
const mineru = require('./lib/mineru');
const { readClipboardImage } = require('./lib/clipboard-image');

app.commandLine.appendSwitch('js-flags', '--expose-gc');

/** attachment:// 必须在 app ready 前声明为标准/安全协议，渲染层才能用它加载图片 */
protocol.registerSchemesAsPrivileged([
  { scheme: 'attachment', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  { scheme: 'original', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
]);

/** 注册 attachment:// 协议，用于在渲染层加载本地附件图片（格式：attachment:///<sourceId>/<filename>） */
function registerAttachmentProtocol() {
  protocol.handle('attachment', req => {
    try {
      const url = new URL(req.url);
      // Chromium 会把 attachment:///ID/file.png 规范化成 attachment://id/file.png
      // （ID 落到 host 且被转小写），因此两种形态都要支持：
      //   host 形式 → sourceId 取 hostname，文件名取 pathname 末段
      //   三斜杠形式 → sourceId、文件名依次取 pathname 的前两段
      const host = decodeURIComponent(url.hostname || '');
      const segs = url.pathname.split('/').filter(Boolean).map(s => decodeURIComponent(s));
      const sourceId = host || segs[0] || '';
      const filename = host ? (segs[segs.length - 1] || '') : (segs[1] || '');
      if (!sourceId || !filename || /[\\/]/.test(filename) || filename === '.' || filename === '..') {
        return new Response('Bad Request', { status: 400 });
      }
      // host 形式下 ID 可能被转小写：按 _attachments 下的目录实名做不区分大小写的匹配
      const attachRoot = path.join(store.info().root, '_attachments');
      let dirPath = null;
      if (fs.existsSync(attachRoot)) {
        const hit = fs.readdirSync(attachRoot).find(d => d.toLowerCase() === sourceId.toLowerCase());
        if (hit) dirPath = path.join(attachRoot, hit);
      }
      if (!dirPath) return new Response('Not Found', { status: 404 });
      const filePath = path.join(dirPath, filename);
      if (path.dirname(filePath) !== dirPath || !fs.existsSync(filePath)) {
        return new Response('Not Found', { status: 404 });
      }
      const ext = path.extname(filename).toLowerCase();
      const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml' }[ext] || 'application/octet-stream';
      return new Response(fs.readFileSync(filePath), { headers: { 'Content-Type': mime } });
    } catch (e) {
      return new Response('Error', { status: 500 });
    }
  });
}

/**
 * 注册 original:// 协议：加载 _originals 下的 PDF / 图片原件（OCR 导入后精校对读用）。
 * 格式：original:///<sourceId>/<filename>；与 attachment 一样兼容 host 被小写的形态。
 */
function registerOriginalProtocol() {
  protocol.handle('original', req => {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS' };
    try {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
      const url = new URL(req.url);
      const host = decodeURIComponent(url.hostname || '');
      const segs = url.pathname.split('/').filter(Boolean).map(s => decodeURIComponent(s));
      const sourceId = host || segs[0] || '';
      const filename = host ? (segs[segs.length - 1] || '') : (segs[1] || '');
      if (!sourceId || !filename) return new Response('Bad Request', { status: 400, headers: cors });
      const full = store.originalPath(sourceId, filename);
      const ext = path.extname(full).toLowerCase();
      const mime = {
        '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
        '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.tif': 'image/tiff', '.tiff': 'image/tiff'
      }[ext] || 'application/octet-stream';
      const data = fs.readFileSync(full);
      if (process.env.OCR_DEBUG) console.log('[original]', req.method, req.url, 'bytes', data.length, 'range', req.headers.get('range') || '-');
      return new Response(data, {
        headers: Object.assign({ 'Content-Type': mime, 'Content-Length': String(data.length), 'Accept-Ranges': 'bytes' }, cors)
      });
    } catch (e) {
      if (process.env.OCR_DEBUG) console.log('[original] ERR', req.url, e.message);
      return new Response('Not Found', { status: 404, headers: cors });
    }
  });
}

const SMOKE = process.argv.includes('--smoke');
const ATT_CHECK = process.argv.includes('--check-att');
let win = null;
let smokeLib = null; // SMOKE 模式下的临时库目录

/** 当前库位置（优先用用户自定义位置，其次默认 userData 下） */
function defaultLibraryPath() {
  return path.join(app.getPath('userData'), '史料库');
}
function currentLibraryPath() {
  const custom = config.get('libraryPath');
  return custom && fs.existsSync(custom) ? custom : defaultLibraryPath();
}

const THEME_CHROME = {
  paper: { bg: '#faf9f5', overlay: { color: '#00000000', symbolColor: '#524d47', height: 49 } },
  ivory: { bg: '#f7f3ea', overlay: { color: '#00000000', symbolColor: '#595046', height: 49 } },
  dark:  { bg: '#181715', overlay: { color: '#00000000', symbolColor: '#bab2a6', height: 49 } }
};

function chromeForTheme(theme) {
  return THEME_CHROME[theme] || THEME_CHROME.paper;
}

function applyWindowTheme(theme) {
  if (!win || win.isDestroyed()) return;
  const c = chromeForTheme(theme);
  try { win.setBackgroundColor(c.bg); } catch (e) { /* ignore */ }
  if (typeof win.setTitleBarOverlay === 'function') {
    try { win.setTitleBarOverlay(c.overlay); } catch (e) { /* ignore */ }
  }
}

function createWindow() {
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(__dirname, 'build', 'icon.png');
  const initTheme = (store.getSettings() || {}).theme;
  const chrome = chromeForTheme(initTheme);
  win = new BrowserWindow({
    width: 1460,
    height: 940,
    minWidth: 1100,
    minHeight: 700,
    title: '乙部史学研究工作台',
    backgroundColor: chrome.bg,
    titleBarStyle: 'hidden',
    titleBarOverlay: chrome.overlay,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      // 窗口被遮挡时 Chromium 会暂停 rAF / 定时器，导致 PDF 页渲染和 IPC 等待卡死；
      // 本应用是单窗口桌面工具，直接关掉后台节流更稳。
      backgroundThrottling: false
    }
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.setBackgroundThrottling(false);
  win.webContents.on('console-message', (e, detail) => {
    const src = detail || e || {};
    const msg = typeof src === 'string' ? src : (src.message || src.text);
    if (msg) console.log('[renderer]', msg);
  });
}

function reg(channel, fn) {
  ipcMain.handle(channel, async (e, payload) => {
    try {
      return { ok: true, data: await fn(payload) };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });
}

function registerIpc() {
  // ---- 应用 ----
  reg('ui:contextMenu', payload => {
    const p = payload || {};
    const hasSelection = !!String(p.selection || '').trim();
    const editable = !!p.editable;
    const template = [
      { label: '复制', role: 'copy', enabled: hasSelection || editable },
      { label: '粘贴', role: 'paste', enabled: editable },
      { label: '全选', role: 'selectAll', enabled: editable || hasSelection }
    ];
    if (hasSelection && (p.allowSource || p.allowExcerpt)) {
      template.push({ type: 'separator' });
      if (p.allowSource) {
        template.push({
          label: '添加为史料',
          click: () => { if (win) win.webContents.send('ui:contextAction', { action: 'add-source', text: p.selection }); }
        });
      }
      if (p.allowExcerpt) {
        template.push({
          label: '添加为子论据',
          click: () => { if (win) win.webContents.send('ui:contextAction', { action: 'add-excerpt', text: p.selection }); }
        });
      }
    }
    const menu = Menu.buildFromTemplate(template);
    menu.popup({ window: win || undefined });
    return true;
  });
  reg('ui:theme', theme => { applyWindowTheme(theme); return true; });
  reg('app:info', () => store.info());
  reg('app:build', () => require('./lib/buildinfo').read(app.isPackaged));
  reg('app:seed', () => store.seedIfEmpty(require('./lib/seed')));
  reg('app:reseed', () => store.reseed(require('./lib/seed')));
  reg('app:licenses', () => {
    const dir = path.join(__dirname, 'lib', 'data', 'licenses');
    const titles = {
      'electron-MIT.txt': 'Electron（MIT）',
      'onnxruntime-MIT.txt': 'ONNX Runtime（MIT）',
      'ppocr-Apache-2.0.txt': 'PP-OCRv6 模型 / PaddleOCR（Apache-2.0）',
      'pdfjs-Apache-2.0.txt': 'pdf.js（Apache-2.0）',
      'lxgw-wenkai-OFL-1.1.txt': '霞鹜文楷 LXGW WenKai（SIL OFL 1.1）',
      'js-yaml-MIT.txt': 'js-yaml（MIT）',
      'chinese-conv-MIT.txt': 'chinese-conv（MIT）',
      'chinese-conv-dict-license.txt': 'chinese-conv 词典许可（两汉文库）',
      'pngjs-MIT.txt': 'pngjs（MIT）'
    };
    return fs.readdirSync(dir).filter(f => f.endsWith('.txt')).sort()
      .map(f => ({ name: titles[f] || f, file: f, text: fs.readFileSync(path.join(dir, f), 'utf8') }));
  });

  // ---- 史料 ----
  reg('sources:query', opts => store.query(opts));
  reg('sources:get', id => store.getRecord(id));
  reg('sources:save', rec => store.saveSource(rec));
  reg('sources:delete', ids => store.deleteSources(ids));
  reg('sources:history', id => store.getHistory(id));
  reg('sources:pushHistory', p => store.pushHistory(p.id, p.kind, p.text));
  reg('sources:backlinks', id => store.listBacklinks(id));
  reg('sources:import', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '导入 Markdown 史料文件',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Markdown 史料', extensions: ['md', 'markdown', 'txt'] }]
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    return store.importFiles(r.filePaths);
  });
  reg('sources:importPaths', paths => {
    const arr = (Array.isArray(paths) ? paths : []).filter(p => typeof p === 'string' && fs.existsSync(p));
    if (!arr.length) return { imported: 0, errors: [] };
    return store.importFiles(arr);
  });
  reg('sources:exportToFolder', async p => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择导出目标文件夹',
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    const res = store.exportToFolder(p.ids, r.filePaths[0], {
      withHighlights: p.withHighlights !== false,
      withAssets: p.withAssets !== false
    });
    return Object.assign({ dir: r.filePaths[0] }, res);
  });

  /* ---- 古籍库 ---- */
  reg('corpus:status', () => corpus.status());
  reg('corpus:pickRoot', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择古籍语料文件夹（可包含多级子文件夹，.txt 文件会递归扫描）',
      properties: ['openDirectory']
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    const root = r.filePaths[0];
    if (!corpus.hasTextFiles(root)) throw new Error('该文件夹里没有 .txt 古籍文件');
    const cur = corpus.status();
    if (cur.sourceRoot && cur.books > 0 && !corpus.samePath(cur.sourceRoot, root)) {
      const c = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: ['取消', '更换并清空索引'],
        defaultId: 1,
        cancelId: 0,
        message: '更换语料文件夹会清空当前书目与全文索引',
        detail: `当前：${cur.sourceRoot}\n新的：${root}\n\n更换后需要重新「导入 / 更新书目」并建立全文索引；原始古籍文件不会被改动。`
      });
      if (c.response !== 1) return { canceled: true };
    }
    corpus.switchRoot(root);
    const scan = corpus.scan();
    return Object.assign({ scan }, corpus.status());
  });
  reg('corpus:import', async p => {
    const root = p && p.root;
    if (root) {
      if (!corpus.hasTextFiles(root)) throw new Error('该文件夹里没有 .txt 古籍文件');
      if (!corpus.samePath(corpus.status().sourceRoot, root)) corpus.switchRoot(root);
      else corpus.setSourceRoot(root);
    }
    const scan = corpus.scan();
    return Object.assign({ scan }, corpus.status());
  });
  reg('corpus:index', async p => {
    const build = await corpus.buildIndex({ rebuild: !!(p && p.rebuild) });
    return Object.assign({ build }, corpus.status());
  });
  reg('corpus:search', p => corpus.search(p || {}));
  reg('corpus:book', p => corpus.readBook(p && p.id, p && p.offset, p && p.len));
  reg('corpus:fullText', p => corpus.fullText(p && p.id));
  reg('corpus:folders', () => corpus.folders());
  reg('corpus:deleteFolder', p => {
    const r = corpus.deleteFolder(p && p.path);
    return Object.assign({ result: r }, corpus.status());
  });

  /* ---- OCR：PDF / 图像识别与精校 ---- */
  reg('ocr:pick', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择要识别入库的 PDF 或图片（可多选）',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'PDF 与图片', extensions: ['pdf', 'png', 'jpg', 'jpeg', 'bmp', 'webp'] },
        { name: 'PDF', extensions: ['pdf'] },
        { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'webp'] }
      ]
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    return { paths: r.filePaths };
  });
  reg('ocr:prepare', paths => store.ocrPrepare(paths));
  reg('ocr:discard', id => store.ocrDiscard(id));
  reg('ocr:page', async p => {
    let buf;
    if (p && p.bytes) {
      const raw = p.bytes;
      buf = Buffer.isBuffer(raw) ? raw
        : (raw instanceof Uint8Array ? Buffer.from(raw.buffer, raw.byteOffset || 0, raw.byteLength) : Buffer.from(raw));
    } else {
      buf = Buffer.from(String((p && p.png) || ''), 'base64');
    }
    if (!buf.length) throw new Error('页面图像为空');
    // 懒加载，避免不使用 OCR 时拖慢启动、或模型缺失影响其它功能
    const engine = require('./lib/ocr');
    const t0 = Date.now();
    const r = await engine.recognize(buf, { layout: p.layout || 'auto' });
    if (process.env.OCR_DEBUG) {
      const mb = v => Math.round(v / 1048576);
      const m = process.memoryUsage();
      console.log('[ocr]', Math.round(buf.length / 1024) + 'KB', (Date.now() - t0) + 'ms',
        'rss', mb(m.rss) + 'MB', 'heap', mb(m.heapUsed) + 'MB', 'ext', mb(m.external) + 'MB');
    }
    return r;
  });
  reg('ocr:commit', payload => {
    const r = store.ocrCommit(payload);
    // 大批页面处理后主动回收一次（配合 --expose-gc），让 RSS 尽快回落
    if (global.gc) setTimeout(() => { try { global.gc(); } catch (e) { /* ignore */ } }, 50);
    return r;
  });
  reg('ocr:get', id => store.ocrGet(id));
  reg('ocr:save', payload => store.ocrSave(payload));

  /* ---- 本地 MinerU 接口（按需拉起、完成后退出释放显存） ---- */
  reg('mineru:status', async p => {
    const opts = p || {};
    const settings = store.getSettings();
    const target = opts.path !== undefined ? opts.path : settings.mineruPath;
    return mineru.detect(target, { probe: !!opts.probe });
  });
  reg('mineru:pickPath', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择本地 MinerU 环境目录（如 D:\\anaconda3\\envs\\mineru4）',
      properties: ['openDirectory']
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    const picked = r.filePaths[0];
    const status = await mineru.detect(picked, { probe: true });
    if (status.available) {
      store.setSettings({ mineruPath: picked });
    }
    return { canceled: false, path: picked, status };
  });
  reg('mineru:parse', async p => {
    const opts = p || {};
    const fullPath = store.originalPath(opts.id, opts.file);
    const settings = store.getSettings();
    const stripHeadersFooters = opts.stripHeadersFooters !== undefined
      ? !!opts.stripHeadersFooters
      : settings.mineruStripHeaderFooter !== false;
    const extractImages = opts.extractImages !== undefined
      ? !!opts.extractImages
      : settings.mineruExtractImages !== false;
    return mineru.parseFile(fullPath, {
      mineruPath: settings.mineruPath,
      tier: opts.tier || settings.mineruTier || 'standard',
      ocrMode: opts.ocrMode || 'auto',
      sourceId: opts.id,
      stripHeadersFooters,
      extractImages,
      saveAttachment: (name, buf) => store.ocrStageAttachment(opts.id, name, buf)
    }, progress => {
      if (win && !win.isDestroyed()) {
        win.webContents.send('mineru:progress', Object.assign({ id: opts.id, file: opts.file }, progress));
      }
    });
  });
  reg('mineru:cancel', () => mineru.cancel());

  reg('sources:exportOne', async p => {
    const rec = store.getRecord(p.id);
    const suggested = (rec.title || '史料') + '_' + rec.id + '.md';
    const r = await dialog.showSaveDialog(win, {
      title: '导出史料（含笔记）',
      defaultPath: suggested,
      filters: [{ name: 'Markdown', extensions: ['md'] }]
    });
    if (r.canceled || !r.filePath) return { canceled: true };
    fs.writeFileSync(r.filePath, store.serializeSource(p.id, { withHighlights: p.withHighlights !== false }), 'utf8');
    return { path: r.filePath };
  });

  // ---- 专题 ----
  reg('topics:list', () => store.listTopics());
  reg('topics:save', t => store.saveTopic(t));
  reg('topics:delete', id => store.deleteTopic(id));
  reg('topics:assign', p => store.assignTopics(p.ids, p.topic, p.add !== false));
  reg('sources:bulkEdit', p => store.bulkEdit(p.ids, p.patch));

  // ---- 卡片 ----
  reg('cards:list', () => store.listCards());
  reg('cards:save', c => store.saveCard(c));
  reg('cards:delete', id => store.deleteCard(id));
  reg('cards:addRef', p => store.addCardRef(p.term, p.type, p.sourceId, p.excerpt, p.note));

  // ---- 论据库 ----
  reg('evidence:excerpts', id => store.listExcerpts(id));
  reg('evidence:saveExcerpt', p => store.saveExcerpt(p.sourceId, p));
  reg('evidence:deleteExcerpt', p => store.deleteExcerpt(p.sourceId, p.excerptId));
  reg('evidence:refs', id => store.listReferences(id));
  reg('evidence:analysis', id => store.evidenceAnalysis(id));
  reg('evidence:analyze', id => store.analyzeEvidence(id));
  reg('evidence:updateRef', p => store.updateReference(p.sourceId, p.refId, p.patch || {}));
  reg('evidence:createFromRef', p => store.createEvidenceFromReference(p.sourceId, p.refId));

  // ---- 年号 ----
  reg('nianhao:list', () => store.nianhaoList());
  reg('nianhao:add', x => store.nianhaoAdd(x));
  reg('nianhao:delete', name => store.nianhaoDelete(name));
  reg('nianhao:deleteGroup', g => store.nianhaoDeleteGroup(g));
  reg('nianhao:restoreGroup', g => store.nianhaoRestoreGroup(g));
  reg('nianhao:convert', text => store.convertReign(text));
  reg('nianhao:solarLunar', payload => store.solarLunar(payload));

  // ---- 日志 / 设置 / 备份 ----
  reg('logs:list', opts => store.listLogs(opts));
  reg('settings:get', () => store.getSettings());
  reg('settings:set', patch => {
    const res = store.setSettings(patch);
    if (patch && patch.theme !== undefined) applyWindowTheme(patch.theme);
    return res;
  });
  reg('backup:create', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择备份保存位置',
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    return { dir: store.backupTo(r.filePaths[0]) };
  });
  reg('backup:restore', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择备份文件夹（含「史料」子目录）',
      properties: ['openDirectory']
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    return store.restoreFrom(r.filePaths[0]);
  });

  // ---- 库位置：自定义 + 整体迁移 ----
  reg('library:info', () => {
    const i = store.info();
    i.usingCustom = !!config.get('libraryPath');
    return i;
  });
  reg('library:migrate', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择史料库的新位置（将自动整体迁移全部数据）',
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    const target = r.filePaths[0];
    const res = store.migrateLibrary(target);
    config.set('libraryPath', target);
    return res;
  });
  reg('library:reset', () => {
    // 恢复到默认位置（userData\史料库）——若默认位置已存在数据则拒绝，避免覆盖
    const def = defaultLibraryPath();
    if (path.resolve(store.info().root) === path.resolve(def)) return { changed: false };
    if (fs.existsSync(def)) throw new Error('默认位置已存在史料库数据，请先手动处理该目录');
    const res = store.migrateLibrary(def);
    config.set('libraryPath', null);
    return res;
  });

  // ---- 图片附件 ----
  reg('images:paste', async p => {
    const img = await readClipboardImage();
    if (!img) throw new Error('剪贴板中没有图片，请先复制或截图');
    return store.saveAttachment(p.sourceId, `剪贴板截图.${img.ext}`, img.buffer);
  });
  reg('images:select', async p => {
    // 粘贴模式：直接传 base64 数据
    if (p.files && p.files.length) {
      const results = [];
      for (const f of p.files) {
        const buf = Buffer.from(f.data, 'base64');
        results.push(store.saveAttachment(p.sourceId, f.name, buf));
      }
      return { results };
    }
    // 拖拽模式：直接传本地图片路径
    if (p.paths && p.paths.length) {
      const results = [];
      for (const fp of p.paths) {
        if (!fp || !fs.existsSync(fp)) continue;
        const ext = path.extname(fp).toLowerCase();
        if (!['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'].includes(ext)) continue;
        const buf = fs.readFileSync(fp);
        results.push(store.saveAttachment(p.sourceId, path.basename(fp), buf));
      }
      return { results };
    }
    // 文件选择模式
    const r = await dialog.showOpenDialog(win, {
      title: '选择图片附件',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] }]
    });
    if (r.canceled || !r.filePaths.length) return { canceled: true };
    const results = [];
    for (const fp of r.filePaths) {
      const buf = fs.readFileSync(fp);
      const fname = path.basename(fp);
      results.push(store.saveAttachment(p.sourceId, fname, buf));
    }
    return { results };
  });
  reg('images:list', id => store.listAttachments(id));
  reg('images:delete', p => store.deleteAttachment(p.sourceId, p.filename));
}

/** 首次启动写入 2 部内置示范明清古籍并建好全文索引（仅首次执行，不覆盖用户自选语料） */
async function seedCorpusIfEmpty(corpusBase) {
  try {
    const st = corpus.status();
    if (store.getSettings().corpusSeeded || st.books > 0 || st.sourceRoot) return;
    const srcRoot = path.join(__dirname, 'lib', 'data', 'seed-corpus');
    if (!fs.existsSync(srcRoot)) return;
    const destRoot = path.join(corpusBase, '示范古籍');
    const copyTree = (from, to) => {
      fs.mkdirSync(to, { recursive: true });
      for (const name of fs.readdirSync(from)) {
        const s = path.join(from, name);
        const d = path.join(to, name);
        if (fs.statSync(s).isDirectory()) copyTree(s, d);
        else fs.writeFileSync(d, fs.readFileSync(s));
      }
    };
    copyTree(srcRoot, destRoot);
    corpus.switchRoot(destRoot);
    corpus.scan();
    await corpus.buildIndex();
    store.setSettings({ corpusSeeded: true });
  } catch (e) {
    console.error('[seed-corpus]', e && e.message ? e.message : e);
  }
}

app.whenReady().then(async () => {
  config.init(app.getPath('userData'));
  let corpusBase;
  if (SMOKE) {
    // 冒烟测试用独立临时库，避免污染（或依赖）用户真实史料库
    const os = require('os');
    smokeLib = path.join(os.tmpdir(), 'hist-smoke-' + Date.now());
    store.init(smokeLib);
    corpusBase = path.join(smokeLib, '_corpus');
    corpus.init(corpusBase);
  } else {
    store.init(currentLibraryPath());
    corpusBase = fs.existsSync('D:\\')
      ? path.join('D:\\YibuHistoryWorkbench', 'corpus')
      : path.join(app.getPath('userData'), 'corpus');
    corpus.init(corpusBase);
  }
  store.seedIfEmpty(require('./lib/seed'));
  await seedCorpusIfEmpty(corpusBase);
  registerIpc();
  registerAttachmentProtocol();
  registerOriginalProtocol();
  createWindow();
  if (SMOKE) runSmoke();
  else if (ATT_CHECK) runAttCheck();
});

app.on('before-quit', () => mineru.cancel());
app.on('window-all-closed', () => { mineru.cancel(); app.quit(); });

/* ---------------- 真实库附件只读校验：npx electron . --check-att ---------------- */
async function runAttCheck() {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  await wait(900);
  try {
    const id = await win.webContents.executeJavaScript(
      `(async () => { const q = await window.bridge.invoke('sources:query', {}); for (const s of (q.data || [])) { const l = await window.bridge.invoke('images:list', s.id); if (l.ok && l.data.length) return s.id; } return ''; })()`
    );
    if (!id) { console.log('[ATT-CHECK] 库内没有图片附件，无可校验对象'); app.quit(); return; }
    await win.webContents.executeJavaScript(`location.hash = '#/source/${id}'`);
    await wait(1400);
    const res = await win.webContents.executeJavaScript(`new Promise(resolve => {
      const imgs = Array.from(document.querySelectorAll('#view .att-thumb'));
      if (!imgs.length) return resolve('NO-DOM');
      const out = []; let done = 0;
      imgs.forEach((im, i) => {
        const mark = ok => { out.push(i + '=' + (ok ? 'OK' : 'FAIL')); if (++done === imgs.length) resolve(out.join(' ')); };
        if (im.complete) mark(im.naturalWidth > 0); else { im.onload = () => mark(true); im.onerror = () => mark(false); }
      });
      setTimeout(() => resolve('TIMEOUT ' + out.join(' ')), 5000);
    })`);
    console.log(`[ATT-CHECK] 缩略图 ${imgs_count(res)}: ${res}`);
    const prev = await win.webContents.executeJavaScript(`(async () => {
      const t = document.querySelector('#view .att-thumb');
      if (!t) return 'NO-THUMB';
      t.click();
      await new Promise(r => setTimeout(r, 800));
      const m = document.querySelector('.iv-mask .iv-img');
      if (!m) return 'NO-VIEWER';
      return m.naturalWidth > 0 ? 'PREVIEW-OK (natural=' + m.naturalWidth + ')' : 'PREVIEW-FAIL';
    })()`);
    console.log('[ATT-CHECK] 预览器 ' + prev);
  } catch (e) {
    console.log('[ATT-CHECK] ERROR ' + e.message);
  }
  app.quit();
}
function imgs_count(s) { const m = String(s).match(/\d+=/g); return m ? m.length + ' 张' : s; }

/* ---------------- 冒烟测试：npm run smoke ---------------- */
async function runSmoke() {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  await wait(1500);
  const checks = [];
  const check = async (name, script) => {
    try {
      const v = await win.webContents.executeJavaScript(script);
      checks.push(`${v ? 'PASS' : 'FAIL'}  ${name}`);
    } catch (e) {
      checks.push(`FAIL  ${name}  (${e.message})`);
    }
  };
  const nav = async (hash, ms) => {
    try { await win.webContents.executeJavaScript(`location.hash = '${hash}'`); } catch (e) { checks.push('FAIL  导航 ' + hash + ': ' + e.message); }
    await wait(ms || 600);
  };
  /** 带重试的断言：打包版冷启动 / 杀软扫描会让 IPC（如年号换算）变慢，最多等约 5 秒再定论 */
  const checkSlow = async (name, script, tries = 20, gap = 250) => {
    for (let i = 0; i < tries; i++) {
      let v = false;
      try { v = await win.webContents.executeJavaScript(`(() => { try { return !!(${script}); } catch (e) { return false; } })()`); } catch (e) { v = false; }
      if (v) { checks.push(`PASS  ${name}`); return; }
      await wait(gap);
    }
    await check(name, script);
  };
  try {
  await checkSlow('首页渲染', `!!document.querySelector('#view .home-grid')`);
  await check('软件名称为乙部史学研究工作台', `document.title === '乙部史学研究工作台' && document.querySelector('.brand-name').textContent === '乙部史学研究工作台'`);
  await check('启动时无历史定位/滚动记忆', `App.returnToId === '' && Object.keys(views.detail.tabScroll || {}).length === 0 && Object.keys(views.evidenceDetail.tabScroll || {}).length === 0`);
  await checkSlow('内置字体（霞鹜文楷）已加载', `document.fonts.check('16px "LXGW WenKai"')`);
  await check('界面使用霞鹜文楷', `getComputedStyle(document.body).fontFamily.includes('LXGW WenKai')`);
  await check('史料列表加载', `window.bridge.invoke('sources:query', {}).then(r => (r.ok && r.data.length === 5))`);
  await check('参赛版首次初始化含全分区示例（论据/专题/卡片/古籍/自定义年号）', `(async () => {
    const [ev, tp, cd, cp, nh] = await Promise.all([
      window.bridge.invoke('sources:query', { kind: 'evidence' }),
      window.bridge.invoke('topics:list', {}),
      window.bridge.invoke('cards:list', {}),
      window.bridge.invoke('corpus:status', {}),
      window.bridge.invoke('nianhao:list', {})
    ]);
    return ev.ok && ev.data.length >= 2 && tp.ok && tp.data.length >= 3 &&
      cd.ok && cd.data.length >= 3 && cp.ok && cp.data.books >= 2 && cp.data.indexed >= 2 &&
      nh.ok && nh.data.custom.some(x => x.name === '弘光') && nh.data.custom.some(x => x.name === '永历');
  })()`);
  await check('示例含《明史·太祖本纪》书影 OCR 原件并可直接进入精校', `(async () => {
    const q = await window.bridge.invoke('sources:query', { keyword: '太祖本纪' });
    if (!q.ok || !q.data.length) return false;
    const o = await window.bridge.invoke('ocr:get', q.data[0].id);
    return o.ok && o.data.originalFile === '明史卷一_太祖一.png' && o.data.pages.length === 1 && o.data.pages[0].boxes.length === 11;
  })()`);
  const taizuSeedId = await win.webContents.executeJavaScript(
    `window.bridge.invoke('sources:query', { keyword: '太祖本纪' }).then(r => (r.ok && r.data[0]) ? r.data[0].id : '')`
  ).catch(() => '');
  if (taizuSeedId) {
    await nav('#/proof/' + taizuSeedId, 900);
    await checkSlow('《明史·太祖本纪》精校台：原图加载且 11 列竖排框与疑点按钮正常', `(() => {
      const im = document.querySelector('#view .proof-left img.proof-media');
      const boxes = document.querySelectorAll('#view .ocr-box').length;
      const lowBtn = Array.from(document.querySelectorAll('#view .proof-tools button')).find(b => b.textContent.includes('疑点'));
      return !!im && im.complete && im.naturalWidth === 831 && boxes === 11 && !!lowBtn && lowBtn.style.display !== 'none';
    })()`);
  }
  await nav('#/library');
  await check('史料库视图', `!!document.querySelector('#view .lib-toolbar')`);
  /* ---- 从详情返回史料库：补临时条目制造滚动 → 定位到刚看的那条 + 右下角返回顶部 ---- */
  const scrollFillers = await win.webContents.executeJavaScript(`(async () => {
    const ids = [];
    for (let i = 0; i < 8; i++) {
      const r = await window.bridge.invoke('sources:save', { title: '滚动定位临时史料' + i, source: '临时', body: '占位' });
      if (r.ok) ids.push(r.data.id);
    }
    return ids;
  })()`).catch(() => []);
  await win.webContents.executeJavaScript('route()').catch(() => {});
  await wait(800);
  const sixthId = await win.webContents.executeJavaScript(`document.querySelectorAll('#view .lib-item')[6].dataset.id`);
  await win.webContents.executeJavaScript(`document.querySelectorAll('#view .lib-item')[6].click()`);
  await wait(700);
  await check('点击条目打开详情(定位用)', `location.hash.startsWith('#/source/')`);
  await nav('#/library', 900);
  await check('返回史料库定位到刚才这条', `(() => {
    const v = document.getElementById('view');
    const it = Array.from(v.querySelectorAll('.lib-item')).find(x => x.dataset.id === '${sixthId}');
    if (!it) return false;
    const vr = v.getBoundingClientRect(), ir = it.getBoundingClientRect();
    return v.scrollTop > 0 && ir.top >= vr.top - 6 && ir.bottom <= vr.bottom + 6;
  })()`);
  await check('定位条目短暂高亮', `!!document.querySelector('#view .lib-item.li-focus')`);
  await check('返回顶部按钮存在', `!!document.querySelector('#view .to-top')`);
  await check('返回顶部按钮随滚动出现', `(() => {
    const v = document.getElementById('view');
    v.scrollTop = v.scrollHeight;
    v.dispatchEvent(new Event('scroll'));
    return document.querySelector('#view .to-top').classList.contains('show');
  })()`);
  await check('点击返回顶部按钮', `(() => { document.querySelector('#view .to-top').click(); return true; })()`);
  await checkSlow('返回顶部生效', `document.getElementById('view').scrollTop === 0`);
  if (scrollFillers && scrollFillers.length) {
    await win.webContents.executeJavaScript(`window.bridge.invoke('sources:delete', ${JSON.stringify(scrollFillers)})`).catch(() => {});
  }
  await nav('#/timeline');
  await check('时间线视图', `!!document.querySelector('#view .tl-year')`);
  await check('时间线切换按专题', `(() => {
    const s = document.querySelector('#view .tl-mode');
    if (!s) return false;
    s.value = 'topic';
    s.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await check('时间线按专题分组', `(() => {
    const secs = Array.from(document.querySelectorAll('#view .tl-topic'));
    if (!secs.length) return false;
    return secs.every(s => s.querySelector('.tl-topic-h') && s.querySelector('.tl-item'));
  })()`);
  await check('时间线切回按年份', `(() => {
    const s = document.querySelector('#view .tl-mode');
    if (!s) return false;
    s.value = 'year';
    s.dispatchEvent(new Event('change', { bubbles: true }));
    return !!document.querySelector('#view .tl-year') && !document.querySelector('#view .tl-topic');
  })()`);
  await nav('#/topics');
  await check('专题视图', `!!document.querySelector('#view .tbl')`);
  await nav('#/dashboard');
  await check('仪表盘视图', `!!document.querySelector('#view .stat-card')`);
  await nav('#/cards');
  await check('名词索引视图', `!!document.querySelector('#view select')`);
  await nav('#/nianhao');
  await check('年号库视图', `!!document.querySelector('#view .nh-row')`);
  await check('年号库只保留中国分类（无日本/琉球）', `(() => {
    const names = Array.from(document.querySelectorAll('#view .nh-group .nh-group-name')).map(x => x.textContent);
    return names.includes('中国') && !names.includes('日本') && !names.includes('琉球') && !!document.querySelector('#view .nh-group .btn.danger');
  })()`);
  await check('删除中国分类', `window.bridge.invoke('nianhao:deleteGroup', '中国').then(r => r.ok && r.data.hidden.includes('中国'))`);
  await win.webContents.executeJavaScript('route()').catch(() => {});
  await wait(800);
  await check('已删除分类提供恢复入口', `(() => {
    const box = document.querySelector('#view .nh-hidden');
    return !!box && box.textContent.includes('中国') && !!Array.from(box.querySelectorAll('button')).find(b => b.textContent.includes('恢复'));
  })()`);
  await check('删除后不参与年号换算', `window.bridge.invoke('nianhao:convert', '乾隆33').then(r => r.ok && !r.data.ok && r.data.warn.includes('已删除'))`);
  await check('恢复中国分类', `window.bridge.invoke('nianhao:restoreGroup', '中国').then(r => r.ok && !r.data.hidden.includes('中国'))`);
  await win.webContents.executeJavaScript('route()').catch(() => {});
  await wait(800);
  await check('年号库不含日本/琉球年号', `(() => {
    const t = Array.from(document.querySelectorAll('#view .nh-row')).map(r => r.textContent);
    return !t.some(x => x.includes('日本')) && !t.some(x => x.includes('琉球'));
  })()`);
  await check('年号库含汉-清年号', `(() => {
    const t = Array.from(document.querySelectorAll('#view .nh-row')).map(r => r.textContent);
    return t.some(x => x.includes('建元') && x.includes('中国')) &&
      t.some(x => x.includes('贞观') && x.includes('中国')) &&
      t.some(x => x.includes('宣统') && x.includes('1911'));
  })()`);
  await check('换算试验可输入', `(() => {
    const i = document.querySelector('#view .card input[placeholder*="嘉靖3"]');
    if (!i) return false;
    i.value = '乾隆33 6 11';
    i.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await wait(500);
  await check('同时期纪年显示中国在行年号（无日本/琉球）', `(() => {
    const c = document.querySelector('#view .conv-hint');
    if (!c || c.style.display === 'none') return false;
    const t = c.textContent;
    return t.includes('同时期纪年') && t.includes('1768') &&
      t.includes('中国') && t.includes('乾隆 33') && !t.includes('日本') && !t.includes('琉球');
  })()`);
  await nav('#/logs');
  await check('操作日志视图', `!!document.querySelector('#view .log-row')`);
  await nav('#/settings');
  await check('设置视图', `!!document.querySelector('#view .card')`);
  await checkSlow('设置含本地 MinerU 配置卡片与检测状态', `(() => {
    const c = document.querySelector('#view .mineru-settings-card');
    const st = c && c.querySelector('.mineru-status .badge');
    return !!c && !!st;
  })()`);
  await check('MinerU 环境状态接口可用', `window.bridge.invoke('mineru:status', {}).then(r => r.ok && r.data && typeof r.data.available === 'boolean')`);
  await check('关于显示最后编译时间', `(() => {
    const t = document.querySelector('#view').textContent;
    return t.includes('最后编译：') && (t.includes('开发版（未打包）') || /\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}/.test(t));
  })()`);
  await check('编译信息接口可用', `window.bridge.invoke('app:build').then(r => r.ok && r.data && typeof r.data.packaged === 'boolean')`);
  await check('设置含三套主题切换', `document.querySelectorAll('#view .theme-tile').length === 3`);
  await check('切换象牙主题立即生效', `(() => {
    const t = Array.from(document.querySelectorAll('#view .theme-tile')).find(x => x.textContent.includes('象牙'));
    if (!t) return false;
    t.click();
    return document.documentElement.dataset.theme === 'ivory';
  })()`);
  await checkSlow('象牙主题已应用到界面', `getComputedStyle(document.body).backgroundColor === 'rgb(247, 243, 234)'`);
  await checkSlow('象牙主题已保存', `window.bridge.invoke('settings:get', {}).then(r => r.ok && r.data.theme === 'ivory')`);
  await check('切换松烟暗色主题立即生效', `(() => {
    const t = Array.from(document.querySelectorAll('#view .theme-tile')).find(x => x.textContent.includes('松烟'));
    if (!t) return false;
    t.click();
    return document.documentElement.dataset.theme === 'dark';
  })()`);
  await checkSlow('松烟暗色主题已应用到界面', `getComputedStyle(document.body).backgroundColor === 'rgb(24, 23, 21)'`);
  await checkSlow('松烟暗色主题已保存', `window.bridge.invoke('settings:get', {}).then(r => r.ok && r.data.theme === 'dark')`);
  await checkSlow('切回宣纸主题', `(() => {
    const t = Array.from(document.querySelectorAll('#view .theme-tile')).find(x => x.textContent.includes('宣纸'));
    if (!t) return false;
    t.click();
    return !document.documentElement.dataset.theme;
  })()`);
  await checkSlow('宣纸暖白底色已应用', `getComputedStyle(document.body).backgroundColor === 'rgb(250, 249, 245)'`);
  await check('顶栏主题快捷切换按钮可用', `(() => {
    const b = document.getElementById('btn-theme-quick');
    if (!b) return false;
    b.click();
    const toIvory = document.documentElement.dataset.theme === 'ivory';
    b.click();
    const toDark = document.documentElement.dataset.theme === 'dark';
    b.click();
    const backPaper = !document.documentElement.dataset.theme;
    return toIvory && toDark && backPaper;
  })()`);
  await check('无边框一体化顶栏与品牌区对齐且可拖拽', `(() => {
    const tb = document.getElementById('topbar');
    const br = document.querySelector('#sidebar .brand');
    if (!tb || !br) return false;
    const tr = tb.getBoundingClientRect();
    const brr = br.getBoundingClientRect();
    const padR = parseFloat(getComputedStyle(tb).paddingRight) || 0;
    return Math.abs(tr.height - brr.height) <= 1 && padR >= 140;
  })()`);
  await wait(800);
  await check('设置含开源免责声明', `!!document.querySelector('#view .disclaimer') && document.querySelector('#view').textContent.includes('开源软件与免责声明')`);
  await check('许可证全文可读取', `window.bridge.invoke('app:licenses', {}).then(r => r.ok && r.data.length >= 7 && r.data.every(x => x.text && x.text.length > 100))`);
  await check('点击查看第三方许可证', `(() => {
    const b = Array.from(document.querySelectorAll('#view button')).find(x => x.textContent.includes('查看第三方许可证全文'));
    if (!b) return false;
    b.click();
    return true;
  })()`);
  await checkSlow('许可证弹窗已打开', `!!document.querySelector('.modal .license-box details')`);
  await check('许可证含 MIT / Apache / OFL', `(() => {
    const t = document.querySelector('.modal .license-box');
    return !!t && t.textContent.includes('MIT') && t.textContent.includes('Apache-2.0') && t.textContent.includes('OFL 1.1');
  })()`);
  await check('关闭许可证弹窗', `(() => {
    Array.from(document.querySelectorAll('.modal-actions button')).filter(x => x.textContent === '关闭').forEach(b => b.click());
    return !document.querySelector('.modal .license-box');
  })()`);
  await check('示例数据删除后不再自动复活', `(async () => {
    const q = await window.bridge.invoke('sources:query', {});
    if (!q.ok || !q.data.length) return false;
    const d = await window.bridge.invoke('sources:delete', q.data.map(s => s.id));
    if (!d.ok) return false;
    const s = await window.bridge.invoke('app:seed');
    const after = await window.bridge.invoke('sources:query', {});
    return s.ok && s.data === 0 && after.ok && after.data.length === 0;
  })()`);
  await check('删除示例专题不复活', `(async () => {
    const t = await window.bridge.invoke('topics:list', {});
    if (!t.ok) return false;
    for (const x of t.data) await window.bridge.invoke('topics:delete', x.id);
    const s = await window.bridge.invoke('app:seed');
    const after = await window.bridge.invoke('topics:list', {});
    return s.ok && after.ok && after.data.length === 0;
  })()`);
  await check('设置页可重建示例数据', `(async () => {
    const r = await window.bridge.invoke('app:reseed');
    const q = await window.bridge.invoke('sources:query', {});
    const ev = await window.bridge.invoke('sources:query', { kind: 'evidence' });
    const t = await window.bridge.invoke('topics:list', {});
    return r.ok && r.data === 5 && q.ok && q.data.length === 5 && ev.ok && ev.data.length >= 2 && t.ok && t.data.length >= 3;
  })()`);
  await check('名词卡片收录全库出现位置', `(async () => {
    const b = window.bridge.invoke;
    const T = '冒烟测试名词';
    const mk = async (title, body, note) => (await b('sources:save', { title, body, note, reignRaw: '', source: '', categories: [], topics: [], status: '已批注' })).data;
    const a = await mk('卡片冒烟甲', '文中出现' + T + '。', '');
    const x = await mk('卡片冒烟乙', '==' + T + '{人物}==再次出现。', '');
    const y = await mk('卡片冒烟丙', '无关内容', '笔记里有' + T + '。');
    if (!a || !x || !y) return false;
    await b('cards:addRef', { term: T, type: '人名', sourceId: a.id, excerpt: '手工摘录', note: '' });
    const find = async () => (((await b('cards:list', {})).data) || []).find(c => c.term === T);
    const c1 = await find();
    const n1 = c1 ? c1.refs.length : -1;
    const ex1 = c1 && c1.refs[0] ? c1.refs[0].excerpt : '';
    const id1 = c1 && c1.refs[0] ? c1.refs[0].sourceId : '';
    let ok = n1 === 3 && ex1 === '手工摘录' && id1 === a.id;
    await b('sources:delete', [x.id, y.id]);
    const c2 = await find();
    const n2 = c2 ? c2.refs.length : -1;
    const id2 = c2 && c2.refs[0] ? c2.refs[0].sourceId : '';
    ok = ok && n2 === 1 && id2 === a.id;
    if (c1) await b('cards:delete', c1.id);
    await b('sources:delete', [a.id]);
    const total = (await b('sources:query', {})).data.length;
    return ok && total === 5;
  })()`);
  const first = await win.webContents.executeJavaScript(`window.bridge.invoke('sources:query', {}).then(r => r.data[0].id)`);
  await nav('#/source/' + first, 900);
  await check('史料详情视图', `!!document.querySelector('#view .detail-grid')`);
  await check('详情正文加载', `(() => { const e = document.querySelector('#view .rich-editor'); return !!e && e.textContent.length > 10; })()`);
  await check('纪年输入支持日期(乾隆33 6 11)', `(() => {
    const ri = document.querySelector('#view input[placeholder*="嘉靖3"]');
    if (!ri) return false;
    ri.value = '乾隆33 6 11';
    ri.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await checkSlow('自动换算填入年月日(农历→公历)', `(() => {
    const yi = document.querySelector('#view input[placeholder="年"]');
    const mi = document.querySelector('#view input[placeholder="月"]');
    const di = document.querySelector('#view input[placeholder="日"]');
    return !!yi && !!mi && !!di && yi.value === '1768' && mi.value === '7' && di.value === '24';
  })()`);
  await checkSlow('换算提示标注农历', `(() => {
    const c = document.querySelector('#view .conv-hint');
    return !!c && c.textContent.includes('农历') && c.textContent.includes('7 月 24 日');
  })()`);
  await check('纪年支持闰月(乾隆35 闰5 1)', `(() => {
    const ri = document.querySelector('#view input[placeholder*="嘉靖3"]');
    if (!ri) return false;
    ri.value = '乾隆35 闰5 1';
    ri.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await checkSlow('闰月换算正确', `(() => {
    const yi = document.querySelector('#view input[placeholder="年"]');
    const mi = document.querySelector('#view input[placeholder="月"]');
    const di = document.querySelector('#view input[placeholder="日"]');
    return !!yi && yi.value === '1770' && mi.value === '6' && di.value === '23';
  })()`);
  await check('不存在的闰月给出提示', `(() => {
    const ri = document.querySelector('#view input[placeholder*="嘉靖3"]');
    if (!ri) return false;
    ri.value = '乾隆33 闰6 11';
    ri.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await checkSlow('无闰月时提示并不改公历', `(() => {
    const c = document.querySelector('#view .conv-hint');
    const yi = document.querySelector('#view input[placeholder="年"]');
    return !!c && c.textContent.includes('没有闰六月') && yi.value === '1770';
  })()`);
  await check('恢复有效纪年', `(() => {
    const ri = document.querySelector('#view input[placeholder*="嘉靖3"]');
    if (!ri) return false;
    ri.value = '乾隆35 闰5 1';
    ri.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await new Promise(r => setTimeout(r, 500));
  await checkSlow('详情显示同时期纪年', `(() => {
    const c = document.querySelector('#view .conv-hint');
    return !!c && c.textContent.includes('同时期纪年') && c.textContent.includes('中国') && !c.textContent.includes('日本') && !c.textContent.includes('琉球');
  })()`);
  /* ---- 输入公历 → 自动显示农历（本次新增）---- */
  await check('纪年支持公历(1768-6-11)', `(() => {
    const ri = document.querySelector('#view input[placeholder*="1768-6-11"]');
    if (!ri) return false;
    ri.value = '1768-6-11';
    ri.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await checkSlow('公历换算提示显示农历', `(() => {
    const c = document.querySelector('#view .conv-hint');
    const yi = document.querySelector('#view input[placeholder="年"]');
    const mi = document.querySelector('#view input[placeholder="月"]');
    const di = document.querySelector('#view input[placeholder="日"]');
    return !!c && !!yi && c.textContent.includes('乾隆33年四月二十七（农历）') &&
      yi.value === '1768' && mi.value === '6' && di.value === '11';
  })()`);
  await checkSlow('公历三格下方显示农历行', `(() => {
    const l = document.querySelector('#view .lunar-line');
    return !!l && l.textContent.includes('农历：乾隆33年四月二十七');
  })()`);
  await check('不存在的公历日期给出提示', `(() => {
    const ri = document.querySelector('#view input[placeholder*="1768-6-11"]');
    if (!ri) return false;
    ri.value = '1768-2-30';
    ri.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await checkSlow('公历日期不存在时提示', `(() => {
    const c = document.querySelector('#view .conv-hint');
    return !!c && c.textContent.includes('不存在') && c.textContent.includes('2 月 30 日');
  })()`);
  await check('纪年支持公元前(前140)', `(() => {
    const ri = document.querySelector('#view input[placeholder*="嘉靖3"]');
    if (!ri) return false;
    ri.value = '前140';
    ri.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await new Promise(r => setTimeout(r, 500));
  await checkSlow('公元前换算填入负年份', `(() => {
    const yi = document.querySelector('#view input[placeholder="年"]');
    const mi = document.querySelector('#view input[placeholder="月"]');
    const c = document.querySelector('#view .conv-hint');
    return !!yi && yi.value === '-140' && mi.value === '' && !!c && c.textContent.includes('公元前 140');
  })()`);

  /* ---- 所见即所得高亮：编辑区直接着色，不显示 == == / {类型} ---- */
  await check('高亮按钮含地名', `!!Array.from(document.querySelectorAll('#view .hl-btn')).find(b => b.textContent === '地名')`);
  await win.webContents.executeJavaScript(`(() => {
    const ed = views.detail.bodyEditor;
    ed.setValue('宿遷縣一百二十里至紅花埠');
    ed.select(0, 3);
    Array.from(document.querySelectorAll('#view .hl-btn')).find(b => b.textContent === '地名').click();
    return true;
  })()`).catch(() => {});
  await check('选区已插入地名高亮(存储为 md)', `views.detail.bodyEditor.getValue().indexOf('==宿遷縣{地名}==') === 0`);
  await check('编辑区直接显示彩色高亮', `(() => {
    const m = document.querySelector('#view .rich-editor mark.hl-地名');
    return !!m && m.textContent === '宿遷縣' && getComputedStyle(m).backgroundColor === 'rgb(230, 217, 251)';
  })()`);
  await check('编辑区不显示高亮标记字符', `(() => {
    const t = document.querySelector('#view .rich-editor').textContent;
    return t.indexOf('==') < 0 && t.indexOf('{地名}') < 0;
  })()`);
  await win.webContents.executeJavaScript(`(() => {
    const ed = views.detail.bodyEditor;
    ed.select(0, 3);
    Array.from(document.querySelectorAll('#view .hl-btn')).find(b => b.textContent === '人物').click();
    return true;
  })()`).catch(() => {});
  await check('高亮可在编辑区直接换色', `(() => {
    const v = views.detail.bodyEditor.getValue();
    const m = document.querySelector('#view .rich-editor mark.hl-人物');
    return v.indexOf('==宿遷縣{人物}==') === 0 && !!m && getComputedStyle(m).backgroundColor === 'rgb(213, 240, 210)';
  })()`);
  await win.webContents.executeJavaScript(`(() => {
    const ed = views.detail.bodyEditor;
    const pick = k => Array.from(document.querySelectorAll('#view .hl-btn')).find(b => b.textContent === k).click();
    ed.select(0, 3); pick('地名');
    ed.select(0, 3); pick('制度');
    ed.select(0, 3); pick('人物');
    return true;
  })()`).catch(() => {});
  await check('反复换色不产生空白色块', `(() => {
    const ed = document.querySelector('#view .rich-editor');
    const marks = Array.from(ed.querySelectorAll('mark'));
    return marks.length === 1 && marks[0].textContent === '宿遷縣' &&
      views.detail.bodyEditor.getValue() === '==宿遷縣{人物}==一百二十里至紅花埠';
  })()`);
  /* ---- 跨行高亮（OCR 正文常带硬换行，选中多行也必须能加高亮）---- */
  await win.webContents.executeJavaScript(`(() => {
    const ed = views.detail.bodyEditor;
    ed.setValue('宿遷縣\\n一百二十里至紅花埠\\n又八十里至郯城縣\\n\\n第二段：徐州驛');
    ed.select(0, ed.getValue().indexOf('郯城縣') + 3);       // 选中前三行（含换行）
    Array.from(document.querySelectorAll('#view .hl-btn')).find(b => b.textContent === '地名').click();
    return true;
  })()`).catch(() => {});
  await check('跨行选区可插入高亮标记', `(() => {
    const v = views.detail.bodyEditor.getValue();
    return v.indexOf('==宿遷縣\\n一百二十里至紅花埠\\n又八十里至郯城縣{地名}==') >= 0;
  })()`);
  await check('跨行高亮在编辑区保持整段着色', `(() => {
    const m = Array.from(document.querySelectorAll('#view .rich-editor mark.hl-地名')).find(x => x.textContent.indexOf('郯城縣') >= 0);
    if (!m) return false;
    if (m.textContent.indexOf('一百二十里至紅花埠') < 0) return false;
    if (m.textContent.indexOf('\\n') < 0) return false;      // 标记内部保留换行
    return getComputedStyle(m).backgroundColor === 'rgb(230, 217, 251)';
  })()`);
  await win.webContents.executeJavaScript(`(() => {
    const ed = views.detail.bodyEditor;
    const end = ed.el.textContent.indexOf('郯城縣') + 3;
    ed.select(0, end);                                       // 选中整段跨行高亮
    Array.from(document.querySelectorAll('#view .hl-btn')).find(b => b.textContent === '清除').click();
    return true;
  })()`).catch(() => {});
  await check('跨行高亮可一键清除', `(() => {
    const v = views.detail.bodyEditor.getValue();
    return v.indexOf('{地名}') < 0 && v.indexOf('一百二十里至紅花埠') >= 0;
  })()`);
  // 换行 / 段落实时显示（不再有独立的“预览”态）
  await win.webContents.executeJavaScript(`(() => {
    views.detail.bodyEditor.setValue('第 1 行\\n第二行内容\\n\\n新段落一行');
    return true;
  })()`).catch(() => {});
  await check('正文换行实时显示(无需预览)', `(() => {
    const el = document.querySelector('#view .rich-editor');
    const cs = getComputedStyle(el);
    if (!el || el.textContent.indexOf('第二行内容') < 0) return false;
    if (el.textContent.indexOf('\\n') < 0) return false;
    const lh = parseFloat(cs.lineHeight) / parseFloat(cs.fontSize);
    return cs.whiteSpace === 'pre-wrap' && lh <= 2.1;
  })()`);
  await check('正文可放大缩小(所见即所得同步)', `(() => {
    const ed = document.querySelector('#view .rich-editor');
    const b = Array.from(document.querySelectorAll('#view button')).find(x => x.textContent === 'A＋');
    const m = Array.from(document.querySelectorAll('#view button')).find(x => x.textContent === 'A−');
    const lbl = document.querySelector('#view .body-font-lbl');
    if (!ed || !b || !m || !lbl) return false;
    const before = parseFloat(getComputedStyle(ed).fontSize);
    b.click();
    const up = parseFloat(getComputedStyle(ed).fontSize);
    m.click();
    const down = parseFloat(getComputedStyle(ed).fontSize);
    return up === before + 1 && down === before && lbl.textContent === down + ' px';
  })()`);
  await check('字号可复位', `(() => {
    const ed = document.querySelector('#view .rich-editor');
    const inc = Array.from(document.querySelectorAll('#view button')).find(x => x.textContent === 'A＋');
    const reset = Array.from(document.querySelectorAll('#view button')).find(x => x.textContent === '复位');
    if (!ed || !inc || !reset) return false;
    const before = parseFloat(getComputedStyle(ed).fontSize);
    inc.click(); inc.click();
    const bumped = parseFloat(getComputedStyle(ed).fontSize);
    reset.click();
    const back = parseFloat(getComputedStyle(ed).fontSize);
    return bumped === before + 2 && back === before;
  })()`);
  await check('字号已持久化到设置', `window.bridge.invoke('settings:get', {}).then(r => r.ok && Number(r.data.bodyFontPx) === parseFloat(document.querySelector('#view .rich-editor').style.fontSize))`);

  /* ---- 摘录卡片（真实按钮路径，防弹窗构造时报错）---- */
  await win.webContents.executeJavaScript(`(() => {
    const ed = views.detail.bodyEditor;
    ed.setValue('宿遷縣一百二十里至紅花埠');
    ed.select(0, 4);
    const b = Array.from(document.querySelectorAll('#view button')).find(x => x.textContent === '摘录卡片');
    if (b) b.click();
    return !!b;
  })()`).catch(() => {});
  await check('摘录卡片按钮弹出建卡窗', `!!Array.from(document.querySelectorAll('.modal')).find(m => m.textContent.includes('新建名词索引卡片'))`);
  await check('建卡写入名词索引', `(() => {
    const m = Array.from(document.querySelectorAll('.modal')).find(x => x.textContent.includes('新建名词索引卡片'));
    if (!m) return false;
    const b = Array.from(m.querySelectorAll('button')).find(x => x.textContent === '建卡');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  await wait(500);
  await check('建卡后卡片入库且弹窗关闭', `(async () => {
    const r = await window.bridge.invoke('cards:list', {});
    const still = !!Array.from(document.querySelectorAll('.modal')).find(x => x.textContent.includes('新建名词索引卡片'));
    return r.ok && r.data.length >= 1 && !still;
  })()`);
  await win.webContents.executeJavaScript(`(async () => {
    const r = await window.bridge.invoke('cards:list', {});
    for (const c of r.data) await window.bridge.invoke('cards:delete', c.id);
    return true;
  })()`).catch(() => {});

  /* ---- 图片附件全链路 ---- */
  await check('附件区渲染', `!!document.querySelector('#view .att-box') && !!document.querySelector('#view .att-paste')`);
  // 主进程写入剪贴板测试图（新版异步 Clipboard API）
  try {
    const tpng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([tpng], { type: 'image/png' }) })]);
    checks.push('PASS  剪贴板写入测试图');
  } catch (e) { checks.push('FAIL  剪贴板写入测试图 (' + e.message + ')'); }
  const pasteBtn = `Array.from(document.querySelectorAll('#view button')).find(b => b.textContent.includes('粘贴剪贴板截图'))`;
  await check('粘贴按钮存在', `!!${pasteBtn}`);
  await win.webContents.executeJavaScript(`(${pasteBtn}).click()`).catch(() => {});
  await wait(900);
  await check('粘贴截图入库', `window.bridge.invoke('images:list', '${first}').then(r => r.ok && r.data.length === 1)`);
  const diag = await win.webContents.executeJavaScript(`new Promise(res => { const i = document.querySelector('#view .att-thumb'); if (!i) return res('NO-IMG'); const attr = i.getAttribute('src'); if (i.complete && i.naturalWidth > 0) return res('OK attr=' + attr + ' resolved=' + i.src); i.onload = () => res('LOAD-OK'); i.onerror = () => res('ERR attr=' + attr + ' resolved=' + i.src); setTimeout(() => res('TIMEOUT attr=' + attr + ' resolved=' + i.src), 3000); })`).catch(e => 'THROW ' + e.message);
  checks.push((diag === 'OK' || diag.startsWith('OK ') || diag === 'LOAD-OK') ? 'PASS  缩略图加载(attachment协议+CSP)' : `FAIL  缩略图加载(attachment协议+CSP) => ${diag}`);
  await check('点击缩略图开预览', `!!(document.querySelector('#view .att-thumb') && (document.querySelector('#view .att-thumb').click(), document.querySelector('.iv-mask .iv-img')) )`);
  await check('预览缩放(放大按钮)', `(() => { const b = Array.from(document.querySelectorAll('.iv-btn')).find(x => x.textContent === '＋'); if (!b) return false; b.click(); return /scale\\(1\\./.test(document.querySelector('.iv-img').style.transform); })()`);
  await check('预览关闭(Esc)', `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), !document.querySelector('.iv-mask')`);
  // 取真实文件名后删除，验证清理链路
  const attFile = await win.webContents.executeJavaScript(`window.bridge.invoke('images:list', '${first}').then(r => r.ok && r.data.length ? r.data[0].filename : '')`);
  await check('删除附件', attFile
    ? `window.bridge.invoke('images:delete', { sourceId: '${first}', filename: '${attFile}' }).then(r => r.ok && r.data.count === 0)`
    : `false`);
  const listAfter = await win.webContents.executeJavaScript(`window.bridge.invoke('images:list', '${first}').then(r => r.data.length)`);
  checks.push(listAfter === 0 ? 'PASS  附件清理完成' : `FAIL  附件清理完成 (剩 ${listAfter})`);
  /* ---- OCR：PDF 导入 + 精校对读 ---- */
  let ocrPdfPath = '';
  try {
    const bw = new BrowserWindow({ show: false });
    const html = '<!doctype html><meta charset="utf-8"><body style="font-family:SimSun,serif;font-size:32px;padding:40px">' +
      '<div>乾隆三十三年六月十一日</div><div>琉球国中山王尚穆咨</div><div>福建巡抚衙门档案为申报事</div></body>';
    await bw.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    await wait(500);
    const pdfBuf = await bw.webContents.printToPDF({ pageSize: 'A4' });
    ocrPdfPath = path.join(os.tmpdir(), 'hist-ocr-smoke.pdf');
    fs.writeFileSync(ocrPdfPath, pdfBuf);
    bw.destroy();
    checks.push('PASS  生成测试 PDF');
  } catch (e) { checks.push('FAIL  生成测试 PDF (' + e.message + ')'); }

  if (ocrPdfPath) {
    const createdIds = await win.webContents.executeJavaScript(
      `OcrImport.runPaths(${JSON.stringify([ocrPdfPath])}).then(r => (r || []).map(x => x.id))`
    ).catch(e => { checks.push('FAIL  OCR 导入流程 (' + e.message + ')'); return []; });
    await checkSlow('OCR 导入后进入精校界面', `!!document.querySelector('#view .proof-wrap')`);
    const ocrErr = await win.webContents.executeJavaScript(`window.__ocrError || (window.__errors || []).join(' | ') || ''`).catch(() => '');
    if (ocrErr) checks.push('INFO OCR 错误：' + ocrErr.split('\n')[0]);
    await checkSlow('精校：左侧 PDF 页已渲染', `!!document.querySelector('#view .proof-left canvas')`);
    await checkSlow('精校：右侧识别出 3 行', `document.querySelectorAll('#view .proof-line').length >= 3`);
    await checkSlow('精校：识别文字正确', `(() => { const t = document.querySelector('#view .proof-lines'); return !!t && t.textContent.includes('乾隆三十三年六月') && t.textContent.includes('琉球国中山王尚穆咨'); })()`);
    await check('精校：左侧带识别框', `document.querySelectorAll('#view .ocr-box').length >= 3`);
    await check('精校：编号标签半透明不挡字', `(() => {
      const el = document.querySelector('#view .ocr-box-no');
      if (!el) return false;
      const m = /rgba?\\(([^)]+)\\)/.exec(getComputedStyle(el).backgroundColor);
      if (!m) return false;
      const p = m[1].split(',').map(x => x.trim());
      const a = p.length >= 4 ? Number(p[3]) : 1;
      return a > 0 && a <= 0.6;
    })()`);
    await check('精校：点框联动右侧行', `(() => {
      const box = document.querySelector('#view .ocr-box');
      if (!box) return false;
      box.click();
      const line = document.querySelector('#view .proof-line.active');
      const activeBox = document.querySelector('#view .ocr-box.active');
      return !!line && !!activeBox;
    })()`);
    await check('精校：点行联动左侧框', `(() => {
      const line = document.querySelectorAll('#view .proof-line')[1];
      if (!line) return false;
      const t = line.querySelector('.pl-text');
      if (!t) return false;
      t.click();
      const act = document.querySelector('#view .ocr-box.active');
      return !!act;
    })()`);
    await check('精校：页码同步', `(() => { const n = document.querySelector('#view .proof-pageno'); return !!n && n.textContent.includes('1 / 1'); })()`);
    await check('精校：提供上下栏排版', `Array.from(document.querySelectorAll('#view .proof-tools select option')).some(o => o.textContent.includes('上下栏'))`);
    await check('精校：切换到上下栏不报错', `(() => {
      const s = document.querySelector('#view .proof-tools select');
      if (!s) return false;
      s.value = 'bands';
      s.dispatchEvent(new Event('change', { bubbles: true }));
      return s.value === 'bands' && document.querySelectorAll('#view .proof-line').length >= 3;
    })()`);
    const mergeBefore = await win.webContents.executeJavaScript(`(() => {
      const b = document.querySelector('#view .ocr-box');
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return { count: document.querySelectorAll('#view .ocr-box').length, area: r.width * r.height };
    })()`).catch(() => null);
    await wait(400);
    await win.webContents.executeJavaScript(`(() => {
      const btn = Array.from(document.querySelectorAll('#view .proof-line .pl-btn')).find(x => x.title === '与下一行合并');
      if (!btn) return false;
      btn.click();
      return true;
    })()`).catch(() => {});
    await wait(500);
    const mergeAfter = await win.webContents.executeJavaScript(`(() => {
      const b = document.querySelector('#view .ocr-box');
      const r = b ? b.getBoundingClientRect() : null;
      return {
        count: document.querySelectorAll('#view .ocr-box').length,
        area: r ? r.width * r.height : 0,
        first: (document.querySelector('#view .proof-line .pl-text') || {}).textContent || ''
      };
    })()`).catch(() => null);
    const mergeOk = !!mergeBefore && !!mergeAfter
      && mergeAfter.count === mergeBefore.count - 1
      && mergeAfter.area > mergeBefore.area * 1.5;
    checks.push(mergeOk
      ? 'PASS  精校：合并两行时圈选框同步合并'
      : `FAIL  精校：合并两行时圈选框同步合并 (${mergeBefore ? mergeBefore.count : '?'}->${mergeAfter ? mergeAfter.count : '?'}, area ${mergeBefore ? mergeBefore.area.toFixed(0) : '?'}->${mergeAfter ? mergeAfter.area.toFixed(0) : '?'}, first=${JSON.stringify(mergeAfter && mergeAfter.first)})`);
    await win.webContents.executeJavaScript(`views.proof.save(false)`).catch(() => {});
    await wait(400);
    const bodyOk = createdIds && createdIds[0]
      ? await win.webContents.executeJavaScript(`window.bridge.invoke('ocr:get', '${createdIds[0]}').then(r => r.ok && r.data.body.includes('乾隆三十三年六月') && r.data.pages.length === 1)`)
      : false;
    checks.push(bodyOk ? 'PASS  精校保存回写正文' : 'FAIL  精校保存回写正文');
    checks.push(createdIds.length === 1 ? 'PASS  OCR 入库为一条史料' : `FAIL  OCR 入库为一条史料 (${createdIds.length})`);
    await win.webContents.executeJavaScript(`OcrImport.askOptions(${JSON.stringify([ocrPdfPath])}, 'source')`).catch(() => {});
    await wait(450);
    await check('PDF 读取方式可选（文字层 / PaddleOCR / 本地 MinerU）', `(() => {
      const s = document.querySelector('.modal select');
      if (!s) return false;
      const vals = Array.from(s.options).map(o => o.value);
      return ['auto', 'text', 'ocr'].every(v => vals.includes(v));
    })()`);
    await check('导入弹窗切换 MinerU 时显示结构化选项（若本机已部署）', `(() => {
      const s = document.querySelector('.modal select');
      if (!s) return false;
      const hasM = Array.from(s.options).some(o => o.value === 'mineru-standard');
      if (!hasM) return true;
      s.value = 'mineru-standard';
      s.dispatchEvent(new Event('change', { bubbles: true }));
      const box = document.querySelector('.modal .mineru-opt-box');
      return !!box && box.style.display !== 'none';
    })()`);
    await win.webContents.executeJavaScript(`(() => {
      const b = Array.from(document.querySelectorAll('.modal .btn')).find(x => x.textContent === '取消');
      if (b) b.click();
      return true;
    })()`).catch(() => {});

    // MinerU 精校工作台语义块验证（不依赖真实 GPU 推理，确保无 MinerU 机器也可验证精校 UI）
    const mineruUiId = await win.webContents.executeJavaScript(`(async () => {
      const prep = await window.bridge.invoke('ocr:prepare', ${JSON.stringify([ocrPdfPath])});
      if (!prep.ok || !prep.data || !prep.data.length) return '';
      const it = prep.data[0];
      const rec = await window.bridge.invoke('ocr:commit', {
        id: it.id, file: it.file, title: 'MinerU 精校测试文档', kind: 'source',
        layout: 'auto', engine: 'mineru-standard', source: 'MinerU 导入：' + it.file,
        pages: [{
          width: 595, height: 842, layout: 'auto',
          boxes: [
            { text: '## 乾隆三十三年档案', score: 1, box: [60, 60, 420, 44], blockType: 'doc_title' },
            { text: '琉球国中山王尚穆咨福建巡抚衙门。', score: 1, box: [60, 120, 460, 60], blockType: 'text' },
            { text: '**表 1 册封记**\\n| 朝代 | 年份 |\\n| --- | --- |\\n| 清 | 1768 |', score: 1, box: [60, 200, 460, 120], blockType: 'table' },
            { text: '① 参见《清高宗实录》。', score: 1, box: [60, 720, 460, 40], blockType: 'page_footnote' }
          ]
        }]
      });
      return rec.ok ? rec.data.id : '';
    })()`).catch(() => '');
    checks.push(mineruUiId ? 'PASS  MinerU 精校测试文档入库' : 'FAIL  MinerU 精校测试文档入库');
    if (mineruUiId) {
      await nav('#/proof/' + mineruUiId, 800);
      await checkSlow('MinerU 精校：显示引擎标题与版面分块徽标', `(() => {
        const t = document.querySelector('#view .proof-title');
        return !!t && t.textContent.includes('MinerU') && !!t.querySelector('.mineru-tag');
      })()`);
      await check('MinerU 精校：右侧显示语义块标签（标题/正文/表格/脚注）', `(() => {
        const labels = Array.from(document.querySelectorAll('#view .pl-type')).map(x => x.textContent);
        return ['标题', '正文', '表格', '脚注'].every(l => labels.includes(l));
      })()`);
      await check('MinerU 精校：点框联动右侧块并保留 blockType 保存', `(async () => {
        const box = document.querySelectorAll('#view .ocr-box')[2];
        if (!box) return false;
        box.click();
        const actLine = document.querySelector('#view .proof-line.active .pl-type');
        if (!actLine || actLine.textContent !== '表格') return false;
        views.proof.markDirty();
        await views.proof.save(true);
        const r = await window.bridge.invoke('ocr:get', '${mineruUiId}');
        return r.ok && r.data.pages[0].boxes[2].blockType === 'table' && r.data.body.includes('| 清 | 1768 |');
      })()`);
      await win.webContents.executeJavaScript(`window.bridge.invoke('sources:delete', ['${mineruUiId}'])`).catch(() => {});
    }
    const textId = await win.webContents.executeJavaScript(
      `OcrImport.runPaths(${JSON.stringify([ocrPdfPath])}, 'source', { pdfMode: 'text' }).then(r => (r || []).map(x => x.id)[0] || '')`
    ).catch(() => '');
    await wait(600);
    const textModeOk = textId ? await win.webContents.executeJavaScript(
      `window.bridge.invoke('ocr:get', '${textId}').then(r => r.ok && r.data.pages.length === 1 && r.data.pages[0].text.includes('乾隆三十三年'))`
    ).catch(() => false) : false;
    checks.push(textModeOk ? 'PASS  仅文字层导入可用' : 'FAIL  仅文字层导入可用');
    if (textId) await win.webContents.executeJavaScript(`window.bridge.invoke('sources:delete', ['${textId}'])`).catch(() => {});
  }

  /* ---- OCR：图片导入（跨源图片导出 canvas 不能被污染）---- */
  let imgFixture = path.join(__dirname, 'scripts', 'fixtures', 'sample-text.png');
  if (!fs.existsSync(imgFixture)) {
    // 打包版不带 scripts/fixtures，就地生成一张中文样张
    try {
      const bw2 = new BrowserWindow({ show: false, width: 1000, height: 300 });
      const html2 = '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#fff;font-family:SimSun,serif;font-size:44px;padding:28px">' +
        '<div>乾隆三十三年六月十一日</div><div>琉球国中山王尚穆咨</div></body>';
      await bw2.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html2));
      await wait(500);
      const shot = await bw2.webContents.capturePage();
      imgFixture = path.join(os.tmpdir(), 'hist-ocr-smoke.png');
      fs.writeFileSync(imgFixture, shot.toPNG());
      bw2.destroy();
    } catch (e) { checks.push('FAIL  生成测试图片 (' + e.message + ')'); }
  }
  if (imgFixture && fs.existsSync(imgFixture)) {
    const imgIds = await win.webContents.executeJavaScript(
      `OcrImport.runPaths(${JSON.stringify([imgFixture])}).then(r => (r || []).map(x => x.id))`
    ).catch(e => { checks.push('FAIL  图像导入流程 (' + e.message + ')'); return []; });
    await checkSlow('图像导入后进入精校', `!!document.querySelector('#view .proof-wrap')`);
    await checkSlow('图像导入：左侧显示原图', `!!document.querySelector('#view .proof-left img.proof-media')`);
    await checkSlow('图像导入：识别出文字', `(() => { const t = document.querySelector('#view .proof-lines'); return !!t && t.textContent.includes('乾隆三十三年'); })()`);
    checks.push(imgIds.length === 1 ? 'PASS  图像入库为一条史料' : `FAIL  图像入库为一条史料 (${imgIds.length})`);
  }

  /* ---- 论据库：手动录入 + 子论据 + OCR 导入 ---- */
  await check('论据库入口存在', `!!document.querySelector('#nav a[data-route="evidence"]')`);
  await nav('#/evidence', 800);
  await check('论据库视图', `document.querySelector('#view').textContent.includes('论据库')`);

  /* ---- 论据库：已移除知网 HTML 导入 ---- */
  await check('论据库不含知网 HTML 导入入口', `!Array.from(document.querySelectorAll('#view button')).some(x => x.textContent.includes('知网'))`);
  await check('知网 HTML IPC 通道已移除', `window.bridge.invoke('html:parse', {}).then(() => false, () => true)`);

  /* ---- 史料正文：表格 / 图片预览 ---- */
  const smokeGif = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
  const smokeMdBody = `| A | B |\n| --- | --- |\n| 1 | 2 |\n\n![测试图](${smokeGif})`;
  const smokePrevId = await win.webContents.executeJavaScript(
    `window.bridge.invoke('sources:save', { title: '表格图片预览测试', source: '测试出处', body: ${JSON.stringify(smokeMdBody)} }).then(r => r.ok ? r.data.id : '')`
  ).catch(() => '');
  checks.push(smokePrevId ? 'PASS  创建表格图片预览史料' : 'FAIL  创建表格图片预览史料');
  if (smokePrevId) {
    await nav('#/source/' + smokePrevId, 1000);
    await check('史料正文默认预览表格与图片', `!!document.querySelector('#view .body-preview .md-table') && !!document.querySelector('#view .body-preview .md-img')`);
    await check('史料预览表格内容正确', `(() => {
      const t = document.querySelector('#view .body-preview .md-table');
      return !!t && t.textContent.includes('A') && t.querySelectorAll('tbody tr').length === 1;
    })()`);
    await check('预览图片可点击放大', `(() => {
      const img = document.querySelector('#view .body-preview .md-img');
      if (!img) return false;
      img.click();
      const ok = !!document.querySelector('.iv-mask .iv-img');
      const mask = document.querySelector('.iv-mask');
      if (mask) mask.click();
      return ok;
    })()`);
    await win.webContents.executeJavaScript(`window.bridge.invoke('sources:delete', ['${smokePrevId}'])`).catch(() => {});
  }
  await nav('#/evidence', 700);

  /* ---- 古籍库（自由选择语料文件夹） ---- */
  const smokeCorpusRoot = path.join(os.tmpdir(), 'hist-corpus-smoke-' + Date.now());
  fs.mkdirSync(path.join(smokeCorpusRoot, '地理'), { recursive: true });
  fs.writeFileSync(path.join(smokeCorpusRoot, '地理', '琉球志.txt'),
    '琉球志\n清 张三撰\n\n琉球国在东南海中，海防甚重。册封之礼，五年一贡。\n'.repeat(30), 'utf8');
  const corpusImport = await win.webContents.executeJavaScript(
    `window.bridge.invoke('corpus:import', { root: ${JSON.stringify(smokeCorpusRoot)} }).then(r => r.ok ? r.data : null)`
  ).catch(() => null);
  checks.push(corpusImport && corpusImport.books === 1 && corpusImport.sourceRoot === smokeCorpusRoot
    && (corpusImport.categories || []).some(c => c.name === '地理')
    ? 'PASS  古籍库导入书目（一级子目录作为分类）'
    : `FAIL  古籍库导入书目 (${JSON.stringify(corpusImport)})`);
  const corpusIndex = await win.webContents.executeJavaScript(
    `window.bridge.invoke('corpus:index', {}).then(r => r.ok ? r.data : null)`
  ).catch(() => null);
  checks.push(corpusIndex && corpusIndex.indexed === 1
    ? 'PASS  古籍库建立全文索引'
    : `FAIL  古籍库建立全文索引 (${JSON.stringify(corpusIndex)})`);
  const corpusSearch = await win.webContents.executeJavaScript(
    `window.bridge.invoke('corpus:search', { keyword: '琉球' }).then(r => r.ok ? r.data : null)`
  ).catch(() => null);
  checks.push(corpusSearch && corpusSearch.total === 1 && corpusSearch.fullText &&
    corpusSearch.books[0].snippets.some(s => s.text.includes('琉球'))
    ? 'PASS  古籍库全文检索命中'
    : `FAIL  古籍库全文检索命中 (${JSON.stringify(corpusSearch)})`);
  const corpusBookId = corpusSearch && corpusSearch.books[0] ? corpusSearch.books[0].id : '';
  if (corpusBookId) {
    await nav('#/corpus', 900);
    await check('古籍库页面渲染书目', `!!document.querySelector('#view .corpus-book')`);
    await check('古籍库不再出现史藏/殆知阁字样', `(() => {
      const t = document.querySelector('#view').textContent;
      return !t.includes('史藏') && !t.includes('殆知阁');
    })()`);
    await check('古籍库页面检索', `(() => {
      const i = document.querySelector('#view input[type=search]');
      if (!i) return false;
      i.value = '琉球';
      i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      return true;
    })()`);
    await wait(900);
    await check('古籍库检索结果高亮', `!!document.querySelector('#view .corpus-snippet mark')`);
    await nav('#/corpus/' + corpusBookId, 1000);
    await check('古籍库阅读器显示正文', `(() => {
      const t = document.querySelector('#view .corpus-text');
      return !!t && t.textContent.includes('琉球国在东南海中') && t.textContent.includes('海防甚重');
    })()`);
    await check('古籍库阅读器提供摘录按钮', `Array.from(document.querySelectorAll('#view button')).some(b => b.textContent.includes('摘录选中文字'))`);

    // 古籍库右键「添加为史料」应带书名出处
    win.webContents.send('ui:contextAction', { action: 'add-source', text: '琉球国在东南海中，海防甚重。' });
    await wait(900);
    const corpusCtx = await win.webContents.executeJavaScript(
      `window.bridge.invoke('sources:query', { keyword: '琉球国在东南海中' }).then(r => (r.ok && r.data[0]) ? { id: r.data[0].id, source: r.data[0].source } : null)`
    ).catch(() => null);
    checks.push(corpusCtx && String(corpusCtx.source || '').includes('琉球志')
      ? 'PASS  古籍库右键摘录带书名出处'
      : `FAIL  古籍库右键摘录带书名出处 (${JSON.stringify(corpusCtx)})`);
    if (corpusCtx && corpusCtx.id) {
      await win.webContents.executeJavaScript(`window.bridge.invoke('sources:delete', ['${corpusCtx.id}'])`).catch(() => {});
    }

    // 更换语料文件夹：旧索引清空，不混入新库
    const smokeCorpusRoot2 = path.join(os.tmpdir(), 'hist-corpus-smoke2-' + Date.now());
    fs.mkdirSync(path.join(smokeCorpusRoot2, '子部'), { recursive: true });
    fs.writeFileSync(path.join(smokeCorpusRoot2, '子部', '山海经.txt'),
      '山海经\n\n南山经之首曰鹊山，其首曰招摇之山，临于西海之上。\n'.repeat(20), 'utf8');
    const corpusSwitch = await win.webContents.executeJavaScript(
      `window.bridge.invoke('corpus:import', { root: ${JSON.stringify(smokeCorpusRoot2)} }).then(r => r.ok ? r.data : null)`
    ).catch(() => null);
    checks.push(corpusSwitch && corpusSwitch.books === 1 && corpusSwitch.sourceRoot === smokeCorpusRoot2
      && (corpusSwitch.categories || []).some(c => c.name === '子部')
      ? 'PASS  更换语料文件夹后旧索引不混用'
      : `FAIL  更换语料文件夹后旧索引不混用 (${JSON.stringify(corpusSwitch)})`);

    // 管理文件夹：列出目录 → 删除整目录书目 → 重新导入可正常收录并检索
    await nav('#/corpus', 900);
    await win.webContents.executeJavaScript(`(() => {
      const b = Array.from(document.querySelectorAll('#view button')).find(x => x.textContent === '管理文件夹');
      if (b) b.click();
      return !!b;
    })()`).catch(() => {});
    await wait(400);
    await check('管理文件夹列出目录与数量', `(() => {
      const m = document.querySelector('.modal .folder-list');
      return !!m && m.textContent.includes('子部') && m.textContent.includes('1 本')
        && Array.from(m.querySelectorAll('button')).some(b => b.textContent.includes('删除整个文件夹'));
    })()`);
    await win.webContents.executeJavaScript(`(() => {
      const b = Array.from(document.querySelectorAll('.modal button')).find(x => x.textContent === '关闭');
      if (b) b.click();
      return true;
    })()`).catch(() => {});

    const corpusFolders = await win.webContents.executeJavaScript(
      `window.bridge.invoke('corpus:folders').then(r => r.ok ? r.data : null)`
    ).catch(() => null);
    checks.push(corpusFolders && corpusFolders.some(f => f.path === '子部' && f.count === 1)
      ? 'PASS  古籍库目录统计'
      : `FAIL  古籍库目录统计 (${JSON.stringify(corpusFolders)})`);
    const folderDel = await win.webContents.executeJavaScript(
      `window.bridge.invoke('corpus:deleteFolder', { path: '子部' }).then(r => r.ok ? r.data : null)`
    ).catch(() => null);
    const folderSearch = await win.webContents.executeJavaScript(
      `window.bridge.invoke('corpus:search', { keyword: '山海' }).then(r => r.ok ? r.data : null)`
    ).catch(() => null);
    checks.push(folderDel && folderDel.books === 0 && folderSearch && folderSearch.books.length === 0
      ? 'PASS  删除文件夹后书目与检索消失'
      : `FAIL  删除文件夹后书目与检索消失 (${JSON.stringify({ folderDel, hits: folderSearch && folderSearch.books.length })})`);
    const folderReimport = await win.webContents.executeJavaScript(
      `window.bridge.invoke('corpus:import', { root: ${JSON.stringify(smokeCorpusRoot2)} }).then(r => r.ok ? r.data : null)`
    ).catch(() => null);
    checks.push(folderReimport && folderReimport.books === 1
      ? 'PASS  删除后重新导入可正常收录'
      : `FAIL  删除后重新导入可正常收录 (${JSON.stringify(folderReimport)})`);
    await win.webContents.executeJavaScript(`window.bridge.invoke('corpus:index', {})`).catch(() => {});
    const folderReimportSearch = await win.webContents.executeJavaScript(
      `window.bridge.invoke('corpus:search', { keyword: '山海' }).then(r => r.ok ? r.data : null)`
    ).catch(() => null);
    checks.push(folderReimportSearch && folderReimportSearch.books.length >= 1 && folderReimportSearch.fullText
      ? 'PASS  重新导入后可正常检索'
      : `FAIL  重新导入后可正常检索 (${JSON.stringify({ hits: folderReimportSearch && folderReimportSearch.books.length })})`);
    try { fs.rmSync(smokeCorpusRoot2, { recursive: true, force: true }); } catch (e) {}
  }
  try { fs.rmSync(smokeCorpusRoot, { recursive: true, force: true }); } catch (e) {}
  await nav('#/evidence', 700);

  const evId = await win.webContents.executeJavaScript(`window.bridge.invoke('sources:save', {
    kind: 'evidence', title: '冒烟论据文献', docType: '论文', authors: '测试作者', year: '2024',
    venue: '《测试学报》', citePages: '1–5', body: '论据正文…', topics: ['测试专题']
  }).then(r => r.ok ? r.data.id : '')`).catch(() => '');
  await win.webContents.executeJavaScript('route()').catch(() => {});
  await wait(800);
  await check('论据列表显示文献', `Array.from(document.querySelectorAll('#view .ev-item')).some(x => x.textContent.includes('冒烟论据文献'))`);
  await nav('#/evidence/' + evId, 1000);
  await check('论据详情题录字段', `(() => {
    const inputs = Array.from(document.querySelectorAll('#view input'));
    return inputs.some(x => x.value === '测试作者') && inputs.some(x => x.value === '2024') && !!document.querySelector('#view .rich-editor');
  })()`);
  await check('论据详情提供导出 Markdown', `Array.from(document.querySelectorAll('#view button')).some(b => b.textContent.includes('导出 Markdown'))`);
  await check('论据详情含笔记页签', `Array.from(document.querySelectorAll('#view .tabs button')).some(x => x.textContent.includes('笔记'))`);
  await win.webContents.executeJavaScript(`window.bridge.invoke('evidence:saveExcerpt', { sourceId: '${evId}', text: '这是一条测试子论据。', page: 3, topics: ['测试专题'] })`).catch(() => {});
  await win.webContents.executeJavaScript('route()').catch(() => {});
  await wait(900);
  await check('子论据计数与卡片', `(() => {
    const tab = Array.from(document.querySelectorAll('#view .tabs button')).find(x => x.textContent.includes('子论据'));
    if (!tab || !tab.textContent.includes('1')) return false;
    tab.click();
    return !!document.querySelector('#view .ev-quote') && document.querySelector('#view .ev-quote').textContent.includes('测试子论据');
  })()`);

  /* ---- 论据：自动识别引用文献 ---- */
  const refDocId = await win.webContents.executeJavaScript(`window.bridge.invoke('sources:save', {
    kind: 'evidence', title: '测试参考专著', authors: '李四', year: '1990', body: ''
  }).then(r => r.ok ? r.data.id : '')`).catch(() => '');
  const autoId = await win.webContents.executeJavaScript(`window.bridge.invoke('sources:save', {
    kind: 'evidence', title: '自动识别测试论文', authors: '张三', year: '2024',
    body: '〔第 1 页〕\\n\\n张三\\n2024年 测试学报\\n关键词：中琉关系\\n\\n这是一段被硬折行拆开的文字，前半句在这里，\\n后半句接着上一行继续。\\n\\n参考文献\\n[1] 李四：《测试参考专著》，测试出版社，1990年，第12页。'
  }).then(r => r.ok ? r.data.id : '')`).catch(() => '');
  await win.webContents.executeJavaScript(`window.bridge.invoke('evidence:analyze', '${autoId}')`).catch(() => {});
  await nav('#/evidence/' + autoId, 1000);
  await check('自动识别生成引用文献标签', `(() => {
    const tab = Array.from(document.querySelectorAll('#view .tabs button')).find(x => x.textContent.includes('引用文献'));
    return !!tab && tab.textContent.includes('1');
  })()`);
  await win.webContents.executeJavaScript(`(() => {
    const tab = Array.from(document.querySelectorAll('#view .tabs button')).find(x => x.textContent.includes('引用文献'));
    if (tab) tab.click();
    return true;
  })()`).catch(() => {});
  await check('引用文献匹配到库内文献', `(() => {
    const ref = document.querySelector('#view .ev-ref');
    return !!ref && ref.textContent.includes('测试参考专著') && ref.textContent.includes('已匹配');
  })()`);
  await check('论据详情左栏滚动保持固定', `(() => {
    const c = document.querySelector('#view .ev-detail-grid > .card');
    return !!c && getComputedStyle(c).position === 'sticky';
  })()`);
  await check('关键词识别并显示', `(() => {
    const box = document.querySelector('#view .ev-analysis');
    if (!box) return false;
    const tags = Array.from(box.querySelectorAll('.tag')).map(x => x.textContent.trim());
    return tags.includes('中琉关系');
  })()`);
  await check('论据正文按段排版', `window.bridge.invoke('sources:get', '${autoId}').then(r => !!(r.ok && r.data.bodyFlow && r.data.bodyFlow.includes('前半句在这里，后半句接着上一行继续。')))`);
  await check('阅读视图隐藏已提取的参考文献', `window.bridge.invoke('sources:get', '${autoId}').then(r => !!(r.ok && r.data.bodyRead && r.data.bodyRead.includes('前半句在这里') && !r.data.bodyRead.includes('测试参考专著')))`);
  await check('论据原文默认按段阅读', `(() => {
    const tab = Array.from(document.querySelectorAll('#view .tabs button')).find(x => x.textContent.includes('文献原文'));
    if (tab) tab.click();
    const el = document.querySelector('#view .ev-read');
    return !!el && el.style.display !== 'none' && !el.textContent.includes('测试参考专著');
  })()`);

  /* ---- PDF / OCR 文献：正文不做悬停，注释只进列表 ---- */
  const plainBody = '正文引用[1]，另有一处说明①。\n\n〔第2页〕\n\n注释\n\n①这是 PDF 扫描件的说明性注释。';
  const plainId = await win.webContents.executeJavaScript(
    `window.bridge.invoke('sources:save', { kind: 'evidence', title: '引注悬停测试', body: ${JSON.stringify(plainBody)} }).then(r => r.ok ? r.data.id : '')`
  ).catch(() => '');
  if (plainId) {
    await win.webContents.executeJavaScript(`window.bridge.invoke('evidence:analyze', '${plainId}')`).catch(() => {});
    await nav('#/evidence/' + plainId, 1000);
    await check('PDF 文献正文不做悬停标记', `!document.querySelector('#view .ev-read .ref-mark')`);
    await check('PDF 文献正文编号保持原样', `(() => {
      const el = document.querySelector('#view .ev-read');
      return !!el && el.textContent.includes('[1]') && el.textContent.includes('①');
    })()`);
    await check('PDF 文献注释仍读取到列表', `(() => {
      const b = Array.from(document.querySelectorAll('#view .tabs button')).find(x => x.textContent.includes('注释 1'));
      if (!b) return false;
      b.click();
      return document.getElementById('view').textContent.includes('PDF 扫描件的说明性注释');
    })()`);
    await win.webContents.executeJavaScript(`window.bridge.invoke('sources:delete', ['${plainId}'])`).catch(() => {});
  } else {
    checks.push('FAIL  创建 PDF 注释测试文献');
  }

  /* ---- 论据：关联史料弹窗（按钮 / 已关联 / 添加 / 筛选 / 检索 / 再点取消） ---- */
  const relSrcA = await win.webContents.executeJavaScript(
    `window.bridge.invoke('sources:save', { title: '关联史料甲', source: '关联测试', categories: ['档案/奏折'], topics: ['关联测试甲'], body: '甲件史料' }).then(r => r.ok ? r.data.id : '')`
  ).catch(() => '');
  const relSrcB = await win.webContents.executeJavaScript(
    `window.bridge.invoke('sources:save', { title: '关联史料乙', source: '关联测试', categories: ['方志'], topics: ['关联测试乙'], body: '乙件史料' }).then(r => r.ok ? r.data.id : '')`
  ).catch(() => '');
  const relEv = await win.webContents.executeJavaScript(
    `window.bridge.invoke('sources:save', { kind: 'evidence', title: '关联史料弹窗测试', relatedSourceIds: [${JSON.stringify(relSrcA)}] }).then(r => r.ok ? r.data.id : '')`
  ).catch(() => '');
  if (relEv && relSrcA && relSrcB) {
    await nav('#/evidence/' + relEv, 1000);
    await check('关联史料为按钮并显示已关联数量', `Array.from(document.querySelectorAll('#view button')).some(x => x.textContent.startsWith('关联史料（1）'))`);
    await win.webContents.executeJavaScript(`(() => {
      const b = Array.from(document.querySelectorAll('#view button')).find(x => x.textContent.startsWith('关联史料（1）'));
      if (b) b.click();
      return !!b;
    })()`).catch(() => {});
    await wait(300);
    await check('关联史料弹窗显示已关联列表', `(() => {
      const m = document.querySelector('.modal .rel-src');
      return !!m && m.textContent.includes('已关联 1 条') && m.textContent.includes('关联史料甲');
    })()`);
    await win.webContents.executeJavaScript(`(() => {
      const b = Array.from(document.querySelectorAll('.modal button')).find(x => x.textContent.includes('添加史料'));
      if (b) b.click();
      return !!b;
    })()`).catch(() => {});
    await wait(300);
    await check('添加史料显示专题/分类筛选与检索', `(() => {
      const m = document.querySelector('.modal .rel-src');
      if (!m) return false;
      const sels = m.querySelectorAll('.rel-tools select');
      const inp = m.querySelector('.rel-tools input[type="text"]');
      return sels.length === 2 && !!inp
        && Array.from(sels[0].options).some(o => o.textContent === '关联测试甲')
        && Array.from(sels[1].options).some(o => o.textContent === '方志');
    })()`);
    await win.webContents.executeJavaScript(`(() => {
      const inp = document.querySelector('.modal .rel-tools input[type="text"]');
      if (!inp) return false;
      inp.value = '关联史料乙';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`).catch(() => {});
    await wait(200);
    await check('关键词检索过滤史料', `(() => {
      const list = document.querySelector('.modal .rel-picker .rel-list');
      return !!list && list.textContent.includes('关联史料乙') && !list.textContent.includes('关联史料甲');
    })()`);
    await win.webContents.executeJavaScript(`(() => {
      const row = Array.from(document.querySelectorAll('.modal .rel-picker .rel-row')).find(x => x.textContent.includes('关联史料乙'));
      if (row) row.click();
      return !!row;
    })()`).catch(() => {});
    await wait(200);
    await check('点击史料即建立关联', `(() => {
      const m = document.querySelector('.modal .rel-src');
      const row = Array.from(document.querySelectorAll('.modal .rel-picker .rel-row')).find(x => x.textContent.includes('关联史料乙'));
      return !!m && m.textContent.includes('已关联 2 条') && !!row && row.classList.contains('on');
    })()`);
    await win.webContents.executeJavaScript(`(() => {
      const row = Array.from(document.querySelectorAll('.modal .rel-picker .rel-row')).find(x => x.textContent.includes('关联史料乙'));
      if (row) row.click();
      return !!row;
    })()`).catch(() => {});
    await wait(200);
    await check('再次点击取消关联', `(() => {
      const m = document.querySelector('.modal .rel-src');
      const row = Array.from(document.querySelectorAll('.modal .rel-picker .rel-row')).find(x => x.textContent.includes('关联史料乙'));
      return !!m && m.textContent.includes('已关联 1 条') && !!row && !row.classList.contains('on');
    })()`);
    await win.webContents.executeJavaScript(`(() => {
      const inp = document.querySelector('.modal .rel-tools input[type="text"]');
      if (inp) { inp.value = ''; inp.dispatchEvent(new Event('input', { bubbles: true })); }
      const sel = document.querySelectorAll('.modal .rel-tools select')[0];
      if (sel) { sel.value = '关联测试乙'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
      return true;
    })()`).catch(() => {});
    await wait(200);
    await check('按专题筛选史料', `(() => {
      const list = document.querySelector('.modal .rel-picker .rel-list');
      return !!list && list.textContent.includes('关联史料乙') && !list.textContent.includes('关联史料甲');
    })()`);
    await win.webContents.executeJavaScript(`(() => {
      const sels = document.querySelectorAll('.modal .rel-tools select');
      if (sels[0]) { sels[0].value = ''; sels[0].dispatchEvent(new Event('change', { bubbles: true })); }
      if (sels[1]) { sels[1].value = '方志'; sels[1].dispatchEvent(new Event('change', { bubbles: true })); }
      return true;
    })()`).catch(() => {});
    await wait(200);
    await check('按分类筛选史料', `(() => {
      const list = document.querySelector('.modal .rel-picker .rel-list');
      return !!list && list.textContent.includes('关联史料乙') && !list.textContent.includes('关联史料甲');
    })()`);
    await win.webContents.executeJavaScript(`(() => {
      const b = Array.from(document.querySelectorAll('.modal button')).find(x => x.textContent === '完成');
      if (b) b.click();
      return true;
    })()`).catch(() => {});
    await wait(300);
    await check('关闭弹窗后按钮数量保持', `Array.from(document.querySelectorAll('#view button')).some(x => x.textContent.startsWith('关联史料（1）'))`);
    await win.webContents.executeJavaScript(`window.bridge.invoke('sources:delete', [${JSON.stringify([relEv, relSrcA, relSrcB])}])`).catch(() => {});
  } else {
    checks.push('FAIL  创建关联史料测试数据');
  }

  await check('右键菜单已挂载', `!!window.ContextMenu`);
  await check('禁用选中文字拖拽', `(() => {
    const el = document.querySelector('#view');
    if (!el) return false;
    const e = new Event('dragstart', { bubbles: true, cancelable: true });
    el.dispatchEvent(e);
    return e.defaultPrevented;
  })()`);
  const ctxRec = await win.webContents.executeJavaScript(
    `window.ContextMenu.addRecord('source', '右键添加测试史料正文').then(r => r ? { id: r.id, title: r.title } : null)`
  ).catch(() => null);
  checks.push(ctxRec && String(ctxRec.title || '').includes('右键添加测试史料')
    ? 'PASS  右键选中文字添加为史料'
    : `FAIL  右键选中文字添加为史料 (${JSON.stringify(ctxRec)})`);
  if (ctxRec && ctxRec.id) await win.webContents.executeJavaScript(`window.bridge.invoke('sources:delete', ['${ctxRec.id}'])`).catch(() => {});

  // 论据详情：右键改为“添加为子论据”，挂到当前文献
  if (evId) {
    await nav('#/evidence/' + evId, 900);
    const beforeEx = await win.webContents.executeJavaScript(
      `window.bridge.invoke('evidence:excerpts', '${evId}').then(r => r.ok ? r.data.length : -1)`
    ).catch(() => -1);
    win.webContents.send('ui:contextAction', { action: 'add-excerpt', text: '右键添加测试子论据' });
    await wait(800);
    const exState = await win.webContents.executeJavaScript(
      `window.bridge.invoke('evidence:excerpts', '${evId}').then(r => r.ok ? { n: r.data.length, hit: r.data.some(x => x.text.includes('右键添加测试子论据')) } : null)`
    ).catch(() => null);
    checks.push(exState && beforeEx >= 0 && exState.n === beforeEx + 1 && exState.hit
      ? 'PASS  右键选中文字添加为子论据'
      : `FAIL  右键选中文字添加为子论据 (${JSON.stringify({ beforeEx, exState })})`);
  }

  // 页签滚动记忆：在同一份史料/论据内切页签要回到原位置；离开则清空
  const scrollParas = Array.from({ length: 140 }, (_, i) => `第${i + 1}段：这是一段用于滚动测试的正文，包含琉球与海防的内容。`).join('\n\n');
  const scrollBody = scrollParas + '\n\n参考文献\n\n[1]李四.测试参考专著[M].北京:测试出版社,1990.';
  const scrollSrcId = await win.webContents.executeJavaScript(
    `window.bridge.invoke('sources:save', {
      title: '滚动记忆史料', source: '测试出处',
      body: ${JSON.stringify(scrollBody)}, note: ${JSON.stringify(scrollParas)}
    }).then(r => r.ok ? r.data.id : '')`
  ).catch(() => '');
  checks.push(scrollSrcId ? 'PASS  创建页签滚动测试史料' : 'FAIL  创建页签滚动测试史料');
  if (scrollSrcId) {
    await nav('#/source/' + scrollSrcId, 1000);
    await check('史料正文可滚动', `(() => { const ed = document.querySelector('#view .rich-editor'); return !!ed && ed.scrollHeight > ed.clientHeight; })()`);
    await win.webContents.executeJavaScript(`(() => {
      const ed = document.querySelector('#view .rich-editor');
      if (!ed) return false;
      ed.scrollTop = 300;
      const tab = Array.from(document.querySelectorAll('#view .tabs button')).find(b => b.textContent.includes('史料笔记'));
      if (tab) tab.click();
      return true;
    })()`).catch(() => {});
    await wait(350);
    await win.webContents.executeJavaScript(`(() => {
      const ta = document.querySelector('#view textarea');
      if (ta) ta.scrollTop = 120;
      const tab = Array.from(document.querySelectorAll('#view .tabs button')).find(b => b.textContent.includes('史料原文'));
      if (tab) tab.click();
      return true;
    })()`).catch(() => {});
    await wait(350);
    await check('史料页签返回原文恢复滚动位置', `(() => {
      const ed = document.querySelector('#view .rich-editor');
      return !!ed && ed.scrollTop >= 280 && ed.scrollTop <= 320;
    })()`);
    await nav('#/library', 700);
    await nav('#/source/' + scrollSrcId, 1000);
    await check('重新打开史料从顶部开始', `(() => {
      const ed = document.querySelector('#view .rich-editor');
      return !!ed && ed.scrollTop === 0 && document.getElementById('view').scrollTop === 0;
    })()`);
    await win.webContents.executeJavaScript(`window.bridge.invoke('sources:delete', ['${scrollSrcId}'])`).catch(() => {});
  }

  const scrollEvId = await win.webContents.executeJavaScript(
    `window.bridge.invoke('sources:save', { kind: 'evidence', title: '滚动记忆论据', body: ${JSON.stringify(scrollBody)} }).then(r => r.ok ? r.data.id : '')`
  ).catch(() => '');
  checks.push(scrollEvId ? 'PASS  创建页签滚动测试论据' : 'FAIL  创建页签滚动测试论据');
  if (scrollEvId) {
    await nav('#/evidence/' + scrollEvId, 1000);
    await check('论据阅读视图可滚动', `(() => { const r = document.querySelector('#view .ev-read'); return !!r && r.scrollHeight > r.clientHeight; })()`);
    await win.webContents.executeJavaScript(`(() => {
      const r = document.querySelector('#view .ev-read');
      if (!r) return false;
      r.scrollTop = 260;
      const tab = Array.from(document.querySelectorAll('#view .tabs button')).find(b => b.textContent.includes('子论据'));
      if (tab) tab.click();
      return true;
    })()`).catch(() => {});
    await wait(350);
    await win.webContents.executeJavaScript(`(() => {
      document.getElementById('view').scrollTop = 80;
      const tab = Array.from(document.querySelectorAll('#view .tabs button')).find(b => b.textContent.includes('文献原文'));
      if (tab) tab.click();
      return true;
    })()`).catch(() => {});
    await wait(350);
    await check('论据页签返回原文恢复滚动位置', `(() => {
      const r = document.querySelector('#view .ev-read');
      return !!r && r.scrollTop >= 240 && r.scrollTop <= 280;
    })()`);
    await nav('#/evidence', 700);
    await nav('#/evidence/' + scrollEvId, 1000);
    await check('重新打开论据从顶部开始', `(() => {
      const r = document.querySelector('#view .ev-read');
      return !!r && r.scrollTop === 0 && document.getElementById('view').scrollTop === 0;
    })()`);
    await win.webContents.executeJavaScript(`window.bridge.invoke('sources:delete', ['${scrollEvId}'])`).catch(() => {});
  }

  if (ocrPdfPath) {
    const evOcrIds = await win.webContents.executeJavaScript(
      `OcrImport.runPaths(${JSON.stringify([ocrPdfPath])}, 'evidence').then(r => (r || []).map(x => x.id))`
    ).catch(() => []);
    await checkSlow('OCR 导入生成论据文献', `location.hash.startsWith('#/evidence/') && !!document.querySelector('#view .detail-grid')`);
    checks.push(evOcrIds.length === 1 ? 'PASS  OCR 论据入库为一条文献' : `FAIL  OCR 论据入库为一条文献 (${evOcrIds.length})`);
    if (evOcrIds[0]) {
      await win.webContents.executeJavaScript(`(() => {
        const b = Array.from(document.querySelectorAll('#view button')).find(x => x.textContent === '精校原文');
        if (b) b.click();
        return true;
      })()`).catch(() => {});
      await checkSlow('从论据进入精校', `!!document.querySelector('#view .proof-wrap')`);
      await win.webContents.executeJavaScript(`(() => {
        const b = Array.from(document.querySelectorAll('#view .proof-line .pl-btn')).find(x => x.textContent === '摘');
        if (b) b.click();
        return true;
      })()`).catch(() => {});
      await wait(500);
      const evCount = await win.webContents.executeJavaScript(`window.bridge.invoke('evidence:excerpts', '${evOcrIds[0]}').then(r => r.ok ? r.data.length : -1)`);
      checks.push(evCount === 1 ? 'PASS  精校逐行摘录为子论据' : `FAIL  精校逐行摘录为子论据 (${evCount})`);
      await win.webContents.executeJavaScript(`(() => {
        const b = Array.from(document.querySelectorAll('#view button')).find(x => x.textContent === '完成精校');
        if (b) b.click();
        return true;
      })()`).catch(() => {});
      await checkSlow('完成精校返回论据详情', `location.hash.startsWith('#/evidence/') && !!document.querySelector('#view .ev-detail-grid')`);
      const evKind = await win.webContents.executeJavaScript(`window.bridge.invoke('sources:get', '${evOcrIds[0]}').then(r => r.ok ? r.data.kind : '')`).catch(() => '');
      checks.push(evKind === 'evidence' ? 'PASS  精校后仍为论据文献（不是史料）' : `FAIL  精校后仍为论据文献（kind=${evKind}）`);
    }
  }

  /* ---- 体验优化专项自检 ---- */
  // 1. 侧栏折叠 / 展开 + 快捷键速查 + Esc 关闭弹窗
  await check('侧栏可折叠并记住状态', `(() => {
    const b = document.getElementById('btn-toggle-sidebar');
    if (!b) return false;
    b.click();
    const collapsed = document.documentElement.dataset.sidebar === 'collapsed';
    b.click();
    const reopened = !document.documentElement.dataset.sidebar;
    return collapsed && reopened;
  })()`);
  await check('快捷键速查弹窗可打开并用 Esc 关闭', `(() => {
    const b = document.getElementById('btn-shortcuts');
    if (!b) return false;
    b.click();
    const opened = !!document.querySelector('.modal .sc-table');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const closed = !document.querySelector('.modal .sc-table');
    return opened && closed;
  })()`);

  // 2. 史料库筛选重置 + 命中关键词高亮
  await nav('#/library', 700);
  await win.webContents.executeJavaScript(`(() => {
    const inp = document.querySelector('#view .lib-toolbar input[type="search"]');
    if (!inp) return false;
    inp.value = '琉球';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`).catch(() => {});
  await wait(500);
  await checkSlow('史料库筛选出现重置按钮与命中词高亮', `(() => {
    const rb = document.querySelector('#view .filter-reset');
    const hit = document.querySelector('#view mark.kw-hit');
    return !!rb && rb.style.display !== 'none' && !!hit;
  })()`);
  await win.webContents.executeJavaScript(`(() => {
    const rb = document.querySelector('#view .filter-reset');
    if (rb) rb.click();
    return true;
  })()`).catch(() => {});
  await wait(350);
  await check('史料库重置筛选后清空条件', `(() => {
    const rb = document.querySelector('#view .filter-reset');
    return !!rb && rb.style.display === 'none';
  })()`);

  // 3. 史料详情：保存状态徽标 + 返回按钮 + 反向关联（被论据引用）+ 笔记历史一键恢复
  if (first) {
    const blEv = await win.webContents.executeJavaScript(`window.bridge.invoke('sources:save', {
      kind: 'evidence', title: '反链冒烟论文', docType: '论文', authors: '测试作者', year: '2026',
      relatedSourceIds: ['${first}'], body: '正文'
    }).then(r => r.ok ? r.data.id : '')`).catch(() => '');
    await win.webContents.executeJavaScript(`window.bridge.invoke('sources:pushHistory', {
      id: '${first}', kind: 'note', text: '用于历史恢复校验的旧笔记版本'
    })`).catch(() => {});
    await nav('#/source/' + first, 900);
    await check('史料详情显示保存状态与返回按钮', `(() => {
      const badge = document.querySelector('#view .save-badge');
      const back = Array.from(document.querySelectorAll('#view button')).find(b => b.textContent.includes('返回史料库'));
      return !!badge && !!back;
    })()`);
    await checkSlow('史料详情显示被论据引用反链', `(() => {
      const box = document.querySelector('#view .backlinks-box');
      return !!box && box.textContent.includes('反链冒烟论文');
    })()`);
    await win.webContents.executeJavaScript(`(() => {
      const tab = Array.from(document.querySelectorAll('#view .tabs button')).find(b => b.textContent === '史料笔记');
      if (tab) tab.click();
      return true;
    })()`).catch(() => {});
    await wait(200);
    await win.webContents.executeJavaScript(`(() => {
      const hb = Array.from(document.querySelectorAll('#view button')).find(b => b.textContent === '修改历史');
      if (hb) hb.click();
      return true;
    })()`).catch(() => {});
    await checkSlow('笔记修改历史提供一键恢复按钮', `(() => {
      const rb = Array.from(document.querySelectorAll('.modal button')).find(b => b.textContent === '恢复到此版本');
      return !!rb;
    })()`);
    await win.webContents.executeJavaScript(`(() => {
      const rb = Array.from(document.querySelectorAll('.modal button')).find(b => b.textContent === '恢复到此版本');
      if (rb) rb.click();
      return true;
    })()`).catch(() => {});
    await wait(400);
    await check('笔记已恢复到所选历史版本', `(() => {
      const ta = document.querySelector('#view textarea');
      return !!ta && ta.value.includes('用于历史恢复校验的旧笔记版本');
    })()`);
    if (blEv) await win.webContents.executeJavaScript(`window.bridge.invoke('sources:delete', ['${blEv}'])`).catch(() => {});
  }

  // 4. 论据库：批量选择栏、回顶按钮、详情字号缩放与可搜索子论据关联史料
  await nav('#/evidence', 700);
  await check('论据库具备批量操作栏与返回顶部按钮', `(() => {
    const top = document.querySelector('#view .to-top');
    const allCb = document.querySelector('#view .lib-toolbar input[type="checkbox"]');
    if (!top || !allCb) return false;
    allCb.click();
    const hasBatch = !!Array.from(document.querySelectorAll('#view .batch-bar button')).find(b => b.textContent === '批量改类型');
    allCb.click();
    return hasBatch;
  })()`);

  // 5. 精校台：局部重绘不重画 PDF Canvas + 撤销恢复 + 识别框显隐 + 分栏拖拽柄
  if (ocrPdfPath) {
    const proofTarget = await win.webContents.executeJavaScript(`window.bridge.invoke('sources:query', { kind: 'evidence' }).then(r => (r.ok && r.data.find(x => x.hasOcr)) ? r.data.find(x => x.hasOcr).id : '')`).catch(() => '');
    if (proofTarget) {
      await nav('#/proof/' + proofTarget, 1000);
      await checkSlow('精校台具备分栏拖拽柄、撤销按钮与识别框开关', `(() => {
        const sp = document.querySelector('#view .proof-splitter');
        const boxBtn = Array.from(document.querySelectorAll('#view .proof-tools button')).find(b => b.textContent.startsWith('框:'));
        return !!sp && !!boxBtn && !!document.querySelector('#view .proof-left canvas');
      })()`);
      await check('精校台删除行不重绘底图 Canvas 且可撤销恢复', `(() => {
        const c1 = document.querySelector('#view .proof-left canvas');
        const before = document.querySelectorAll('#view .proof-line').length;
        const del = document.querySelector('#view .proof-line .pl-btn.danger');
        if (!c1 || !del || before < 2) return false;
        del.click();
        const afterDel = document.querySelectorAll('#view .proof-line').length;
        const c2 = document.querySelector('#view .proof-left canvas');
        views.proof.undo();
        const afterUndo = document.querySelectorAll('#view .proof-line').length;
        return c1 === c2 && afterDel === before - 1 && afterUndo === before;
      })()`);
      await check('精校台识别框可切换隐藏并还原', `(() => {
        const page = document.querySelector('#view .proof-page');
        const boxBtn = Array.from(document.querySelectorAll('#view .proof-tools button')).find(b => b.textContent.startsWith('框:'));
        if (!page || !boxBtn) return false;
        boxBtn.click();
        const activeOnly = page.classList.contains('boxes-active-only');
        boxBtn.click();
        const hidden = page.classList.contains('boxes-hidden');
        boxBtn.click();
        const restored = !page.classList.contains('boxes-hidden') && !page.classList.contains('boxes-active-only');
        return activeOnly && hidden && restored;
      })()`);
    }
  }

  if (process.env.HIST_SHOT) {
    try {
      await nav('#/library', 900);
      const img = await win.webContents.capturePage();
      fs.writeFileSync(process.env.HIST_SHOT, img.toPNG());
      if (first) {
        await nav('#/source/' + first, 1200);
        await win.webContents.executeJavaScript(`(() => {
          const ed = views.detail.bodyEditor;
          if (ed) ed.setValue('宿遷縣\\n==一百二十里至紅花埠{地名}==\\n又八十里至郯城縣');
        })()`).catch(() => {});
        const img2 = await win.webContents.capturePage();
        fs.writeFileSync(process.env.HIST_SHOT.replace(/\.png$/i, '') + '-detail.png', img2.toPNG());
      }
      await nav('#/home', 800);
      const imgHome = await win.webContents.capturePage();
      fs.writeFileSync(process.env.HIST_SHOT.replace(/\.png$/i, '') + '-home-paper.png', imgHome.toPNG());
      await nav('#/settings', 900);
      await wait(400);
      const img3 = await win.webContents.capturePage();
      fs.writeFileSync(process.env.HIST_SHOT.replace(/\.png$/i, '') + '-settings-paper.png', img3.toPNG());
      await win.webContents.executeJavaScript(`window.bridge.invoke('settings:set', { theme: 'ivory' }).then(() => { App.applyTheme('ivory'); route(); })`).catch(() => {});
      await wait(700);
      await nav('#/home', 800);
      const imgIvory = await win.webContents.capturePage();
      fs.writeFileSync(process.env.HIST_SHOT.replace(/\.png$/i, '') + '-home-ivory.png', imgIvory.toPNG());
      await win.webContents.executeJavaScript(`window.bridge.invoke('settings:set', { theme: 'dark' }).then(() => { App.applyTheme('dark'); route(); })`).catch(() => {});
      await wait(700);
      await nav('#/library', 800);
      const imgDarkLib = await win.webContents.capturePage();
      fs.writeFileSync(process.env.HIST_SHOT.replace(/\.png$/i, '') + '-library-dark.png', imgDarkLib.toPNG());
      if (first) {
        await nav('#/source/' + first, 900);
        const imgDarkDet = await win.webContents.capturePage();
        fs.writeFileSync(process.env.HIST_SHOT.replace(/\.png$/i, '') + '-detail-dark.png', imgDarkDet.toPNG());
      }
      await win.webContents.executeJavaScript(`window.bridge.invoke('settings:set', { theme: 'paper' }).then(() => App.applyTheme('paper'))`).catch(() => {});
      await nav('#/nianhao', 900);
      const img4 = await win.webContents.capturePage();
      fs.writeFileSync(process.env.HIST_SHOT.replace(/\.png$/i, '') + '-nianhao.png', img4.toPNG());
      if (evId) {
        await nav('#/evidence', 800);
        const img5 = await win.webContents.capturePage();
        fs.writeFileSync(process.env.HIST_SHOT.replace(/\.png$/i, '') + '-evidence.png', img5.toPNG());
        await nav('#/evidence/' + evId, 900);
        const img6 = await win.webContents.capturePage();
        fs.writeFileSync(process.env.HIST_SHOT.replace(/\.png$/i, '') + '-evidence-detail.png', img6.toPNG());
        if (autoId) {
          await nav('#/evidence/' + autoId, 900);
          await win.webContents.executeJavaScript(`(() => {
            const tab = Array.from(document.querySelectorAll('#view .tabs button')).find(x => x.textContent.includes('引用文献'));
            if (tab) tab.click();
            return true;
          })()`).catch(() => {});
          await wait(300);
          const img7 = await win.webContents.capturePage();
          fs.writeFileSync(process.env.HIST_SHOT.replace(/\.png$/i, '') + '-evidence-refs.png', img7.toPNG());
        }
      }
      console.log('截图已保存: ' + process.env.HIST_SHOT);
    } catch (e) { console.log('截图失败: ' + e.message); }
  }
  await nav('#/home');
  } catch (e) { checks.push('EXCEPTION: ' + e.message); }
  console.log('\n===== 冒烟测试结果 =====');
  console.log(checks.join('\n'));
  const np = checks.filter(c => c.startsWith('PASS')).length;
  const nf = checks.filter(c => c.startsWith('FAIL') || c.startsWith('EXCEPTION')).length;
  console.log(`----- 合计 ${checks.length} 项：通过 ${np}，失败 ${nf}`);
  try {
    const errs = await win.webContents.executeJavaScript('window.__errors || []');
    if (errs && errs.length) console.log('\n渲染层错误：\n' + errs.join('\n'));
  } catch (e) { console.log('无法读取渲染层错误：' + e.message); }
  console.log('========================\n');
  // 结果落盘：打包版 exe 为 GUI 子系统看不到控制台，便于外部校验（--smoke 时才写）
  try {
    const out = process.env.HIST_SMOKE_OUT || path.join(os.tmpdir(), 'hist-smoke-result.txt');
    fs.writeFileSync(out, checks.join('\n') + `\n----- 合计 ${checks.length} 项：通过 ${np}，失败 ${nf}\n`, 'utf8');
    console.log('结果已写入: ' + out);
  } catch (e) { /* 忽略 */ }
  if (smokeLib) { try { fs.rmSync(smokeLib, { recursive: true, force: true }); } catch (e) { /* 忽略 */ } }
  app.quit();
}
