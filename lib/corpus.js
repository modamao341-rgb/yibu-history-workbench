'use strict';

/**
 * 古籍库：以「引用式导入」管理任意外部古籍语料文件夹。
 *
 * 设计要点：
 *   · 原文件不动，只记相对路径；书目与正文索引分开；
 *   · 语料目录由用户自由选择（可多级子文件夹，第一级子目录作为分类）；
 *   · 书目：books 表（书名 / 作者 / 分类 / 字节 / 字数）；
 *   · 全文：每 1800 字左右切一段，bigram 预分词写入 FTS5（contentless），
 *     另用 segments 表保存段落原文，供命中片段与快速定位；
 *   · 索引放在独立目录（默认 D:\YibuHistoryWorkbench\corpus），不进史料库备份；
 *   · 查询 2 字以上走 FTS；1 字只做书目匹配，避免全表扫描。
 *
 * Electron 44 自带 node:sqlite（SQLite 3.53，含 FTS5），无需额外依赖。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const DB_NAME = 'corpus.sqlite';
const LEGACY_DB = '史藏.sqlite';
const SEG_SIZE = 1800;
const SCHEMA_VERSION = 1;

let BASE = null;          // 索引与配置目录
let SOURCE_ROOT = '';     // 古籍语料根目录（用户选择）
let conn = null;          // DatabaseSync
let progress = null;      // { running, done, total, segments, startedAt, error }

/* ---------------- 基础 ---------------- */

function ensureDir(p) { fs.mkdirSync(p, { recursive: true }); }

function configFile() { return path.join(BASE, 'corpus.json'); }

function loadConfig() {
  try { return JSON.parse(fs.readFileSync(configFile(), 'utf8')) || {}; } catch (e) { return {}; }
}

function saveConfig(patch) {
  const cur = loadConfig();
  const next = Object.assign({}, cur, patch);
  ensureDir(BASE);
  fs.writeFileSync(configFile(), JSON.stringify(next, null, 2), 'utf8');
  if (next.sourceRoot) SOURCE_ROOT = next.sourceRoot;
  return next;
}

/** 相对目录统一成 / 分隔、去掉首尾斜杠 */
function normDir(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function init(baseDir) {
  BASE = baseDir;
  ensureDir(BASE);
  const cfg = loadConfig();
  SOURCE_ROOT = cfg.sourceRoot || '';
  // 旧版「删除文件夹后永久隐藏」的排除列表不再使用：删了就是删了，重新导入正常收录
  if (Array.isArray(cfg.excludedDirs) && cfg.excludedDirs.length) saveConfig({ excludedDirs: [] });
  migrateLegacy(cfg);
  return { base: BASE, sourceRoot: SOURCE_ROOT };
}

function samePath(a, b) {
  if (!a || !b) return false;
  try { return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase(); } catch (e) { return false; }
}

function dbFile() { return path.join(BASE, DB_NAME); }

/**
 * 旧版把殆知阁「史藏」写死在配置里：索引为 史藏.sqlite，相对路径以 史藏/ 开头。
 * 升级时若检测到旧索引，自动迁移为 corpus.sqlite，并把语料根目录切到 史藏 子文件夹、
 * 重写相对路径与书目 ID（FTS 以段落 rowid 关联，无需重建）。只执行一次。
 */
function migrateLegacy(cfg) {
  if (fs.existsSync(dbFile())) return false;
  const legacy = path.join(BASE, LEGACY_DB);
  if (!fs.existsSync(legacy)) return false;
  const parent = (cfg && cfg.sourceRoot) || '';
  const sub = parent ? path.join(parent, '史藏') : '';
  const useSub = sub && fs.existsSync(sub) && fs.statSync(sub).isDirectory();
  for (const suffix of ['', '-wal', '-shm']) {
    const from = legacy + suffix;
    if (!fs.existsSync(from)) continue;
    try { fs.renameSync(from, dbFile() + suffix); } catch (e) { try { fs.copyFileSync(from, dbFile() + suffix); fs.unlinkSync(from); } catch (e2) { /* 保留旧文件 */ } }
  }
  if (!useSub) return false;
  SOURCE_ROOT = sub;
  const db = open();
  const rows = db.prepare("SELECT id, relpath FROM books WHERE relpath LIKE '史藏/%'").all();
  if (rows.length) {
    // 只改相对路径：保留原 book id（segments / FTS 都以 id 关联），后续扫描按 relpath 冲突更新
    const updBook = db.prepare('UPDATE books SET relpath = ?, collection = ? WHERE id = ?');
    const col = path.basename(sub);
    db.exec('BEGIN');
    for (const r of rows) {
      const rel = r.relpath.replace(/^史藏[\\/]/, '').replace(/\\/g, '/');
      updBook.run(rel, col, r.id);
    }
    db.exec('COMMIT');
  }
  saveConfig({ sourceRoot: sub, migratedFrom: parent, migratedAt: new Date().toISOString() });
  return true;
}

/**
 * 更换语料目录：目录不同则清空当前索引，避免不同语料混在一起。
 * 返回 { changed, previous }，调用方负责在清空前向用户确认。
 */
function switchRoot(root) {
  const prev = SOURCE_ROOT;
  if (prev && root && samePath(prev, root)) {
    saveConfig({ sourceRoot: root });
    SOURCE_ROOT = root;
    return { changed: false, previous: prev };
  }
  close();
  for (const f of [dbFile(), dbFile() + '-wal', dbFile() + '-shm']) {
    try { fs.rmSync(f, { force: true }); } catch (e) { /* 文件被占用时下次启动清理 */ }
  }
  SOURCE_ROOT = root || '';
  saveConfig({ sourceRoot: SOURCE_ROOT });
  return { changed: true, previous: prev };
}

/** 目录内是否存在 .txt（选择语料目录时的基本校验） */
function hasTextFiles(root) {
  if (!root || !fs.existsSync(root)) return false;
  let n = 0;
  const walk = dir => {
    let list;
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const x of list) {
      if (n > 0) return;
      if (x.isDirectory()) walk(path.join(dir, x.name));
      else if (x.name.toLowerCase().endsWith('.txt')) { n++; return; }
    }
  };
  walk(root);
  return n > 0;
}

