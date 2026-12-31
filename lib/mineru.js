'use strict';

/**
 * 本地 MinerU CLI 桥接与 DocVortex Schema 2.0 解析模块：
 *   · 按需拉起用户本机部署的 `mineru-kit`（如 D:\anaconda3\envs\mineru4），解析完自动退出释放显存；
 *   · 导出 `-f zip`（内含 middle_json.json 与 images/* 裁剪插图），纯 JS + Node zlib 解包（零额外依赖）；
 *   · 保留段落、标题、脚注、公式、代码块，将 HTML 表格转为 GFM Markdown 表格；
 *   · 可选自动剔除页眉/页脚/页码，提取插图到史料图片附件并嵌入正文；
 *   · 将归一化 bbox [x0, y0, x1, y1] 映射为软件精校格式 [x, y, w, h] 并附带 blockType，
 *     与内置 PaddleOCR 共用同一套图文双向精校工作台。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn, execFile } = require('child_process');
const yaml = require('js-yaml');

const AUX_SKIP_TYPES = new Set(['header', 'footer', 'page_number']);

const DEFAULT_CANDIDATES = [
  process.env.MINERU_KIT_EXE,
  process.env.MINERU_ENV_PATH,
  'D:\\anaconda3\\envs\\mineru4',
  path.join(os.homedir(), 'anaconda3', 'envs', 'mineru4'),
  path.join(os.homedir(), 'miniconda3', 'envs', 'mineru4'),
  'C:\\anaconda3\\envs\\mineru4'
].filter(Boolean);

const probeCache = new Map();
let activeJob = null;

/* ---------------- 环境路径解析与检测 ---------------- */

function isFile(p) {
  try { return !!p && fs.statSync(p).isFile(); } catch (e) { return false; }
}

function isDir(p) {
  try { return !!p && fs.statSync(p).isDirectory(); } catch (e) { return false; }
}

