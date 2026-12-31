'use strict';

/**
 * 论据详情：一条文献 = 题录 + 原文（可 OCR 导入 / 精校）+ 若干子论据摘录。
 * 子论据可单独关联专题与史料，形成“文献 → 证据 → 史料”的链条。
 */

/* ---------------- 正文引注悬停提示 ---------------- */

let refTipEl = null;

function ensureRefTip() {
  if (refTipEl) return refTipEl;
  refTipEl = document.createElement('div');
  refTipEl.id = 'ref-tip';
  refTipEl.className = 'ref-tip';
  document.body.appendChild(refTipEl);
  return refTipEl;
}

function hideRefTip() {
  if (refTipEl) refTipEl.classList.remove('show');
}

function moveRefTip(x, y) {
  if (!refTipEl) return;
  const pad = 12;
  const r = refTipEl.getBoundingClientRect();
  let left = x + 14;
  let top = y + 16;
  if (left + r.width > window.innerWidth - pad) left = Math.max(pad, x - r.width - 14);
  if (top + r.height > window.innerHeight - pad) top = Math.max(pad, y - r.height - 12);
  refTipEl.style.left = left + 'px';
  refTipEl.style.top = top + 'px';
}

function refTipHtml(r) {
  const origin = { references: '文末', endnote: '尾注', footnote: '页脚' }[r.origin] || '';
  const meta = [r.authors, r.venue, r.year].filter(Boolean).join(' · ');
  const raw = String(r.raw || '');
  return `<div class="ref-tip-title">${esc(r.title || '（无题名）')}</div>` +
    `<div class="ref-tip-meta">${esc(meta || '（无作者 / 出版信息）')}</div>` +
    (origin ? `<div class="ref-tip-origin">来源：${origin}</div>` : '') +
    (raw ? `<div class="ref-tip-raw">${esc(raw.slice(0, 260))}${raw.length > 260 ? '…' : ''}</div>` : '');
}

function showRefTip(r, x, y) {
  const t = ensureRefTip();
  t.innerHTML = refTipHtml(r);
  t.classList.add('show');
  moveRefTip(x, y);
}

/** 参考文献编号 → 条目（优先看 raw 开头编号，退回引用顺序） */
function refsByNumber() {
  const map = new Map();
  const refs = views.evidenceDetail.refs || [];
  refs.forEach((r, i) => {
    let n = 0;
    const m = String(r.raw || '').match(/^\s*(?:\[(\d{1,3})\]|〔(\d{1,3})〕|【(\d{1,3})】|(\d{1,3})[.、])/);
    if (m) n = Number(m[1] || m[2] || m[3] || m[4]);
    if (!n) n = i + 1;
    if (!map.has(n)) map.set(n, r);
  });
  return map;
}

/** 注释编号 → 注释条目 */
function notesByMarker() {
  const map = new Map();
  const notes = (views.evidenceDetail.analysis && views.evidenceDetail.analysis.notes) || [];
  notes.forEach((n, i) => {
    const k = Number(n.marker) || i + 1;
    if (!map.has(k)) map.set(k, n);
  });
  return map;
}

function showNoteTip(n, x, y) {
  const t = ensureRefTip();
  t.innerHTML = `<div class="ref-tip-title">注释 [${esc(String(n.marker))}]</div>` +
    `<div class="ref-tip-note">${esc(n.text || '')}</div>`;
  t.classList.add('show');
  moveRefTip(x, y);
}

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';

/**
 * 只有知网 HTML 导入的正文才能确定 [n]/① 与文末条目的对应关系，才做悬停。
 * PDF / OCR / 手动录入的正文保持原样，注释只读取到列表里。
 */
function hoverableSource(d) {
  return /^知网 HTML 导入/.test(String((d && d.source) || ''));
}

/** 把阅读正文里的 [1] / ① 包成可悬停的标记 */
function decorateRefMarks(container) {
  const refMap = refsByNumber();
  const noteMap = notesByMarker();
  if (!refMap.size && !noteMap.size) return;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let node;
  while ((node = walker.nextNode())) nodes.push(node);
  const re = /\[(\d{1,3})\]|[①-⑳]/g;
  for (const textNode of nodes) {
    const parent = textNode.parentElement;
    if (!parent || parent.closest('.ref-mark, script, style, textarea')) continue;
    const text = textNode.nodeValue || '';
    re.lastIndex = 0;
    if (!re.test(text)) continue;
    re.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0;
    let hit = false;
    let m;
    while ((m = re.exec(text))) {
      const isRef = !!m[1];
      const n = isRef ? Number(m[1]) : CIRCLED.indexOf(m[0]) + 1;
      let kind = isRef ? 'ref' : 'note';
      let item = isRef ? refMap.get(n) : noteMap.get(n);
      // 统一注释模式：HTML 导入把参考文献与注释合并到「注释」，[n] 也走注释映射
      if (isRef && !item && !refMap.size) { item = noteMap.get(n); kind = 'note'; }
      if (!item) continue;
      hit = true;
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const span = document.createElement('span');
      span.className = 'ref-mark';
      span.dataset.ref = String(n);
      span.dataset.kind = kind;
      span.textContent = m[0];
      frag.appendChild(span);
      last = m.index + m[0].length;
    }
    if (!hit) continue;
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    textNode.parentNode.replaceChild(frag, textNode);
  }
}

window.addEventListener('scroll', hideRefTip, true);
window.addEventListener('hashchange', hideRefTip);