function open() {
  if (conn) return conn;
  ensureDir(BASE);
  conn = new DatabaseSync(dbFile());
  conn.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-24000;');
  conn.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS books (
      id TEXT PRIMARY KEY,
      relpath TEXT UNIQUE,
      title TEXT,
      author TEXT,
      dynasty TEXT,
      collection TEXT,
      category TEXT,
      bytes INTEGER DEFAULT 0,
      chars INTEGER DEFAULT 0,
      mtime INTEGER DEFAULT 0,
      indexed INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_books_category ON books(category);
    CREATE INDEX IF NOT EXISTS idx_books_title ON books(title);
    CREATE TABLE IF NOT EXISTS segments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id TEXT NOT NULL,
      start INTEGER NOT NULL,
      text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_segments_book ON segments(book_id, start);`);
  try {
    conn.exec("CREATE VIRTUAL TABLE IF NOT EXISTS seg_fts USING fts5(tokens, content='', tokenize='unicode61')");
  } catch (e) {
    console.error('FTS5 初始化失败：', e.message);
  }
  // 旧索引的相对路径可能是反斜杠：统一成 /，便于按文件夹删除与排除
  try { conn.exec("UPDATE books SET relpath = replace(relpath, char(92), '/') WHERE instr(relpath, char(92)) > 0"); } catch (e) { /* ignore */ }
  conn.prepare('INSERT OR IGNORE INTO meta(key, value) VALUES(?, ?)').run('schema', String(SCHEMA_VERSION));
  return conn;
}

function close() {
  if (conn) { try { conn.close(); } catch (e) {} conn = null; }
}

/* ---------------- 语料扫描与书目 ---------------- */

function walkFiles(dir, out) {
  let list;
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const x of list) {
    const p = path.join(dir, x.name);
    if (x.isDirectory()) walkFiles(p, out);
    else if (x.name.toLowerCase().endsWith('.txt')) out.push(p);
  }
  return out;
}

function guessAuthor(text, title) {
  const head = String(text || '').slice(0, 700).replace(/\u3000/g, ' ');
  // 四库提要：“宋陈振孙撰”“国朝胡彦升撰”；不把“照耀简编”这类普通行文当作者
  let m = head.match(/([周秦漢汉魏晉晋隋唐五代宋辽遼金元明清国朝民國民国]{1,3})?([\u4e00-\u9fa5]{2,4})\s*(撰|著|編|编)(?=[，。；、\s]|$)/);
  if (m && (m[1] || /撰|著/.test(m[3]))) return { dynasty: m[1] || '', author: m[2] };
  // 开头几行：“书名　孔传”“书名　宋 王宗稷 撰”“（宋）陈振孙”
  const lines = String(text || '').slice(0, 1200).split(/\r?\n/)
    .map(s => s.replace(/\u3000/g, ' ').trim()).filter(Boolean).slice(0, 6);
  const dyn = '周秦漢汉魏晉晋隋唐五代宋辽遼金元明清国朝民國民国';
  const STOP = /^(首卷|卷首|卷[一二三四五六七八九十百零〇0-9]+|上卷|下卷|序|敘|叙|目录|目錄|凡例|提要|附录|附錄|补遗|補遺|引言|摘要|正文|识语|識語)$/;
  for (const line of lines) {
    if (line.length > 40) continue;
    let rest = '';
    if (title) {
      const t = String(title).trim();
      if (line.startsWith(t)) rest = line.slice(t.length).replace(/^[\s·・:：\-—]+/, '');
    }
    if (rest) {
      if (STOP.test(rest)) continue;
      // 多作者：“清 张学礼、王士祯…等 撰”
      const multi = rest.match(new RegExp('^[（(【\\[]?\\s*([' + dyn + ']{1,3})?\\s*[）)】\\]]?\\s*[·・]?\\s*([\\u4e00-\\u9fa5]{2,4})\\s*[、，,]'));
      if (multi) return { dynasty: multi[1] || '', author: multi[2] + '等' };
      const d = rest.match(new RegExp('^[（(【\\[]?\\s*([' + dyn + ']{1,3})?\\s*[）)】\\]]?\\s*[·・]?\\s*([\\u4e00-\\u9fa5]{2,4})\\s*(撰|著|編|编|輯|辑|譯|译|註|注|疏|校|纂)?\\s*$'));
      if (d && d[2] && !STOP.test(d[2]) && (d[1] || d[3] || d[2].length <= 3)) {
        return { dynasty: d[1] || '', author: d[2] };
      }
    }
    // 整行只有“（宋）陈振孙”或“陈振孙撰”
    const d2 = line.match(new RegExp('^[（(【\\[]?\\s*([' + dyn + ']{1,3})\\s*[）)】\\]]?\\s*[·・]?\\s*([\\u4e00-\\u9fa5]{2,4})\\s*(?:撰|著|編|编|輯|辑|譯|译|註|注|疏|校|纂)?\\s*$'));
    if (d2 && !STOP.test(d2[2])) return { dynasty: d2[1], author: d2[2] };
  }
  return { dynasty: '', author: '' };
}

function metaChars(bytes) { return Math.round(Number(bytes || 0) / 2.85); }

function scan(onProgress) {
  const root = SOURCE_ROOT;
  if (!root || !fs.existsSync(root)) {
    throw new Error('请先选择古籍语料文件夹');
  }
  const db = open();
  const files = walkFiles(root, []);
  const total = files.length;
  const col = path.basename(root);
  const get = db.prepare('SELECT bytes, mtime, indexed FROM books WHERE relpath = ?');
  const up = db.prepare(`INSERT INTO books(id, relpath, title, author, dynasty, collection, category, bytes, chars, mtime, indexed)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(relpath) DO UPDATE SET
      title=excluded.title, author=excluded.author, dynasty=excluded.dynasty,
      collection=excluded.collection,
      category=excluded.category, bytes=excluded.bytes,
      chars=CASE WHEN books.bytes=excluded.bytes THEN books.chars ELSE excluded.chars END,
      mtime=excluded.mtime,
      indexed=CASE WHEN books.bytes=excluded.bytes AND books.mtime=excluded.mtime THEN books.indexed ELSE 0 END`);
  let done = 0;
  db.exec('BEGIN');
  for (const file of files) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    const st = fs.statSync(file);
    let head = '';
    try {
      const fd = fs.openSync(file, 'r');
      const buf = Buffer.alloc(Math.min(4096, st.size));
      fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      head = buf.toString('utf8').replace(/^\uFEFF/, '');
    } catch (e) { /* 读不到头部就留空 */ }
    const g = guessAuthor(head, path.basename(file, '.txt'));
    const title = path.basename(file, '.txt');
    const parts = rel.split('/');
    // 第一级子目录作为分类；文件直接放在根目录时归为未分类
    const category = parts.length > 1 ? parts[0] : '';
    const id = crypto.createHash('sha1').update(rel).digest('hex').slice(0, 12);
    up.run(id, rel, title, g.author, g.dynasty, col, category, st.size, metaChars(st.size), Math.round(st.mtimeMs), 0);
    done++;
    if (done % 200 === 0) {
      db.exec('COMMIT');
      if (onProgress) onProgress({ done, total });
      db.exec('BEGIN');
    }
  }
  db.exec('COMMIT');
  if (onProgress) onProgress({ done, total });
  return { books: total, root };
}

/* ---------------- 分词与建索引 ---------------- */

const HAN = /[\u3400-\u9fff\uf900-\ufaff]/;

function pushRun(run, out) {
  if (!run) return;
  if (!HAN.test(run)) { out.push(run.toLowerCase()); return; }
  if (run.length === 1) { out.push(run); return; }
  for (let i = 0; i + 1 < run.length; i++) out.push(run.slice(i, i + 2));
}

function tokenize(text) {
  const out = [];
  let run = '';
  for (const ch of String(text || '')) {
    if (HAN.test(ch) || /[A-Za-z0-9]/.test(ch)) run += ch;
    else { pushRun(run, out); run = ''; }
  }
  pushRun(run, out);
  return out.join(' ');
}

function ftsQuery(keyword) {
  const s = String(keyword || '').replace(/[^\u3400-\u9fff\uf900-\ufaffA-Za-z0-9]/g, '');
  if (s.length < 2) return '';
  const toks = [];
  for (let i = 0; i + 1 < s.length; i++) toks.push(s.slice(i, i + 2));
  return '"' + toks.join(' ') + '"';
}

function splitSegments(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(text.length, i + SEG_SIZE);
    if (end < text.length) {
      const nl = text.lastIndexOf('\n', end);
      if (nl > i + SEG_SIZE * 0.6) end = nl + 1;
    }
    out.push({ start: i, text: text.slice(i, end) });
    i = end;
  }
  return out;
}

function setProgress(p) { progress = p; if (!p) progress = null; }
function getProgress() { return progress; }

async function buildIndex(opts) {
  opts = opts || {};
  const db = open();
  const rebuild = !!opts.rebuild;
  if (rebuild) {
    try { db.exec('DROP TABLE IF EXISTS seg_fts; DELETE FROM segments;'); } catch (e) {}
    try { db.exec("CREATE VIRTUAL TABLE seg_fts USING fts5(tokens, content='', tokenize='unicode61')"); } catch (e) {}
    db.exec('UPDATE books SET indexed=0');
    db.exec('VACUUM');
  }
  const total = db.prepare('SELECT COUNT(*) c FROM books').get().c;
  const rows = db.prepare('SELECT * FROM books WHERE indexed=0').all();
  const startedAt = Date.now();
  setProgress({ running: true, done: 0, total: rows.length, segments: 0, startedAt, error: '' });
  const insSeg = db.prepare('INSERT INTO segments(book_id, start, text) VALUES(?,?,?)');
  const insFts = db.prepare('INSERT INTO seg_fts(rowid, tokens) VALUES(?,?)');
  const updChars = db.prepare('UPDATE books SET chars=?, indexed=1, mtime=? WHERE id=?');
  let segCount = 0;
  let done = 0;
  try {
    db.exec('BEGIN');
    for (const b of rows) {
      if (progress && progress.cancel) throw new Error('已取消');
      const full = path.join(SOURCE_ROOT, b.relpath);
      let text = '';
      try { text = fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, ''); } catch (e) { continue; }
      const segs = splitSegments(text);
      for (const s of segs) {
        const info = insSeg.run(b.id, s.start, s.text);
        const rowid = Number(info.lastInsertRowid);
        insFts.run(rowid, tokenize(s.text));
        segCount++;
        if (segCount % 200 === 0) {
          db.exec('COMMIT');
          if (progress) progress.segments = segCount;
          await yieldLoop();
          db.exec('BEGIN');
        }
      }
      updChars.run(text.length, Math.round(fs.statSync(full).mtimeMs), b.id);
      done++;
      if (progress) { progress.done = done; progress.segments = segCount; }
      if (done % 10 === 0) {
        db.exec('COMMIT');
        await yieldLoop();
        db.exec('BEGIN');
      }
    }
    db.exec('COMMIT');
    try { db.exec("INSERT INTO seg_fts(seg_fts) VALUES('optimize')"); } catch (e) {}
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (e) {}
    setProgress({ running: false, done: rows.length, total: rows.length, segments: segCount, startedAt, error: '' });
    return { indexed: rows.length, segments: segCount, ms: Date.now() - startedAt };
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (e2) {}
    setProgress({ running: false, done, total: rows.length, segments: segCount, startedAt, error: e.message });
    throw e;
  }
}

function yieldLoop() { return new Promise(r => setImmediate(r)); }

/* ---------------- 查询 ---------------- */

function categories() {
  const db = open();
  return db.prepare('SELECT category, COUNT(*) n FROM books GROUP BY category ORDER BY n DESC').all()
    .filter(x => x.category)
    .map(x => ({ name: x.category, count: x.n }));
}

function bookRow(db, id) {
  return db.prepare('SELECT * FROM books WHERE id = ?').get(id);
}

function makeSnippet(text, keyword, width) {
  const kw = String(keyword || '').trim();
  const i = kw ? text.indexOf(kw) : -1;
  if (i < 0) return text.slice(0, width || 160).replace(/\s+/g, ' ');
  const from = Math.max(0, i - 50);
  const to = Math.min(text.length, i + kw.length + (width || 140));
  return (from > 0 ? '…' : '') + text.slice(from, to).replace(/\s+/g, ' ') + (to < text.length ? '…' : '');
}

function search(opts) {
  opts = opts || {};
  const db = open();
  const keyword = String(opts.keyword || '').trim();
  const category = String(opts.category || '').trim();
  const limit = Math.min(100, Math.max(10, Number(opts.limit) || 40));
  const indexed = db.prepare('SELECT COUNT(*) c FROM books WHERE indexed=1').get().c;
  const t0 = Date.now();
  let q = '';
  const byId = new Map();
  const addBook = (row, snippet, start) => {
    let it = byId.get(row.id);
    if (!it) {
      it = {
        id: row.id, title: row.title, author: row.author, dynasty: row.dynasty,
        category: row.category, chars: row.chars, snippets: []
      };
      byId.set(row.id, it);
    }
    if (snippet && it.snippets.length < 3 && !it.snippets.some(s => s.text === snippet)) {
      it.snippets.push({ text: snippet, start: start || 0 });
    }
  };

  if (keyword) {
    const like = '%' + keyword + '%';
    const metaRows = db.prepare(
      `SELECT * FROM books WHERE (title LIKE ? OR author LIKE ?) ${category ? 'AND category = ?' : ''} ORDER BY chars DESC LIMIT ?`
    ).all(...(category ? [like, like, category, 20] : [like, like, 20]));
    for (const r of metaRows) addBook(r, '', 0);

    q = ftsQuery(keyword);
    if (q && indexed) {
      try {
        const rows = db.prepare(
          `SELECT s.book_id AS book_id, s.start AS start, s.text AS text, bm25(seg_fts) AS score
             FROM seg_fts JOIN segments s ON s.id = seg_fts.rowid
             WHERE seg_fts MATCH ? ORDER BY score LIMIT 400`
        ).all(q);
        const seen = new Map();
        for (const r of rows) {
          const cnt = seen.get(r.book_id) || 0;
          if (cnt >= 2) continue;
          const b = bookRow(db, r.book_id);
          if (!b) continue;
          if (category && b.category !== category) continue;
          addBook(b, makeSnippet(r.text, keyword), r.start);
          seen.set(r.book_id, cnt + 1);
        }
      } catch (e) { /* 索引重建中可能暂时不可用 */ }
    }
  } else {
    const rows = db.prepare(
      `SELECT * FROM books ${category ? 'WHERE category = ?' : ''} ORDER BY title LIMIT ?`
    ).all(...(category ? [category, 200] : [200]));
    for (const r of rows) addBook(r, '', 0);
  }

  const books = [...byId.values()].slice(0, limit);
  return {
    books,
    total: byId.size,
    indexed,
    fullText: !!(q && indexed),
    hint: (keyword && q === '' && keyword.length === 1) ? '单字检索只匹配书名与作者；全文检索请至少输入 2 个字。' : '',
    ms: Date.now() - t0
  };
}

/* ---------------- 阅读 ---------------- */

function bookInfo(id) {
  const db = open();
  return bookRow(db, id) || null;
}

function readBook(id, offset, len) {
  const db = open();
  const b = bookRow(db, id);
  if (!b) throw new Error('古籍不存在：' + id);
  const full = path.join(SOURCE_ROOT, b.relpath);
  if (!fs.existsSync(full)) throw new Error('源文件不存在，请重新选择语料目录：' + b.relpath);
  const text = fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, '');
  const total = text.length;
  const start = Math.max(0, Math.min(total, Number(offset) || 0));
  const take = Math.min(total - start, Math.max(4000, Number(len) || 40000));
  return {
    book: { id: b.id, title: b.title, author: b.author, dynasty: b.dynasty, category: b.category, collection: b.collection, chars: total },
    offset: start,
    total,
    text: text.slice(start, start + take)
  };
}

function fullText(id, maxChars) {
  const db = open();
  const b = bookRow(db, id);
  if (!b) throw new Error('古籍不存在：' + id);
  const full = path.join(SOURCE_ROOT, b.relpath);
  if (!fs.existsSync(full)) throw new Error('源文件不存在，请重新选择语料目录：' + b.relpath);
  const text = fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, '');
  if (text.length > (maxChars || 500000)) throw new Error('本书超过 ' + Math.round((maxChars || 500000) / 10000) + ' 万字，请改用摘录');
  return { book: b, text };
}

/* ---------------- 状态 ---------------- */

function status() {
  const db = open();
  const books = db.prepare('SELECT COUNT(*) c FROM books').get().c;
  const indexed = db.prepare('SELECT COUNT(*) c FROM books WHERE indexed=1').get().c;
  let bytes = 0;
  try { bytes += fs.statSync(dbFile()).size; } catch (e) {}
  for (const suffix of ['-wal', '-shm']) {
    try { bytes += fs.statSync(dbFile() + suffix).size; } catch (e) {}
  }
  return {
    base: BASE,
    sourceRoot: SOURCE_ROOT,
    collection: SOURCE_ROOT ? path.basename(SOURCE_ROOT) : '',
    books,
    indexed,
    dbBytes: bytes,
    progress,
    categories: categories()
  };
}

/* ---------------- 文件夹管理 ---------------- */

/** 列出有书目的文件夹（含子目录计数） */
function folders() {
  const db = open();
  const rows = db.prepare('SELECT relpath FROM books').all();
  const counts = new Map();
  for (const r of rows) {
    const parts = normDir(r.relpath).split('/');
    parts.pop();
    let cur = '';
    for (const p of parts) {
      cur = cur ? cur + '/' + p : p;
      counts.set(cur, (counts.get(cur) || 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([p, n]) => ({ path: p, depth: p.split('/').length - 1, count: n }))
    .sort((a, b) => a.path.localeCompare(b.path, 'zh'));
}

/**
 * 删除某个文件夹下的全部书目与检索入口。
 * 原始 .txt 不删除；之后重新「导入 / 更新书目」会正常收录。
 */
function deleteFolder(relDir) {
  const dir = normDir(relDir);
  if (!dir) throw new Error('请选择要删除的文件夹');
  const db = open();
  const rows = db.prepare('SELECT id, relpath FROM books').all()
    .filter(b => normDir(b.relpath).startsWith(dir + '/'));
  const ids = rows.map(r => r.id);
  let segments = 0;
  db.exec('BEGIN');
  try {
    if (ids.length) {
      db.exec('CREATE TEMP TABLE IF NOT EXISTS del_ids(id TEXT PRIMARY KEY)');
      db.exec('DELETE FROM del_ids');
      const ins = db.prepare('INSERT OR IGNORE INTO del_ids(id) VALUES(?)');
      for (const id of ids) ins.run(id);
      // 只删书目与段落；FTS 行保留为孤儿（检索 JOIN segments 时不会命中），
      // 避免为几万段重新分词卡住界面；空间可在「重建全文索引」时回收。
      const segCount = db.prepare('SELECT COUNT(*) c FROM segments WHERE book_id IN (SELECT id FROM del_ids)').get().c;
      db.exec('DELETE FROM segments WHERE book_id IN (SELECT id FROM del_ids)');
      db.exec('DELETE FROM books WHERE id IN (SELECT id FROM del_ids)');
      db.exec('DROP TABLE del_ids');
      segments = segCount;
    }
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch (e2) { /* ignore */ }
    throw e;
  }
  return { dir, books: ids.length, segments };
}

module.exports = {
  init,
  close,
  samePath,
  switchRoot,
  hasTextFiles,
  getConfig: loadConfig,
  setSourceRoot: root => { SOURCE_ROOT = root; saveConfig({ sourceRoot: root }); },
  status,
  scan,
  folders,
  deleteFolder,
  buildIndex,
  search,
  categories,
  bookInfo,
  readBook,
  fullText,
  getProgress,
  tokenize,
  ftsQuery,
  guessAuthor
};