/** 从用户输入（conda 环境目录 / Scripts 目录 / 直接 exe 路径）解析出 mineru-kit 可执行文件 */
function resolveCandidate(raw) {
  const s = String(raw || '').trim().replace(/^["']|["']$/g, '');
  if (!s) return null;
  const resolved = path.resolve(s);
  if (isFile(resolved)) {
    const base = path.basename(resolved).toLowerCase();
    if (base.startsWith('mineru-kit')) {
      const parent = path.dirname(resolved);
      const pName = path.basename(parent).toLowerCase();
      const envDir = (pName === 'scripts' || pName === 'bin') ? path.dirname(parent) : parent;
      return { exe: resolved, envDir };
    }
    return null;
  }
  if (!isDir(resolved)) return null;
  const tries = process.platform === 'win32'
    ? [
        path.join(resolved, 'Scripts', 'mineru-kit.exe'),
        path.join(resolved, 'mineru-kit.exe'),
        path.join(resolved, 'bin', 'mineru-kit')
      ]
    : [
        path.join(resolved, 'bin', 'mineru-kit'),
        path.join(resolved, 'mineru-kit'),
        path.join(resolved, 'Scripts', 'mineru-kit.exe')
      ];
  for (const t of tries) {
    if (isFile(t)) {
      const parent = path.dirname(t);
      const pName = path.basename(parent).toLowerCase();
      const envDir = (pName === 'scripts' || pName === 'bin') ? path.dirname(parent) : parent;
      return { exe: t, envDir };
    }
  }
  return null;
}

function resolveExecutable(configuredPath) {
  const custom = String(configuredPath || '').trim();
  if (custom) {
    const hit = resolveCandidate(custom);
    return hit ? Object.assign(hit, { auto: false }) : { exe: '', envDir: custom, auto: false };
  }
  for (const cand of DEFAULT_CANDIDATES) {
    const hit = resolveCandidate(cand);
    if (hit) return Object.assign(hit, { auto: true });
  }
  return { exe: '', envDir: '', auto: true };
}

/** 读取 ~/.mineru/config.yaml，快速判断本地模型目录与设备配置（< 2ms） */
function readMineruConfig() {
  const cfgPath = path.join(os.homedir(), '.mineru', 'config.yaml');
  if (!isFile(cfgPath)) return {};
  try {
    return yaml.load(fs.readFileSync(cfgPath, 'utf8')) || {};
  } catch (e) {
    return {};
  }
}

function inspectLocalModels(cfg) {
  const modelCfg = (cfg && cfg.model) || {};
  const baseDir = modelCfg.base_dir ? String(modelCfg.base_dir) : '';
  const device = String(modelCfg.onnx_device || modelCfg.device || 'auto');
  const tiers = ['basic', 'standard'];
  let hasOnnx = false;
  let hasVlm = false;
  if (baseDir && isDir(baseDir)) {
    try {
      const entries = fs.readdirSync(baseDir);
      hasOnnx = entries.some(n => /onnx/i.test(n));
      hasVlm = entries.some(n => /gguf|vlm|2\.5|pro/i.test(n));
    } catch (e) { /* ignore */ }
  }
  return { baseDir, device, hasOnnx, hasVlm, tiers };
}

function execVersion(exe) {
  return new Promise(resolve => {
    const child = execFile(exe, ['--version'], {
      timeout: 12000,
      windowsHide: true,
      env: Object.assign({}, process.env, {
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        NO_COLOR: '1',
        RICH_DISABLE: '1'
      })
    }, (err, stdout, stderr) => {
      if (err) return resolve({ ok: false, error: (stderr || err.message || '执行失败').trim() });
      const text = `${stdout || ''}\n${stderr || ''}`;
      const vm = /MinerU\s*(?:版本|version)\s*[:：]\s*([^\s\r\n]+)/i.exec(text) || /(\d+\.\d+\.\d+)/.exec(text);
      const pm = /Python\s*(?:版本|version)\s*[:：]\s*([^\s\r\n]+)/i.exec(text);
      resolve({
        ok: true,
        version: vm ? vm[1].trim() : '',
        pythonVersion: pm ? pm[1].trim() : ''
      });
    });
    if (child && child.stdin) { try { child.stdin.end(); } catch (e) { /* ignore */ } }
  });
}

/**
 * 检测本机 MinerU 环境状态。
 * opts.probe = false（默认）：纯文件系统 + config.yaml 快速检测（< 5ms），不阻塞弹窗打开；
 * opts.probe = true：运行 `mineru-kit --version` 校验可执行性与版本号，并写入缓存。
 */
async function detect(configuredPath, opts) {
  opts = opts || {};
  const res = resolveExecutable(configuredPath);
  const cfg = readMineruConfig();
  const modelInfo = inspectLocalModels(cfg);

  if (!res.exe) {
    return {
      available: false,
      auto: res.auto,
      configuredPath: String(configuredPath || '').trim(),
      resolvedEnv: '',
      exe: '',
      version: '',
      pythonVersion: '',
      device: modelInfo.device,
      modelDir: modelInfo.baseDir,
      tiers: [],
      error: configuredPath
        ? `未在「${configuredPath}」找到 mineru-kit 可执行文件`
        : '未检测到本地 MinerU 环境（可在「设置与备份」指定 conda 环境目录）'
    };
  }

  let cached = probeCache.get(res.exe) || null;
  if (opts.probe) {
    const pr = await execVersion(res.exe);
    if (!pr.ok) {
      return {
        available: false,
        auto: res.auto,
        configuredPath: String(configuredPath || '').trim(),
        resolvedEnv: res.envDir,
        exe: res.exe,
        version: '',
        pythonVersion: '',
        device: modelInfo.device,
        modelDir: modelInfo.baseDir,
        tiers: [],
        error: 'mineru-kit 启动失败：' + pr.error
      };
    }
    cached = { version: pr.version, pythonVersion: pr.pythonVersion };
    probeCache.set(res.exe, cached);
  }

  return {
    available: true,
    auto: res.auto,
    configuredPath: String(configuredPath || '').trim(),
    resolvedEnv: res.envDir,
    exe: res.exe,
    version: cached ? cached.version : '',
    pythonVersion: cached ? cached.pythonVersion : '',
    device: modelInfo.device,
    modelDir: modelInfo.baseDir,
    hasOnnx: modelInfo.hasOnnx,
    hasVlm: modelInfo.hasVlm,
    tiers: modelInfo.tiers,
    error: ''
  };
}

/* ---------------- 纯 JS ZIP 解包（零外部依赖） ---------------- */

/**
 * 解析标准 ZIP 文件（支持 Store=0 与 Deflate=8），返回 Map<posixPath, Buffer>。
 * 用于直接解包 `mineru-kit parse -f zip` 产物，不引入第三方 zip 库。
 */
function readZipEntries(zipPathOrBuf) {
  const buf = Buffer.isBuffer(zipPathOrBuf) ? zipPathOrBuf : fs.readFileSync(zipPathOrBuf);
  if (buf.length < 22) throw new Error('ZIP 文件损坏（长度不足）');

  // 从文件尾向前查找 End of Central Directory (0x06054b50)
  const minEocd = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minEocd; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) { eocd = i; break; }
    }
  }
  if (eocd < 0) throw new Error('无法定位 ZIP 中央目录尾记录');

  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  let off = cdOffset;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) {
      throw new Error('ZIP 中央目录记录损坏');
    }
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localHeaderOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen).replace(/\\/g, '/');
    off += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue; // 目录项

    if (localHeaderOff + 30 > buf.length || buf.readUInt32LE(localHeaderOff) !== 0x04034b50) {
      throw new Error('ZIP 本地文件头损坏：' + name);
    }
    const lfNameLen = buf.readUInt16LE(localHeaderOff + 26);
    const lfExtraLen = buf.readUInt16LE(localHeaderOff + 28);
    const dataStart = localHeaderOff + 30 + lfNameLen + lfExtraLen;
    const rawSlice = buf.subarray(dataStart, dataStart + compSize);

    let data;
    if (method === 0) data = Buffer.from(rawSlice);
    else if (method === 8) data = zlib.inflateRawSync(rawSlice);
    else throw new Error(`不支持的 ZIP 压缩方式 (${method})：${name}`);

    entries.set(name, data);
  }
  return entries;
}