views.evidenceDetail = {
  draft: null,
  dirty: false,
  excerpts: [],
  sources: [],
  evidenceList: [],
  refs: [],
  analysis: null,
  topics: [],
  tabScroll: {},
  _saveTimer: null,
  _saveBadge: null,

  async render(el, ctx) {
    // 进入新的论据详情：不继承上一份文献的页签滚动位置
    views.evidenceDetail.tabScroll = {};
    if (views.evidenceDetail._saveTimer) { clearTimeout(views.evidenceDetail._saveTimer); views.evidenceDetail._saveTimer = null; }
    const isNew = ctx.id === 'new';
    const [topics, sourceList, evidenceList, prefs] = await Promise.all([
      api('topics:list'),
      api('sources:query', { kind: 'source' }),
      api('sources:query', { kind: 'evidence' }),
      api('settings:get').catch(() => ({}))
    ]);
    const rec = isNew
      ? { id: null, kind: 'evidence', title: '', docType: '论文', authors: '', year: '', venue: '', volume: '', citePages: '', doi: '', researchName: '', keywords: [], relatedSourceIds: [], topics: [], status: '未整理', body: '', note: '', log: [], addedAt: null, updatedAt: null, originalFile: '', ocr: null }
      : await api('sources:get', ctx.id);
    views.evidenceDetail.draft = JSON.parse(JSON.stringify(rec));
    views.evidenceDetail.dirty = false;
    views.evidenceDetail.topics = topics;
    views.evidenceDetail.sources = sourceList;
    views.evidenceDetail.evidenceList = evidenceList;
    views.evidenceDetail.excerpts = isNew ? [] : await api('evidence:excerpts', ctx.id);
    views.evidenceDetail.refs = isNew ? [] : await api('evidence:refs', ctx.id);
    views.evidenceDetail.analysis = isNew ? null : await api('evidence:analysis', ctx.id);

    const d = views.evidenceDetail.draft;
    const saveBadge = createSaveBadge(isNew ? 'unsaved' : 'saved');
    views.evidenceDetail._saveBadge = saveBadge;
    const markDirty = () => {
      views.evidenceDetail.dirty = true;
      saveBadge.set(d.id ? 'dirty' : 'unsaved', d.id ? '● 未保存' : '○ 未入库');
      if (views.evidenceDetail._saveTimer) clearTimeout(views.evidenceDetail._saveTimer);
      if (d.id && d.title.trim()) {
        views.evidenceDetail._saveTimer = setTimeout(() => views.evidenceDetail.save(false), 1200);
      }
    };

    const titleInp = h('input', { type: 'text', value: d.title, placeholder: '文献标题（论文题目 / 书名）', style: 'width:100%;font-size:20px;font-weight:600;font-family:inherit' });
    titleInp.addEventListener('input', () => { d.title = titleInp.value; markDirty(); });

    const nb = !isNew ? App.neighborOf('evidence', d.id) : { prev: '', next: '' };
    const pager = (!isNew && (nb.prev || nb.next)) ? h('span', { class: 'nav-pager' },
      h('button', { class: 'btn small', disabled: !nb.prev, title: '上一篇文献（Alt+←）', onclick: () => nb.prev && App.openEvidence(nb.prev) }, '‹ 上一篇'),
      h('button', { class: 'btn small', disabled: !nb.next, title: '下一篇文献（Alt+→）', onclick: () => nb.next && App.openEvidence(nb.next) }, '下一篇 ›')) : null;

    const head = h('div', { class: 'page-head' },
      h('div', { style: 'flex:1;min-width:320px' },
        h('div', { class: 'row', style: 'gap:8px;margin-bottom:4px' },
          h('h1', { style: 'margin:0' }, isNew ? '录入文献' : '论据详情'),
          saveBadge.el),
        h('div', { style: 'margin-top:8px' }, titleInp),
        h('div', { class: 'small muted', style: 'margin-top:6px' },
          isNew ? '保存后可继续录入子论据；也可从 PDF / 图像识别导入。' : `添加时间：${fmtTime(d.addedAt)} · 最后修改：${fmtTime(d.updatedAt)}`)),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => App.go('#/evidence') }, '← 返回论据库'),
        pager,
        (!isNew && d.originalFile) ? h('button', { class: 'btn', onclick: () => App.go('#/proof/' + d.id) }, '精校原文') : null,
        isNew ? null : h('button', { class: 'btn', onclick: () => views.evidenceDetail.exportMarkdown() }, '导出 Markdown'),
        h('button', { class: 'btn primary', title: '保存（Ctrl+S）', onclick: () => views.evidenceDetail.save(true) }, '保存'),
        isNew ? null : h('button', { class: 'btn danger', onclick: () => confirmModal('删除文献', `删除「${d.title || '未命名文献'}」及其全部子论据、原文与页框数据？`, async () => {
          views.evidenceDetail.dirty = false;
          if (views.evidenceDetail._saveTimer) { clearTimeout(views.evidenceDetail._saveTimer); views.evidenceDetail._saveTimer = null; }
          await api('sources:delete', [d.id]);
          toast('已删除');
          await App.refreshInfo();
          App.go('#/evidence');
        }) }, '删除')));

    /* ---------- 左：题录 ---------- */
    const field = (label, input) => h('div', { class: 'field' }, h('label', { class: 'fld' }, label), input);
    const typeSel = h('select', null, ['', '论文', '专著', '资料', '其他'].map(v => h('option', { value: v, selected: (d.docType || '') === v }, v || '未分类')));
    typeSel.addEventListener('change', () => { d.docType = typeSel.value; markDirty(); });
    const authorsInp = h('input', { type: 'text', value: d.authors || '', placeholder: '作者（多人用顿号分隔）' });
    authorsInp.addEventListener('input', () => { d.authors = authorsInp.value; markDirty(); });
    const researchInp = h('input', { type: 'text', value: d.researchName || '', placeholder: '自动识别的研究名称，可手动修改' });
    researchInp.addEventListener('input', () => { d.researchName = researchInp.value; markDirty(); });
    const yearInp = h('input', { type: 'text', value: d.year || '', placeholder: '年份，如 2024' });
    yearInp.addEventListener('input', () => { d.year = yearInp.value; markDirty(); });
    const venueInp = h('input', { type: 'text', value: d.venue || '', placeholder: '期刊 / 出版社 / 收藏机构' });
    venueInp.addEventListener('input', () => { d.venue = venueInp.value; markDirty(); });
    const volumeInp = h('input', { type: 'text', value: d.volume || '', placeholder: '卷期 / 版次' });
    volumeInp.addEventListener('input', () => { d.volume = volumeInp.value; markDirty(); });
    const pagesInp = h('input', { type: 'text', value: d.citePages || '', placeholder: '引用页码，如 12–18' });
    pagesInp.addEventListener('input', () => { d.citePages = pagesInp.value; markDirty(); });
    const doiInp = h('input', { type: 'text', value: d.doi || '', placeholder: 'DOI / 链接（可空）' });
    doiInp.addEventListener('input', () => { d.doi = doiInp.value; markDirty(); });

    // 专题 chips
    const topicBox = h('div', { class: 'topic-pick' });
    const renderTopics = () => {
      topicBox.innerHTML = '';
      const names = new Set(views.evidenceDetail.topics.map(t => t.name).concat(d.topics || []));
      names.forEach(name => {
        const on = (d.topics || []).includes(name);
        topicBox.appendChild(h('span', {
          class: 'chip' + (on ? ' on' : ''),
          onclick: () => {
            d.topics = on ? d.topics.filter(x => x !== name) : (d.topics || []).concat([name]);
            renderTopics(); markDirty();
          }
        }, (on ? '✓ ' : '') + name));
      });
      const nw = h('input', { type: 'text', placeholder: '＋ 新建专题', style: 'width:120px;padding:3px 8px;font-size:15px' });
      nw.addEventListener('keydown', async e => {
        if (e.key === 'Enter' && nw.value.trim()) {
          const name = nw.value.trim();
          try { await api('topics:save', { name }); } catch (err) { /* 已存在 */ }
          if (!(d.topics || []).includes(name)) d.topics = (d.topics || []).concat([name]);
          views.evidenceDetail.topics = await api('topics:list');
          renderTopics(); markDirty();
        }
      });
      topicBox.appendChild(nw);
    };
    renderTopics();

    // 关联史料：按钮打开弹窗，查看已关联 / 按专题、分类筛选 / 关键词检索
    const relSrcBtn = h('button', {
      class: 'btn small',
      onclick: () => views.evidenceDetail.relatedSourcesModal(() => { syncRelSrcBtn(); markDirty(); })
    }, '');
    const syncRelSrcBtn = () => {
      const n = (d.relatedSourceIds || []).length;
      relSrcBtn.textContent = n ? `关联史料（${n}）` : '添加关联史料…';
    };
    syncRelSrcBtn();

    const left = h('div', { class: 'card' },
      h('h3', null, '文献题录'),
      field('文献类型', typeSel),
      field('研究名称', researchInp),
      field('作者', authorsInp),
      h('div', { class: 'grid-2' },
        field('年份', yearInp),
        field('卷期 / 版次', volumeInp)),
      field('期刊 / 出版社 / 收藏机构', venueInp),
      field('引用页码', pagesInp),
      field('DOI / 链接', doiInp),
      field('所属专题', topicBox),
      field('关联史料', h('div', null,
        relSrcBtn,
        h('div', { class: 'small muted', style: 'margin-top:6px' },
          '点按钮查看已关联史料；在弹窗里可按专题、分类筛选或关键词检索全部史料，点选即关联，再点取消。'))),
      (!isNew && d.originalFile) ? h('div', { class: 'field' },
        h('label', { class: 'fld' }, 'OCR 原件'),
        h('div', { class: 'small muted', style: 'margin-bottom:6px' }, `${d.originalFile}${d.ocr && d.ocr.pages ? ` · ${/^mineru/i.test(d.ocr.engine || '') ? 'MinerU ' : ''}已识别 ${d.ocr.pages} 页` : ''}`),
        h('button', { class: 'btn small', onclick: () => App.go('#/proof/' + d.id) }, '对照原件精校 / 摘录')) : null,
      h('div', { class: 'small muted', style: 'margin-top:12px;line-height:2' },
        h('div', null, '添加时间：' + (d.addedAt || '保存后自动生成')),
        h('div', null, '最后修改：' + (d.updatedAt || '—')),
        h('div', null, '文献 ID：' + (d.id || '保存后生成'))));

    /* ---------- 右：原文 / 子论据 / 日志 ---------- */
    const tabs = h('div', { class: 'tabs' });
    const pane = h('div');
    const tabsBox = h('div', { class: 'card' });
    let cur = '';

    const bodyEditor = createRichEditor({
      value: d.bodyFlow || d.body || '',
      placeholder: '文献原文（可留空，之后用 OCR 导入或直接粘贴）…',
      onChange: text => { d.body = text; markDirty(); }
    });
    bodyEditor.el.classList.add('ev-reading');
    views.evidenceDetail._bodyEditor = bodyEditor;

    // 阅读视图：隐藏已经抽取到「引用文献」的脚注/文末参考文献，只保留论文正文
    const cleanPane = h('div', { class: 'ev-read' });
    let cleanMode = !!d.bodyRead;
    const renderClean = () => {
      const text = d.bodyRead || d.bodyFlow || d.body || '';
      if (!text.trim()) { cleanPane.innerHTML = ''; cleanPane.appendChild(h('div', { class: 'empty' }, '还没有原文，可点「编辑原文」粘贴或导入。')); return; }
      cleanPane.innerHTML = mdPreview(text);
      // 知网 HTML 导入：正文编号与文末条目一一对应，可悬停；PDF/OCR 正文不动
      if (hoverableSource(d)) decorateRefMarks(cleanPane);
    };
    cleanPane.addEventListener('mouseover', e => {
      if (!hoverableSource(d)) return;
      const mark = e.target && e.target.closest ? e.target.closest('.ref-mark') : null;
      if (!mark) return;
      const n = Number(mark.dataset.ref);
      const rr = mark.getBoundingClientRect();
      if (mark.dataset.kind === 'note') {
        const note = notesByMarker().get(n);
        if (note) showNoteTip(note, rr.left, rr.bottom);
      } else {
        const r = refsByNumber().get(n);
        if (r) showRefTip(r, rr.left, rr.bottom);
      }
    });
    cleanPane.addEventListener('mouseout', e => {
      if (!hoverableSource(d)) return;
      const mark = e.target && e.target.closest ? e.target.closest('.ref-mark') : null;
      if (!mark) return;
      const to = e.relatedTarget;
      if (!to || !to.closest || to.closest('.ref-mark') !== mark) hideRefTip();
    });
    cleanPane.addEventListener('mouseleave', hideRefTip);
    const viewBtn = h('button', { class: 'btn small' }, '');
    const modeTip = h('span', { class: 'small muted' }, '');
    const syncBodyView = () => {
      bodyEditor.el.style.display = cleanMode ? 'none' : '';
      cleanPane.style.display = cleanMode ? '' : 'none';
      viewBtn.textContent = cleanMode ? '编辑原文' : '按段阅读';
      modeTip.textContent = cleanMode ? '按段阅读：已隐藏引用文献/脚注原文' : '编辑模式：显示完整原文';
      if (cleanMode) renderClean();
    };
    viewBtn.addEventListener('click', async () => {
      if (cleanMode) { cleanMode = false; syncBodyView(); return; }
      // 从编辑状态回到阅读状态：先保存，再从主进程取回隐藏脚注/参考文献后的正文
      await views.evidenceDetail.save(false);
      if (d.id) {
        try {
          const fresh = await api('sources:get', d.id);
          d.bodyFlow = fresh.bodyFlow || d.bodyFlow;
          d.bodyRead = fresh.bodyRead || d.bodyRead;
        } catch (e) { /* 取不到就沿用旧值 */ }
      }
      cleanMode = true;
      syncBodyView();
    });
    const zoom = createFontZoomControl([cleanPane, bodyEditor.el], {
      initialPx: Number(prefs.bodyFontPx) || 17,
      defaultPx: 17,
      label: '字号'
    });
    const bodyBar = h('div', { class: 'ev-read-bar' },
      modeTip,
      h('span', { style: 'flex:1' }),
      zoom.bar,
      viewBtn);
    const bodyWrap = h('div', null, bodyBar, cleanPane, bodyEditor.el);
    syncBodyView();

    // 文献笔记：摘要已在正文顶部，这里只记阅读判断与附加信息（基金 / 作者简介）
    const noteEditor = h('textarea', {
      class: 'detail-body',
      style: 'width:100%',
      placeholder: '文献笔记：摘录要点、阅读判断或待办…'
    });
    noteEditor.value = d.note || '';
    noteEditor.addEventListener('input', () => {
      d.note = noteEditor.value;
      markDirty();
    });
    const notePane = h('div', null,
      h('div', { class: 'small muted', style: 'margin-bottom:6px' },
        '仅作阅读笔记，不会混入「文献原文」。'),
      noteEditor);

    const excerptPane = h('div');
    const renderExcerpts = () => {
      excerptPane.innerHTML = '';
      if (isNew) { excerptPane.appendChild(h('div', { class: 'empty' }, '保存文献后即可添加子论据。')); return; }
      if (!views.evidenceDetail.excerpts.length) {
        excerptPane.appendChild(h('div', { class: 'empty' }, '还没有子论据。可从精校原文逐行摘录，或点下方按钮手动添加。'));
      }
      const byId = new Map(views.evidenceDetail.sources.map(s => [s.id, s.title]));
      views.evidenceDetail.excerpts.forEach(ex => {
        excerptPane.appendChild(h('div', { class: 'ev-excerpt-card' },
          h('div', { class: 'ev-quote' }, ex.text),
          h('div', { class: 'ev-meta' },
            ex.page != null ? h('span', { class: 'ev-page' }, `第 ${ex.page} 页`) : null,
            (ex.topics || []).map(t => h('span', { class: 'tag topic' }, t)),
            (ex.sourceIds || []).map(id => h('span', {
              class: 'tag',
              style: byId.has(id) ? 'cursor:pointer' : '',
              title: byId.has(id) ? '点击查看该史料' : '',
              onclick: byId.has(id) ? () => App.openSource(id) : null
            }, byId.get(id) || id))),
          ex.note ? h('div', { class: 'small muted', style: 'margin-top:4px' }, ex.note) : null,
          h('div', { class: 'row', style: 'margin-top:6px' },
            h('button', { class: 'btn small', onclick: () => views.evidenceDetail.excerptModal(d.id, ex, () => views.evidenceDetail.refreshExcerpts()) }, '编辑'),
            h('button', { class: 'btn small danger', onclick: () => confirmModal('删除子论据', '删除这条子论据？不影响文献原文。', async () => {
              await api('evidence:deleteExcerpt', { sourceId: d.id, excerptId: ex.id });
              toast('已删除');
              views.evidenceDetail.refreshExcerpts();
            }) }, '删除'))));
      });
      excerptPane.appendChild(h('button', {
        class: 'btn primary small', style: 'margin-top:10px',
        onclick: () => views.evidenceDetail.excerptModal(d.id, null, () => views.evidenceDetail.refreshExcerpts())
      }, '＋ 新建子论据'));
    };
    views.evidenceDetail._renderExcerpts = renderExcerpts;
    views.evidenceDetail._excerptTab = null;

    const renderLog = () => {
      pane.innerHTML = '';
      const list = (d.log || []).slice().reverse();
      if (!list.length) pane.appendChild(h('div', { class: 'empty' }, '暂无操作记录。'));
      list.forEach(l => pane.appendChild(h('div', { class: 'log-line' },
        h('span', { class: 't' }, fmtTime(l.time)), l.action, l.detail ? h('span', { class: 'muted' }, ' · ' + l.detail) : null)));
    };

    /* ---------- 引用文献 / 自动识别 ---------- */
    const refPane = h('div');
    const targetMap = () => {
      const map = new Map();
      views.evidenceDetail.sources.forEach(x => map.set(x.id, Object.assign({ kind: 'source' }, x)));
      views.evidenceDetail.evidenceList.forEach(x => map.set(x.id, Object.assign({ kind: 'evidence' }, x)));
      return map;
    };
    const renderRefs = () => {
      refPane.innerHTML = '';
      const a = views.evidenceDetail.analysis;
      const refs = views.evidenceDetail.refs;
      const map = targetMap();

      refPane.appendChild(h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:8px' },
        h('div', null,
          h('strong', null, '自动识别题录与引用文献'),
          h('div', { class: 'small muted', style: 'margin-top:3px' },
            a ? `识别于 ${fmtTime(a.generatedAt)} · ${refs.length} 条引用${a.footnoteCount ? `（页脚 ${a.footnoteCount} 条）` : ''} · ${(a.topics || []).length} 个专题建议` : '尚未运行自动识别')),
        h('button', { class: 'btn small primary', onclick: () => views.evidenceDetail.runAnalysis() }, '重新自动识别')));

      if (a && (a.meta.researchName || (a.meta.keywords || []).length || (a.topics || []).length)) {
        refPane.appendChild(h('div', { class: 'ev-analysis' },
          h('div', { class: 'ev-meta' }, h('span', null, '研究名称：' + (a.meta.researchName || d.researchName || '—'))),
          (a.meta.keywords || []).length ? h('div', { class: 'ev-meta' },
            h('span', null, '关键词：'),
            a.meta.keywords.map(k => h('span', { class: 'tag' }, k))) : null,
          (a.topics || []).length ? h('div', { class: 'ev-meta' },
            h('span', null, '专题建议（点击采纳）：'),
            a.topics.map(t => h('span', {
              class: 'tag topic', style: 'cursor:pointer',
              title: `匹配度 ${Math.round(t.score * 100)}%`,
              onclick: async () => {
                if (!(d.topics || []).includes(t.name)) d.topics = (d.topics || []).concat([t.name]);
                renderTopics(); markDirty();
                await views.evidenceDetail.save(false);
                toast(`已加入专题「${t.name}」`);
              }
            }, `${t.name} ${Math.round(t.score * 100)}%`))) : null));
      }

      if (!refs.length) {
        refPane.appendChild(h('div', { class: 'empty' }, '未发现参考文献段。可在原文末尾保留「参考文献 / References」标题后重新识别；也可在子论据里手动录入。'));
      }

      refs.forEach((ref, idx) => {
        const target = ref.matchedId ? map.get(ref.matchedId) : null;
        const statusText = ref.status === 'ignored' ? '已忽略'
          : ref.status === 'created' ? '已收录'
            : (ref.matchedId ? '已匹配' : '未收录');
        const originText = ref.origin === 'footnote' ? '页脚' : ref.origin === 'endnote' ? '尾注' : '文末';
        refPane.appendChild(h('div', { class: 'ev-ref' },
          h('div', { class: 'ev-ref-head' },
            h('div', { style: 'flex:1;min-width:0' },
              h('div', { class: 'ev-ref-title' },
                h('span', { class: 'ev-ref-index' }, `[${idx + 1}]`),
                ref.title || ref.raw.slice(0, 60)),
              h('div', { class: 'ev-meta' },
                h('span', { class: 'tag' }, originText),
                ref.authors ? h('span', null, ref.authors) : null,
                ref.year ? h('span', null, ref.year) : null,
                ref.venue ? h('span', null, ref.venue) : null,
                target ? h('span', { style: 'color:var(--teal)' }, '→ ' + target.title) : null)),
            h('span', { class: 'ev-badge' + (ref.status === 'ignored' ? ' dim' : '') }, statusText)),
          h('details', { class: 'ev-ref-raw' },
            h('summary', null, '原始引文'),
            h('div', { class: 'small muted' }, ref.raw)),
          h('div', { class: 'row', style: 'margin-top:6px' },
            target ? h('button', {
              class: 'btn small', onclick: () => App.go((target.kind === 'evidence' ? '#/evidence/' : '#/source/') + target.id)
            }, '打开') : null,
            target ? h('button', {
              class: 'btn small', onclick: async () => {
                await api('evidence:updateRef', { sourceId: d.id, refId: ref.id, patch: { status: 'unmatched', matchedKind: '', matchedId: '' } });
                toast('已取消关联'); route();
              }
            }, '取消关联') : null,
            (!target && ref.status !== 'ignored') ? h('button', {
              class: 'btn small primary', onclick: async () => {
                try {
                  const created = await api('evidence:createFromRef', { sourceId: d.id, refId: ref.id });
                  toast('已收录为文献：' + created.title);
                  await App.refreshInfo();
                  route();
                } catch (e) { toast('收录失败：' + e.message, 'err'); }
              }
            }, '收录为文献') : null,
            (ref.status !== 'ignored') ? h('button', {
              class: 'btn small', onclick: () => views.evidenceDetail.linkModal(d.id, ref, () => route())
            }, '关联已有…') : null,
            h('button', {
              class: 'btn small', onclick: async () => {
                await api('evidence:updateRef', {
                  sourceId: d.id, refId: ref.id,
                  patch: { status: ref.status === 'ignored' ? 'unmatched' : 'ignored' }
                });
                route();
              }
            }, ref.status === 'ignored' ? '恢复' : '忽略'))));
      });
    };

    const commentPane = h('div');
    const noteMark = n => `[${n.marker}]`;
    const renderNotes = () => {
      commentPane.innerHTML = '';
      const notes = (views.evidenceDetail.analysis && views.evidenceDetail.analysis.notes) || [];
      if (!notes.length) {
        const old = /[①-⑳]/.test(String(d.body || '')) && !/(^|\n)\s*注释\s*(\n|$)/.test(String(d.body || ''));
        commentPane.appendChild(h('div', { class: 'empty' },
          old
            ? '没有解析到注释。可手动在正文末尾补一个「注释」段后在「引用文献」页签点「重新自动识别」。'
            : '没有解析到注释。可在「引用文献」页签点「重新自动识别」。'));
        return;
      }
      for (const n of notes) {
        commentPane.appendChild(h('div', { class: 'ev-excerpt-card' },
          h('div', { class: 'note-head' }, h('span', { class: 'note-mark' }, noteMark(n)), ' 注释'),
          h('div', { class: 'ev-quote' }, n.text)));
      }
    };

    const bodyScrollEl = () => (cleanMode ? cleanPane : bodyEditor.el);
    const saveTabScroll = () => {
      if (!cur) return;
      const rec = views.evidenceDetail.tabScroll[cur] || {};
      rec.outer = el.scrollTop;
      if (cur === 'body') rec.inner = bodyScrollEl().scrollTop;
      else if (cur === 'note') rec.inner = noteEditor.scrollTop;
      views.evidenceDetail.tabScroll[cur] = rec;
    };
    const restoreTabScroll = k => {
      const rec = views.evidenceDetail.tabScroll[k];
      requestAnimationFrame(() => {
        el.scrollTop = rec ? (rec.outer || 0) : 0;
        if (rec && k === 'body') bodyScrollEl().scrollTop = rec.inner || 0;
        if (rec && k === 'note') noteEditor.scrollTop = rec.inner || 0;
      });
    };

    const setTab = k => {
      if (k === cur) return;
      hideRefTip();
      saveTabScroll();
      cur = k;
      tabs.querySelectorAll('button').forEach(x => x.classList.remove('active'));
      const b = tabs.querySelector('[data-tab="' + k + '"]');
      if (b) b.classList.add('active');
      pane.innerHTML = '';
      if (k === 'body') pane.append(bodyWrap);
      else if (k === 'note') pane.appendChild(notePane);
      else if (k === 'excerpts') { pane.appendChild(excerptPane); renderExcerpts(); }
      else if (k === 'refs') { pane.appendChild(refPane); renderRefs(); }
      else if (k === 'notes') { pane.appendChild(commentPane); renderNotes(); }
      else renderLog();
      restoreTabScroll(k);
    };

    const refCount = views.evidenceDetail.refs.length;
    const noteCount = ((views.evidenceDetail.analysis && views.evidenceDetail.analysis.notes) || []).length;
    const tabDefs = [
      ['body', '文献原文'],
      ['note', '笔记'],
      ['excerpts', `子论据 ${views.evidenceDetail.excerpts.length}`]
    ];
    if (refCount) tabDefs.push(['refs', `引用文献 ${refCount}`]);
    if (noteCount) tabDefs.push(['notes', `注释 ${noteCount}`]);
    tabDefs.push(['log', '操作日志']);
    tabDefs.forEach(([k, t]) => {
      const b = h('button', { dataset: { tab: k }, class: k === cur ? 'active' : '', onclick: () => setTab(k) }, t);
      if (k === 'excerpts') views.evidenceDetail._excerptTab = b;
      tabs.appendChild(b);
    });
    tabsBox.append(tabs, pane);
    setTab('body');

    el.appendChild(head);
    el.appendChild(h('div', { class: 'detail-grid ev-detail-grid' }, left, tabsBox));
  },

  refreshExcerpts() {
    const d = views.evidenceDetail.draft;
    if (!d || !d.id) return;
    api('evidence:excerpts', d.id).then(list => {
      views.evidenceDetail.excerpts = list;
      if (views.evidenceDetail._excerptTab) views.evidenceDetail._excerptTab.textContent = `子论据 ${list.length}`;
      if (views.evidenceDetail._renderExcerpts) views.evidenceDetail._renderExcerpts();
      views.evidenceDetail.dirty = true;
    }).catch(() => {});
  },

  async runAnalysis() {
    const d = views.evidenceDetail.draft;
    if (!d || !d.id) { toast('请先保存文献，再运行自动识别', 'err'); return; }
    try {
      const ok = await views.evidenceDetail.save(false);
      if (!ok) { toast('请先填写文献标题并保存', 'err'); return; }
      const r = await api('evidence:analyze', d.id);
      const a = r.analysis || {};
      toast(`已识别 ${a.refs ? a.refs.length : 0} 条引用文献、${a.topics ? a.topics.length : 0} 个专题建议`);
      route();
    } catch (e) { toast('自动识别失败：' + e.message, 'err'); }
  },

  linkModal(sourceId, ref, onDone) {
    const inp = h('input', { type: 'search', placeholder: '搜索论据库 / 史料库标题…', style: 'width:100%' });
    const box = h('div', { class: 'ev-link-list' });
    const items = views.evidenceDetail.sources.map(x => Object.assign({ kind: 'source' }, x))
      .concat(views.evidenceDetail.evidenceList.map(x => Object.assign({ kind: 'evidence' }, x)))
      .filter(x => x.id !== sourceId);
    let close = null;
    const draw = () => {
      const kw = inp.value.trim().toLowerCase();
      box.innerHTML = '';
      const hit = items.filter(x => !kw || `${x.title} ${x.authors || ''} ${x.year || ''}`.toLowerCase().includes(kw));
      if (!hit.length) { box.appendChild(h('div', { class: 'empty' }, '没有匹配项。')); return; }
      hit.slice(0, 120).forEach(x => {
        box.appendChild(h('div', {
          class: 'ev-link-item',
          onclick: async () => {
            await api('evidence:updateRef', {
              sourceId, refId: ref.id,
              patch: { status: 'matched', matchedKind: x.kind, matchedId: x.id }
            });
            toast('已关联：' + x.title);
            if (close) close();
            if (onDone) onDone();
          }
        }, h('span', { class: 'ev-badge' }, x.kind === 'evidence' ? '文献' : '史料'),
          h('span', { style: 'flex:1' }, x.title),
          h('span', { class: 'small muted' }, [x.authors, x.year].filter(Boolean).join(' · '))));
      });
    };
    inp.addEventListener('input', debounce(draw, 150));
    close = openModal({
      title: '关联已有文献 / 史料',
      wide: true,
      body: h('div', null,
        h('p', { class: 'small muted' }, `引用条目：${ref.title || ref.raw.slice(0, 60)}`),
        inp, box),
      actions: [{ label: '取消' }]
    });
    draw();
  },

  async exportMarkdown() {
    const d = views.evidenceDetail.draft;
    if (!d || !d.id) { toast('请先保存文献，再导出', 'err'); return; }
    await views.evidenceDetail.save(false);
    try {
      const r = await api('sources:exportToFolder', { ids: [d.id], withHighlights: true });
      if (r && r.canceled) return;
      toast(`已导出 Markdown 到 ${r.dir}` + (r.assets ? `（含 ${r.assets} 张图）` : ''));
    } catch (e) {
      toast('导出失败：' + e.message, 'err');
    }
  },

  async flush() {
    if (views.evidenceDetail._saveTimer) { clearTimeout(views.evidenceDetail._saveTimer); views.evidenceDetail._saveTimer = null; }
    const d = views.evidenceDetail.draft;
    if (views.evidenceDetail.dirty && d && d.id && d.title.trim()) {
      await views.evidenceDetail.save(false);
    }
  },

  async save(explicit) {
    const d = views.evidenceDetail.draft;
    if (!d) return false;
    if (views.evidenceDetail._saveTimer) { clearTimeout(views.evidenceDetail._saveTimer); views.evidenceDetail._saveTimer = null; }
    if (!d.title.trim()) { if (explicit) toast('文献标题不能为空', 'err'); return false; }
    // 编辑器里显示的是按段排版后的正文；保存时一并落盘，旧记录也会因此升级
    if (views.evidenceDetail._bodyEditor) d.body = views.evidenceDetail._bodyEditor.getValue();
    if (views.evidenceDetail._saveBadge) views.evidenceDetail._saveBadge.set('saving');
    try {
      const saved = await api('sources:save', Object.assign({}, d, {
        kind: 'evidence',
        action: explicit ? '编辑论据' : '编辑论据（自动保存）'
      }));
      const wasNew = !d.id;
      d.id = saved.id;
      d.addedAt = saved.addedAt;
      d.updatedAt = saved.updatedAt;
      if (wasNew) {
        history.replaceState(null, '', '#/evidence/' + saved.id);
        await App.refreshInfo();
        toast('文献已保存');
        route();
      } else if (explicit) toast('已保存');
      views.evidenceDetail.dirty = false;
      if (views.evidenceDetail._saveBadge) views.evidenceDetail._saveBadge.set('saved');
      return true;
    } catch (e) {
      if (views.evidenceDetail._saveBadge) views.evidenceDetail._saveBadge.set('error');
      toast('保存失败：' + e.message, 'err');
      return false;
    }
  },

  /**
   * 关联史料弹窗：
   *   · 默认显示已关联史料，可逐条取消；
   *   · 点「添加史料」列出库内全部史料，可按专题、分类筛选并关键词检索；
   *   · 点一行即关联，再点同一行取消。
   */
  relatedSourcesModal(onChange) {
    const rec = views.evidenceDetail.draft;
    const all = (views.evidenceDetail.sources || []).slice();
    const byId = new Map(all.map(s => [s.id, s]));
    let view = 'linked';
    let keyword = '';
    let topic = '';
    let category = '';

    const linkedSet = () => new Set(rec.relatedSourceIds || []);
    const toggle = id => {
      const set = linkedSet();
      if (set.has(id)) set.delete(id); else set.add(id);
      rec.relatedSourceIds = Array.from(set);
      if (onChange) onChange();
    };
    const uniq = arr => Array.from(new Set(arr.filter(Boolean)))
      .sort((a, b) => String(a).localeCompare(String(b), 'zh'));
    const topics = uniq(all.flatMap(s => s.topics || []));
    const cats = uniq(all.flatMap(s => s.categories || []));
    const metaOf = s => [s.reignRaw, (s.categories || []).join(' / '), (s.topics || []).join('、')]
      .filter(Boolean).join(' · ');

    const countEl = h('span', { class: 'small muted' });
    const addBtn = h('button', {
      class: 'btn small primary',
      onclick: () => { view = 'picker'; sync(); search.focus(); }
    }, '＋ 添加史料');
    const backBtn = h('button', {
      class: 'btn small',
      onclick: () => { view = 'linked'; sync(); }
    }, '‹ 返回已关联');
    const head = h('div', { class: 'rel-head' }, countEl, h('span', { style: 'flex:1' }), addBtn, backBtn);

    const linkedList = h('div', { class: 'rel-list' });

    const search = h('input', {
      type: 'text',
      placeholder: '关键词：标题 / 出处 / 纪年 / 专题 / 分类…'
    });
    const topicSel = h('select', null, [h('option', { value: '' }, '全部专题')]
      .concat(topics.map(t => h('option', { value: t }, t))));
    const catSel = h('select', null, [h('option', { value: '' }, '全部分类')]
      .concat(cats.map(c => h('option', { value: c }, c))));
    const tools = h('div', { class: 'rel-tools' }, search, topicSel, catSel);
    const resultMeta = h('div', { class: 'small muted', style: 'margin:2px 2px 8px' });
    const resultList = h('div', { class: 'rel-list' });
    const picker = h('div', { class: 'rel-picker', style: 'display:none' }, tools, resultMeta, resultList);

    const rowOf = (s, linked) => h('div', { class: 'rel-row' + (linked ? ' on' : '') },
      h('div', { class: 'rel-check' }, linked ? '✓' : '＋'),
      h('div', { style: 'flex:1;min-width:0' },
        h('div', { class: 'rel-title' }, s.title || '（无标题）'),
        metaOf(s) ? h('div', { class: 'rel-meta' }, metaOf(s)) : null));

    const updateCount = () => { countEl.textContent = `已关联 ${linkedSet().size} 条`; };

    const renderLinked = () => {
      linkedList.innerHTML = '';
      const set = linkedSet();
      const rows = all.filter(s => set.has(s.id));
      rows.forEach(s => {
        const row = rowOf(s, true);
        const btn = h('button', {
          class: 'btn small',
          onclick: e => { e.stopPropagation(); toggle(s.id); renderLinked(); updateCount(); }
        }, '取消关联');
        row.appendChild(btn);
        linkedList.appendChild(row);
      });
      Array.from(set).filter(id => !byId.has(id)).forEach(id => {
        linkedList.appendChild(h('div', { class: 'rel-row' },
          h('div', { class: 'rel-check' }, '！'),
          h('div', { style: 'flex:1;min-width:0' },
            h('div', { class: 'rel-title' }, '史料已删除'),
            h('div', { class: 'rel-meta' }, id)),
          h('button', {
            class: 'btn small',
            onclick: e => { e.stopPropagation(); toggle(id); renderLinked(); updateCount(); }
          }, '移除')));
      });
      if (!linkedList.children.length) {
        linkedList.appendChild(h('div', { class: 'rel-empty' },
          '还没有关联史料。点「＋ 添加史料」从库内选择。'));
      }
    };

    const filtered = () => {
      const kw = keyword.trim().toLowerCase();
      return all.filter(s => {
        if (topic && !(s.topics || []).includes(topic)) return false;
        if (category && !(s.categories || []).some(c => c === category || c.startsWith(category + '/'))) return false;
        if (!kw) return true;
        return [s.title, s.source, s.reignRaw, s.authors, s.year, s.excerpt,
          (s.topics || []).join(' '), (s.categories || []).join(' ')]
          .map(x => String(x || '').toLowerCase()).join(' ').includes(kw);
      });
    };

    const MAX_PICKER_ROWS = 200;
    const renderPicker = () => {
      resultList.innerHTML = '';
      const rows = filtered();
      resultMeta.textContent = `共 ${rows.length} 条` +
        (rows.length > MAX_PICKER_ROWS ? ` · 仅显示前 ${MAX_PICKER_ROWS} 条，输入关键词缩小范围` : '') +
        (topic ? ` · 专题：${topic}` : '') + (category ? ` · 分类：${category}` : '') +
        (keyword.trim() ? ` · 关键词：${keyword.trim()}` : '');
      if (!rows.length) {
        resultList.appendChild(h('div', { class: 'rel-empty' },
          all.length ? '没有匹配的史料，试试更换关键词或筛选条件。' : '库内还没有史料。'));
        return;
      }
      rows.slice(0, MAX_PICKER_ROWS).forEach(s => {
        const row = rowOf(s, linkedSet().has(s.id));
        row.addEventListener('click', () => {
          toggle(s.id);
          const on = linkedSet().has(s.id);
          row.classList.toggle('on', on);
          const chk = row.querySelector('.rel-check');
          if (chk) chk.textContent = on ? '✓' : '＋';
          updateCount();
        });
        resultList.appendChild(row);
      });
    };

    const sync = () => {
      const pick = view === 'picker';
      updateCount();
      linkedList.style.display = pick ? 'none' : '';
      picker.style.display = pick ? '' : 'none';
      addBtn.style.display = pick ? 'none' : '';
      backBtn.style.display = pick ? '' : 'none';
      if (pick) renderPicker(); else renderLinked();
    };

    search.addEventListener('input', () => { keyword = search.value; renderPicker(); });
    topicSel.addEventListener('change', () => { topic = topicSel.value; renderPicker(); });
    catSel.addEventListener('change', () => { category = catSel.value; renderPicker(); });

    const root = h('div', { class: 'rel-src' }, head, linkedList, picker);
    sync();
    openModal({ title: '关联史料', wide: true, body: root, actions: [{ label: '完成', primary: true }] });
  },

  excerptModal(sourceId, ex, onDone) {
    const text = h('textarea', { rows: 7, placeholder: '粘贴或摘录原文…' });
    text.value = ex ? ex.text : '';
    const page = h('input', { type: 'number', min: 1, value: ex && ex.page != null ? ex.page : '', placeholder: '页码（可空）', style: 'width:120px' });
    const note = h('input', { type: 'text', value: ex ? ex.note || '' : '', placeholder: '一句话说明 / 你的判断（可空）' });
    const topicInp = h('input', { type: 'text', value: ex ? (ex.topics || []).join('；') : '', placeholder: '专题，多个用分号分隔（可空）' });

    // 可搜索的多选关联史料列表（替代原生 <select multiple>）
    const selectedSources = new Set((ex && ex.sourceIds) || []);
    const srcSearch = h('input', { type: 'text', placeholder: '筛选史料：标题 / 纪年 / 出处…', style: 'width:100%;margin-bottom:6px' });
    const srcCount = h('span', { class: 'small muted' });
    const srcList = h('div', { class: 'rel-list', style: 'max-height:190px' });
    const drawSources = () => {
      srcCount.textContent = `已选 ${selectedSources.size} 条`;
      srcList.innerHTML = '';
      const q = srcSearch.value.trim().toLowerCase();
      const rows = (views.evidenceDetail.sources || []).filter(s => {
        if (!q) return true;
        return `${s.title} ${s.reignRaw || ''} ${s.source || ''}`.toLowerCase().includes(q);
      });
      // 已选中的排在前面，便于查看与取消
      rows.sort((a, b) => (selectedSources.has(b.id) ? 1 : 0) - (selectedSources.has(a.id) ? 1 : 0));
      if (!rows.length) {
        srcList.appendChild(h('div', { class: 'rel-empty' }, '没有匹配的史料'));
        return;
      }
      rows.slice(0, 120).forEach(s => {
        const on = selectedSources.has(s.id);
        const row = h('div', {
          class: 'rel-row' + (on ? ' on' : ''),
          onclick: () => {
            if (selectedSources.has(s.id)) selectedSources.delete(s.id);
            else selectedSources.add(s.id);
            drawSources();
          }
        },
          h('div', { class: 'rel-check' }, on ? '✓' : '＋'),
          h('div', { style: 'flex:1;min-width:0' },
            h('div', { class: 'rel-title' }, s.title || '（无标题）'),
            s.reignRaw || s.source ? h('div', { class: 'rel-meta' }, [s.reignRaw, s.source].filter(Boolean).join(' · ')) : null));
        srcList.appendChild(row);
      });
    };
    srcSearch.addEventListener('input', drawSources);
    drawSources();

    openModal({
      title: ex ? '编辑子论据' : '新建子论据',
      wide: true,
      body: h('div', null,
        h('label', { class: 'fld' }, '引文'), text,
        h('div', { class: 'row', style: 'margin-top:10px' }, page,
          h('div', { style: 'flex:1' }, h('label', { class: 'fld' }, '说明'), note)),
        h('label', { class: 'fld', style: 'margin-top:10px' }, '关联专题（分号分隔）'), topicInp,
        h('div', { class: 'row', style: 'justify-content:space-between;margin-top:10px;margin-bottom:4px' },
          h('label', { class: 'fld', style: 'margin:0' }, '关联史料（点击勾选/取消）'), srcCount),
        srcSearch, srcList),
      actions: [
        { label: '取消' },
        {
          label: '保存', primary: true, onClick: async () => {
            if (!text.value.trim()) { toast('引文不能为空', 'err'); return false; }
            await api('evidence:saveExcerpt', {
              sourceId,
              id: ex ? ex.id : undefined,
              text: text.value.trim(),
              page: page.value,
              note: note.value.trim(),
              topics: topicInp.value.split(/[;；、,，]/).map(s => s.trim()).filter(Boolean),
              sourceIds: Array.from(selectedSources)
            });
            toast(ex ? '子论据已更新' : '已添加子论据');
            if (onDone) onDone();
          }
        }
      ]
    });
  }
};