/* ---------------- HTML 表格 → GFM Markdown 表格 ---------------- */

const NAMED_ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', mdash: '—', ndash: '–',
  hellip: '…', middot: '·', times: '×', divide: '÷', plusmn: '±', deg: '°'
};

function decodeHtmlEntities(s) {
  return String(s || '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, k) => {
    if (k[0] === '#') {
      const code = (k[1] === 'x' || k[1] === 'X') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    const hit = NAMED_ENTITIES[k.toLowerCase()];
    return hit != null ? hit : m;
  });
}

function cleanCellHtml(html) {
  let s = String(html || '');
  s = s.replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|li)>/gi, ' ')
    .replace(/<[^>]+>/g, '');
  return decodeHtmlEntities(s)
    .replace(/[\r\n\t\u00a0]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
    .replace(/\|/g, '\\|');
}

/**
 * 将 MinerU `table_body.content` 中的 HTML <table> 转为规范 GFM Markdown 表格。
 * 正确展开 colspan / rowspan 占用网格，避免跨列/跨行表格列错位。
 */
function htmlTableToMarkdown(tableHtml) {
  const src = String(tableHtml || '');
  if (!src.trim()) return '';
  if (!/<t[rdh]\b/i.test(src)) return cleanCellHtml(src);

  const caps = [];
  for (const m of src.matchAll(/<caption[^>]*>([\s\S]*?)<\/caption>/gi)) {
    const t = cleanCellHtml(m[1]).replace(/\\\|/g, '|');
    if (t) caps.push(`**${t}**`);
  }

  const grid = [];
  let rowIdx = 0;
  for (const trMatch of src.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    if (!grid[rowIdx]) grid[rowIdx] = [];
    let colIdx = 0;
    const cellRe = /<t([dh])\b([^>]*)>([\s\S]*?)<\/t\1>/gi;
    let cm;
    let hasCell = false;
    while ((cm = cellRe.exec(trMatch[1])) !== null) {
      hasCell = true;
      while (grid[rowIdx][colIdx] !== undefined) colIdx++;
      const attrs = cm[2] || '';
      const colspanM = /\bcolspan\s*=\s*["']?(\d+)/i.exec(attrs);
      const rowspanM = /\browspan\s*=\s*["']?(\d+)/i.exec(attrs);
      const cs = Math.max(1, Math.min(32, colspanM ? parseInt(colspanM[1], 10) : 1));
      const rs = Math.max(1, Math.min(64, rowspanM ? parseInt(rowspanM[1], 10) : 1));
      const text = cleanCellHtml(cm[3]);
      for (let r = 0; r < rs; r++) {
        if (!grid[rowIdx + r]) grid[rowIdx + r] = [];
        for (let c = 0; c < cs; c++) {
          grid[rowIdx + r][colIdx + c] = (r === 0 && c === 0) ? text : '';
        }
      }
      colIdx += cs;
    }
    if (hasCell) rowIdx++;
  }

  const rows = grid.filter(r => Array.isArray(r) && r.length > 0);
  if (!rows.length) return caps.join('\n');

  const width = Math.max(...rows.map(r => r.length));
  const pad = r => {
    const out = [];
    for (let i = 0; i < width; i++) out.push(r[i] != null ? r[i] : '');
    return out;
  };
  const head = pad(rows[0]);
  const body = rows.slice(1).map(pad);

  const lines = caps.slice();
  lines.push('| ' + head.join(' | ') + ' |');
  lines.push('| ' + head.map(() => '---').join(' | ') + ' |');
  for (const r of body) lines.push('| ' + r.join(' | ') + ' |');
  return lines.join('\n');
}

/* ---------------- DocVortex Schema 2.0 块渲染 ---------------- */

function renderInlineSpans(spans) {
  if (typeof spans === 'string') return spans;
  if (!Array.isArray(spans)) return '';
  let out = '';
  for (const sp of spans) {
    if (!sp || typeof sp !== 'object') continue;
    if (sp.type === 'text') {
      let t = String(sp.content || '');
      const styles = Array.isArray(sp.styles) ? sp.styles : [];
      if (t.trim() && styles.length) {
        const lead = t.match(/^\s*/)[0];
        const trail = t.match(/\s*$/)[0];
        const core = t.slice(lead.length, t.length - trail.length);
        if (styles.includes('bold') && styles.includes('italic')) t = `${lead}***${core}***${trail}`;
        else if (styles.includes('bold')) t = `${lead}**${core}**${trail}`;
        else if (styles.includes('italic')) t = `${lead}*${core}*${trail}`;
        else if (styles.includes('strikethrough')) t = `${lead}~~${core}~~${trail}`;
      }
      out += t;
    } else if (sp.type === 'equation_inline') {
      const latex = String(sp.content || '').trim();
      if (latex) out += `$${latex}$`;
    } else if (sp.type === 'code_inline') {
      const code = String(sp.content || '').replace(/\r?\n/g, ' ');
      if (code) out += '`' + code.replace(/`/g, '') + '`';
    } else if (sp.type === 'hyperlink') {
      const label = renderInlineSpans(sp.content);
      const url = String(sp.url || '').trim();
      out += (label && url && /^https?:\/\//i.test(url)) ? `[${label}](${url})` : (label || url);
    } else if (typeof sp.content === 'string') {
      out += sp.content;
    } else if (Array.isArray(sp.content)) {
      out += renderInlineSpans(sp.content);
    }
  }
  return out;
}

function renderListBlock(block, depth) {
  const indent = '  '.repeat(depth || 0);
  const lines = [];
  for (const child of (Array.isArray(block.content) ? block.content : [])) {
    if (!child || typeof child !== 'object') continue;
    if (child.type === 'list' || child.type === 'index') {
      const nested = renderListBlock(child, (depth || 0) + 1);
      if (nested) lines.push(nested);
      continue;
    }
    const text = renderInlineSpans(child.content).replace(/[ \t]+$/gm, '').trim();
    if (text) lines.push(indent + text);
  }
  return lines.join('\n');
}

function parseDataUriImage(dataUri) {
  const m = /^data:image\/([a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(String(dataUri || '').trim());
  if (!m) return null;
  let ext = m[1].toLowerCase();
  if (ext === 'jpeg') ext = 'jpg';
  else if (ext === 'svg+xml') ext = 'svg';
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  return buf.length ? { ext, buffer: buf } : null;
}

function resolveBlockImageBuffer(node, assetsMap) {
  if (!node || typeof node !== 'object') return null;
  if (node.image_path && assetsMap && assetsMap.size) {
    const key = String(node.image_path).replace(/\\/g, '/').replace(/^\.\//, '');
    const hit = assetsMap.get(key) || assetsMap.get(key.replace(/^\/+/, ''));
    if (hit && hit.length) {
      const ext = (path.extname(key).replace(/^\./, '').toLowerCase() || 'png').replace(/^jpeg$/, 'jpg');
      return { ext, buffer: hit };
    }
  }
  if (node.image_base64) {
    return parseDataUriImage(node.image_base64);
  }
  return null;
}

function renderVisualBlock(block, assetsMap, ctx) {
  const children = Array.isArray(block.content) ? block.content : [];
  const kind = block.type; // image | chart | table | code

  if (kind === 'table') {
    const parts = [];
    for (const ch of children) {
      if (!ch || typeof ch !== 'object') continue;
      if (ch.type === 'table_caption') {
        const t = renderInlineSpans(ch.content).trim();
        if (t) parts.push(`**${t}**`);
      } else if (ch.type === 'table_body') {
        const mdTable = htmlTableToMarkdown(ch.content);
        if (mdTable) {
          parts.push(mdTable);
        } else if (ctx.extractImages && ctx.saveAttachment) {
          const img = resolveBlockImageBuffer(ch, assetsMap);
          if (img) {
            ctx.imgSeq++;
            const att = ctx.saveAttachment(`表${ctx.imgSeq}.${img.ext}`, img.buffer);
            if (att && att.filename) {
              ctx.attachments.push(att.filename);
              parts.push(`![表 ${ctx.imgSeq}](attachment:///${ctx.sourceId}/${encodeURIComponent(att.filename)})`);
            }
          }
        }
      } else if (ch.type === 'table_footnote') {
        const t = renderInlineSpans(ch.content).trim();
        if (t) parts.push(t);
      }
    }
    return parts.join('\n');
  }

  if (kind === 'image' || kind === 'chart') {
    const captions = [];
    const footnotes = [];
    let bodyNode = null;
    for (const ch of children) {
      if (!ch || typeof ch !== 'object') continue;
      if (ch.type === 'image_body' || ch.type === 'chart_body') bodyNode = ch;
      else if (ch.type === 'image_caption' || ch.type === 'chart_caption') {
        const t = renderInlineSpans(ch.content).trim();
        if (t) captions.push(t);
      } else if (ch.type === 'image_footnote' || ch.type === 'chart_footnote') {
        const t = renderInlineSpans(ch.content).trim();
        if (t) footnotes.push(t);
      }
    }
    const parts = [];
    const capText = captions.join(' ');
    if (ctx.extractImages && ctx.saveAttachment && bodyNode) {
      const img = resolveBlockImageBuffer(bodyNode, assetsMap);
      if (img) {
        ctx.imgSeq++;
        const altLabel = (capText || `图 ${ctx.imgSeq}`).replace(/[\[\]\r\n]+/g, ' ').trim().slice(0, 60);
        const suggested = (capText || `图${ctx.imgSeq}`).slice(0, 24) + '.' + img.ext;
        const att = ctx.saveAttachment(suggested, img.buffer);
        if (att && att.filename) {
          ctx.attachments.push(att.filename);
          parts.push(`![${altLabel}](attachment:///${ctx.sourceId}/${encodeURIComponent(att.filename)})`);
        }
      }
    }
    if (captions.length) parts.push(captions.join('\n'));
    if (footnotes.length) parts.push(footnotes.join('\n'));
    return parts.join('\n');
  }

  if (kind === 'code') {
    const lang = String(block.guess_lang || '').replace(/[^A-Za-z0-9_.+#-]/g, '');
    const parts = [];
    for (const ch of children) {
      if (!ch || typeof ch !== 'object') continue;
      if (ch.type === 'code_caption') {
        const t = renderInlineSpans(ch.content).trim();
        if (t) parts.push(`**${t}**`);
      } else if (ch.type === 'code_body') {
        const code = String(ch.content || '').replace(/\r\n/g, '\n').trimEnd();
        if (code) parts.push('```' + lang + '\n' + code + '\n```');
      } else if (ch.type === 'algorithm_body') {
        const algo = renderInlineSpans(ch.content).trim();
        if (algo) parts.push('```\n' + algo + '\n```');
      } else if (ch.type === 'code_footnote') {
        const t = renderInlineSpans(ch.content).trim();
        if (t) parts.push(t);
      }
    }
    return parts.join('\n');
  }

  return '';
}

function renderBlockText(block, assetsMap, ctx) {
  if (!block || typeof block !== 'object') return '';
  const type = block.type;
  if (type === 'doc_title') {
    const t = renderInlineSpans(block.content).trim();
    return t ? `## ${t}` : '';
  }
  if (type === 'paragraph_title') {
    const t = renderInlineSpans(block.content).trim();
    if (!t) return '';
    const lv = Math.min(4, Math.max(2, Number(block.level) || 2));
    return `${'#'.repeat(lv)} ${t}`;
  }
  if (type === 'text' || type === 'ref_text' || type === 'page_footnote' || type === 'aside_text' ||
      type === 'header' || type === 'footer' || type === 'page_number') {
    return renderInlineSpans(block.content).replace(/[ \t]+$/gm, '').trim();
  }
  if (type === 'list' || type === 'index') {
    return renderListBlock(block, 0);
  }
  if (type === 'equation') {
    const latex = String(block.content || '').trim();
    if (latex) return `$$\n${latex}\n$$`;
    if (ctx.extractImages && ctx.saveAttachment) {
      const img = resolveBlockImageBuffer(block, assetsMap);
      if (img) {
        ctx.imgSeq++;
        const att = ctx.saveAttachment(`公式${ctx.imgSeq}.${img.ext}`, img.buffer);
        if (att && att.filename) {
          ctx.attachments.push(att.filename);
          return `![公式 ${ctx.imgSeq}](attachment:///${ctx.sourceId}/${encodeURIComponent(att.filename)})`;
        }
      }
    }
    return '';
  }
  if (type === 'table' || type === 'image' || type === 'chart' || type === 'code') {
    return renderVisualBlock(block, assetsMap, ctx);
  }
  return renderInlineSpans(block.content).trim();
}

function normBBoxToPixels(bbox, W, H) {
  if (!Array.isArray(bbox) || bbox.length !== 4) return null;
  const x0 = Number(bbox[0]), y0 = Number(bbox[1]), x1 = Number(bbox[2]), y1 = Number(bbox[3]);
  if (![x0, y0, x1, y1].every(Number.isFinite)) return null;
  const x = Math.max(0, Math.round(x0 * W));
  const y = Math.max(0, Math.round(y0 * H));
  const w = Math.max(1, Math.round((x1 - x0) * W));
  const h = Math.max(1, Math.round((y1 - y0) * H));
  return [x, y, w, h];
}

/**
 * 将 DocVortex Schema 2.0 `middle_json.json` 转为软件精校页结构 `{ pages, attachments, ... }`。
 */
function convertMiddleJson(middle, assetsMap, opts) {
  opts = opts || {};
  const stripHeadersFooters = opts.stripHeadersFooters !== false;
  const extractImages = opts.extractImages !== false;
  const ctx = {
    sourceId: String(opts.sourceId || ''),
    extractImages,
    saveAttachment: typeof opts.saveAttachment === 'function' ? opts.saveAttachment : null,
    imgSeq: 0,
    attachments: []
  };

  const ext = (middle && middle.extensions) || {};
  const layoutPages = (ext.docvortex_layout && Array.isArray(ext.docvortex_layout.pages))
    ? ext.docvortex_layout.pages : [];
  const dimByIdx = new Map();
  for (const lp of layoutPages) {
    if (lp && typeof lp.page_idx === 'number') {
      dimByIdx.set(lp.page_idx, {
        w: Number(lp.width_pt) || 1000,
        h: Number(lp.height_pt) || 1000
      });
    }
  }

  const rawPages = Array.isArray(middle && middle.pages) ? middle.pages : [];
  let totalBlocks = 0;
  let filteredBlocks = 0;

  // 若 MinerU 对超长单张图片自动做了纵向切片分页，把切片坐标还原到单张原图，确保精校框 1:1 对齐
  const imgPlan = ext.mineru_single_page_image_plan;
  const isSlicedSingleImage = !!(
    imgPlan &&
    imgPlan.status && imgPlan.status !== 'not_needed' &&
    Array.isArray(imgPlan.cuts) &&
    imgPlan.cuts.length === rawPages.length + 1 &&
    Number(imgPlan.width_px) > 0 && Number(imgPlan.height_px) > 0
  );

  if (isSlicedSingleImage) {
    const W = Math.round(Number(imgPlan.width_px));
    const H = Math.round(Number(imgPlan.height_px));
    const boxes = [];
    for (let pi = 0; pi < rawPages.length; pi++) {
      const sliceTop = Number(imgPlan.cuts[pi]) || 0;
      const sliceBot = Number(imgPlan.cuts[pi + 1]) || H;
      const sliceH = Math.max(1, sliceBot - sliceTop);
      const blocks = Array.isArray(rawPages[pi].blocks) ? rawPages[pi].blocks : [];
      for (const blk of blocks) {
        totalBlocks++;
        if (stripHeadersFooters && AUX_SKIP_TYPES.has(blk.type)) { filteredBlocks++; continue; }
        const text = renderBlockText(blk, assetsMap, ctx);
        if (!text) continue;
        let box = null;
        if (Array.isArray(blk.bbox) && blk.bbox.length === 4) {
          const x = Math.max(0, Math.round(blk.bbox[0] * W));
          const y = Math.max(0, Math.round(sliceTop + blk.bbox[1] * sliceH));
          const w = Math.max(1, Math.round((blk.bbox[2] - blk.bbox[0]) * W));
          const h = Math.max(1, Math.round((blk.bbox[3] - blk.bbox[1]) * sliceH));
          box = [x, y, w, h];
        }
        boxes.push({ text, score: 1, box, blockType: blk.type || 'text', source: 'mineru' });
      }
    }
    return {
      pages: [{
        width: W,
        height: H,
        layout: 'auto',
        text: boxes.map(b => b.text).join('\n\n'),
        boxes,
        source: 'mineru'
      }],
      attachments: ctx.attachments,
      attachmentsCount: ctx.attachments.length,
      totalBlocks,
      filteredBlocks
    };
  }

  // 常规 PDF / 单张图片：按 page_idx 严格 1:1 对齐页码（若某页空白被跳过则自动补空页）
  const pageByIdx = new Map();
  let maxIdx = layoutPages.length ? Math.max(...layoutPages.map(p => Number(p.page_idx) || 0)) : -1;
  for (const rp of rawPages) {
    const idx = typeof rp.page_idx === 'number' ? rp.page_idx : pageByIdx.size;
    if (idx > maxIdx) maxIdx = idx;
    pageByIdx.set(idx, rp);
  }
  const pageCount = Math.max(maxIdx + 1, rawPages.length);
  const pages = [];

  for (let idx = 0; idx < pageCount; idx++) {
    const dim = dimByIdx.get(idx) || { w: 1000, h: 1000 };
    const rp = pageByIdx.get(idx);
    const blocks = rp && Array.isArray(rp.blocks) ? rp.blocks : [];
    const boxes = [];
    for (const blk of blocks) {
      totalBlocks++;
      if (stripHeadersFooters && AUX_SKIP_TYPES.has(blk.type)) { filteredBlocks++; continue; }
      const text = renderBlockText(blk, assetsMap, ctx);
      if (!text) continue;
      boxes.push({
        text,
        score: 1,
        box: normBBoxToPixels(blk.bbox, dim.w, dim.h),
        blockType: blk.type || 'text'
      });
    }
    pages.push({
      width: Math.round(dim.w),
      height: Math.round(dim.h),
      layout: 'auto',
      text: boxes.map(b => b.text).join('\n\n'),
      boxes,
      source: 'mineru'
    });
  }

  return {
    pages,
    attachments: ctx.attachments,
    attachmentsCount: ctx.attachments.length,
    totalBlocks,
    filteredBlocks
  };
}

/* ---------------- 进度日志解析与按需子进程调度 ---------------- */

function parseProgressLine(line, state) {
  const s = String(line || '').trim();
  if (!s) return null;

  let m;
  if ((m = /page_count=(\d+)/i.exec(s))) {
    state.totalPages = Number(m[1]) || state.totalPages;
    return { stage: 'init', message: `共 ${state.totalPages} 页，正在初始化本地 MinerU 模型…`, pct: 10 };
  }
  if (/ONNX session ready/i.test(s) || /llama-cpp|VLM|Runtime device selected/i.test(s)) {
    const gpuHit = /NVIDIA|DirectML|DmlExecutionProvider|Vulkan|gpu/i.test(s);
    return {
      stage: 'loading',
      message: gpuHit ? '正在加载本地 MinerU GPU 模型…' : '正在加载本地 MinerU 模型…',
      pct: Math.max(state.lastPct, 12)
    };
  }
  if ((m = /Hybrid processing window\s+(\d+)\/(\d+):\s*pages\s+(\d+)-(\d+)\/(\d+)/i.exec(s))) {
    state.windowCur = Number(m[1]);
    state.windowTotal = Number(m[2]);
    state.totalPages = Number(m[5]) || state.totalPages;
    const base = Math.round(15 + ((state.windowCur - 1) / Math.max(1, state.windowTotal)) * 75);
    return {
      stage: 'window',
      message: `正在解析第 ${m[3]}–${m[4]} / ${m[5]} 页（批次 ${m[1]}/${m[2]}）…`,
      pct: Math.max(state.lastPct, base)
    };
  }
  if ((m = /(Layout Predict|VLM Predict|OCR-det|OCR-rec Predict|Table Predict|Formula Predict)\s*:\s*(\d+)%/i.exec(s))) {
    const labelMap = {
      'Layout Predict': '版面分析',
      'VLM Predict': 'VLM 深度识别',
      'OCR-det': '文字区域检测',
      'OCR-rec Predict': '文字识别',
      'Table Predict': '表格结构识别',
      'Formula Predict': '公式识别'
    };
    const rawPct = Number(m[2]) || 0;
    const label = labelMap[m[1]] || m[1];
    const span = 75 / Math.max(1, state.windowTotal);
    const winBase = 15 + (Math.max(1, state.windowCur) - 1) * span;
    const stageWeight = m[1] === 'Layout Predict' ? [0, 0.35]
      : (m[1] === 'VLM Predict' ? [0.35, 0.95] : [0.35, 0.95]);
    const pct = Math.min(92, Math.round(winBase + span * (stageWeight[0] + (stageWeight[1] - stageWeight[0]) * (rawPct / 100))));
    const fracM = /(\d+)\/(\d+)\s*\[/.exec(s);
    const detail = fracM ? `（${fracM[1]}/${fracM[2]}）` : `（${rawPct}%）`;
    return { stage: m[1], message: `${label}${detail}…`, pct: Math.max(state.lastPct, pct) };
  }
  if (/model_list infer finished|infer finished/i.test(s)) {
    return { stage: 'packing', message: '推理完成，正在提取文本、表格与插图…', pct: 95 };
  }
  return null;
}

function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch (e) {
      try { process.kill(pid, 'SIGKILL'); } catch (e2) { /* ignore */ }
    }
  }
}

/** 取消正在进行的 MinerU 任务并清理进程树释放显存 */
function cancel() {
  if (!activeJob) return false;
  activeJob.canceled = true;
  if (activeJob.child && activeJob.child.pid) {
    killProcessTree(activeJob.child.pid);
    try { activeJob.child.kill(); } catch (e) { /* ignore */ }
  }
  return true;
}

/**
 * 调用本地 `mineru-kit parse -f zip` 解析单个 PDF 或图片文件。
 * 识别完成后子进程立即退出释放显存，临时目录在 finally 中彻底清理。
 */
async function parseFile(filePath, opts, onProgress) {
  opts = opts || {};
  if (activeJob) throw new Error('已有 MinerU 任务正在运行，请等待完成或先取消');
  if (!isFile(filePath)) throw new Error('待解析文件不存在：' + filePath);

  const info = await detect(opts.mineruPath, { probe: false });
  if (!info.available || !info.exe) {
    throw new Error(info.error || '未检测到本地 MinerU 环境');
  }

  const tier = ['basic', 'standard', 'flash', 'advanced'].includes(opts.tier) ? opts.tier : 'standard';
  const ocrMode = ['auto', 'txt', 'ocr'].includes(opts.ocrMode) ? opts.ocrMode : 'auto';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hist-mineru-'));
  const outZip = path.join(tmpDir, 'output.zip');
  const t0 = Date.now();

  const args = [
    'parse', filePath,
    '-o', outZip,
    '-f', 'zip',
    '--tier', tier,
    '--ocr-mode', ocrMode,
    '--disable-image-analysis'
  ];

  const emit = payload => {
    if (typeof onProgress === 'function') {
      try { onProgress(payload); } catch (e) { /* ignore */ }
    }
  };

  emit({ stage: 'start', message: `正在启动本地 MinerU（${tier === 'basic' ? '基础档' : '标准档'}）…`, pct: 4 });

  const job = { child: null, canceled: false };
  activeJob = job;

  try {
    const exitInfo = await new Promise((resolve, reject) => {
      const child = spawn(info.exe, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: Object.assign({}, process.env, {
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8',
          NO_COLOR: '1',
          RICH_DISABLE: '1',
          TQDM_MININTERVAL: '0.3'
        })
      });
      job.child = child;

      const progressState = { totalPages: 0, windowCur: 1, windowTotal: 1, lastPct: 4 };
      const errTail = [];
      let leftoverOut = '';
      let leftoverErr = '';

      const handleText = (chunk, isErr) => {
        const text = (isErr ? leftoverErr : leftoverOut) + chunk.toString('utf8');
        const parts = text.split(/[\r\n]+/);
        const rest = parts.pop() || '';
        if (isErr) leftoverErr = rest;
        else leftoverOut = rest;
        for (const rawLine of parts) {
          const line = rawLine.trim();
          if (!line) continue;
          if (isErr && !/^[\d\s%|█▏▎▍▌▋▊▉]+$/.test(line)) {
            errTail.push(line);
            if (errTail.length > 25) errTail.shift();
          }
          const p = parseProgressLine(line, progressState);
          if (p) {
            progressState.lastPct = Math.max(progressState.lastPct, p.pct || 0);
            emit(Object.assign({ totalPages: progressState.totalPages }, p));
          }
        }
      };

      child.stdout.on('data', d => handleText(d, false));
      child.stderr.on('data', d => handleText(d, true));
      child.on('error', err => reject(new Error('启动 mineru-kit 失败：' + err.message)));
      child.on('close', code => {
        if (leftoverErr.trim()) errTail.push(leftoverErr.trim());
        resolve({ code, errTail });
      });
    });

    if (job.canceled) {
      const err = new Error('已取消 MinerU 解析');
      err.canceled = true;
      throw err;
    }

    if (exitInfo.code !== 0) {
      const detail = exitInfo.errTail
        .filter(l => !/\| INFO\s+\|/.test(l) && !/Predict:\s*\d+%/.test(l))
        .slice(-4)
        .join(' | ');
      throw new Error(`MinerU 解析失败（退出码 ${exitInfo.code}）${detail ? '：' + detail : ''}`);
    }

    // 定位输出 zip（支持直接文件或目录内首个 .zip）
    let zipPath = isFile(outZip) ? outZip : '';
    if (!zipPath && isDir(tmpDir)) {
      const hit = fs.readdirSync(tmpDir).find(f => /\.zip$/i.test(f));
      if (hit) zipPath = path.join(tmpDir, hit);
    }
    if (!zipPath) throw new Error('MinerU 未生成结果压缩包');

    emit({ stage: 'extract', message: '正在解包版面结构与文档插图…', pct: 97 });
    const entries = readZipEntries(zipPath);
    const middleBuf = entries.get('middle_json.json') || entries.get('middle.json');
    if (!middleBuf) throw new Error('MinerU 输出包缺少 middle_json.json');
    const middle = JSON.parse(middleBuf.toString('utf8'));

    const converted = convertMiddleJson(middle, entries, {
      sourceId: opts.sourceId,
      stripHeadersFooters: opts.stripHeadersFooters !== false,
      extractImages: opts.extractImages !== false,
      saveAttachment: opts.saveAttachment
    });

    emit({ stage: 'done', message: 'MinerU 解析完成', pct: 100 });
    return Object.assign(converted, {
      engine: 'mineru-' + tier,
      tier,
      elapsedMs: Date.now() - t0
    });
  } finally {
    if (activeJob === job) activeJob = null;
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
}

module.exports = {
  detect,
  resolveExecutable,
  readZipEntries,
  htmlTableToMarkdown,
  renderInlineSpans,
  convertMiddleJson,
  parseProgressLine,
  parseFile,
  cancel
};
