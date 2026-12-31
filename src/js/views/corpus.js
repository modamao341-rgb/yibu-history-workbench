'use strict';

/**
 * 古籍库：引用式管理用户自选的古籍语料文件夹，
 * 书目常驻、正文按需读取、全文检索走 bigram FTS5。
 *
 * 路由：
 *   #/corpus             书目与检索
 *   #/corpus/<bookId>    阅读器（?q=关键词&off=偏移）
 */
views.corpus = {
  state: { keyword: '', category: '', results: null, status: null, timer: null, busy: false, currentBook: null },

  async render(el, ctx) {
    this.state.epoch = (this.state.epoch || 0) + 1;
    if (ctx && ctx.id) return this.renderBook(el, ctx);
    this.state.currentBook = null;
    this.state.status = await api('corpus:status');
    this.renderSearch(el);
  },

  /* ---------------- 书目 / 检索 ---------------- */

  renderSearch(el) {
    const st = this.state;
    el.innerHTML = '';
    const statusBox = h('div', { class: 'card' });
    const resultBox = h('div');
    const categorySel = h('select', null, [h('option', { value: '' }, '全部类别')]);
    const kw = h('input', { type: 'search', value: st.keyword, placeholder: '全文检索：至少 2 个字（如 琉球、海防、册封）…' });

    const fillCategories = s => {
      const cats = (s && s.categories) || [];
      categorySel.innerHTML = '';
      categorySel.appendChild(h('option', { value: '' }, '全部类别'));
      for (const c of cats) categorySel.appendChild(h('option', { value: c.name }, `${c.name}（${c.count}）`));
      categorySel.value = st.category;
    };

    const drawStatus = s => {
      st.status = s;
      statusBox.innerHTML = '';
      const p = s.progress;
      const sizeMb = s.dbBytes ? (s.dbBytes / 1048576).toFixed(1) : '0';
      const running = p && p.running;
      statusBox.appendChild(h('div', { class: 'corpus-status' },
        h('div', null,
          h('div', { class: 'small muted' }, '语料目录'),
          h('div', { class: 'corpus-path', title: s.sourceRoot || '' }, s.sourceRoot || '（尚未设置）')),
        h('div', null,
          h('div', { class: 'small muted' }, '书目'),
          h('div', { class: 'corpus-num' }, `${s.books || 0} 本`)),
        h('div', null,
          h('div', { class: 'small muted' }, '已建全文索引'),
          h('div', { class: 'corpus-num' }, `${s.indexed || 0} 本`)),
        h('div', null,
          h('div', { class: 'small muted' }, '索引大小'),
          h('div', { class: 'corpus-num' }, `${sizeMb} MB`))));

      if (running) {
        const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
        statusBox.appendChild(h('div', { class: 'corpus-progress' },
          h('div', { class: 'corpus-progress-head' },
            h('span', null, `正在建索引：${p.done} / ${p.total} 本 · ${p.segments || 0} 段`),
            h('span', null, pct + '%')),
          h('div', { class: 'corpus-bar' }, h('div', { class: 'corpus-bar-in', style: `width:${pct}%` }))));
      } else if (p && p.error) {
        statusBox.appendChild(h('div', { class: 'small', style: 'color:var(--danger);margin-top:8px' }, '索引任务失败：' + p.error));
      }
      fillCategories(s);
      this.startPoll(el, drawStatus);
    };

    drawStatus(st.status);

    const btnRoot = h('button', {
      class: 'btn', onclick: async () => {
        try {
          const s = await api('corpus:pickRoot');
          if (s && s.canceled) return;
          toast(`已设置语料目录，扫描到 ${s.books || 0} 本`);
          drawStatus(s);
          doSearch();
        } catch (e) { toast('设置失败：' + e.message, 'err'); }
      }
    }, '选择语料文件夹');

    const btnImport = h('button', {
      class: 'btn', onclick: async () => {
        if (st.busy) return;
        st.busy = true;
        btnImport.disabled = true;
        const old = btnImport.textContent;
        btnImport.textContent = '正在扫描书目…';
        try {
          const s = await api('corpus:import');
          drawStatus(s);
          toast(`书目已更新：${s.books} 本`);
          doSearch();
        } catch (e) {
          toast('导入失败：' + e.message, 'err');
        } finally {
          st.busy = false;
          btnImport.disabled = false;
          btnImport.textContent = old;
        }
      }
    }, '导入 / 更新书目');

    const btnIndex = h('button', {
      class: 'btn primary', onclick: () => {
        const s = st.status || {};
        const run = rebuild => {
          btnIndex.disabled = true;
          btnIndex.textContent = '建索引中…';
          const p = { rebuild };
          api('corpus:index', p).then(r => {
            drawStatus(r);
            toast(`索引完成：${r.indexed} 本 · ${r.build ? r.build.segments : 0} 段`);
            doSearch();
          }).catch(e => toast('建索引失败：' + e.message, 'err'))
            .finally(() => { btnIndex.disabled = false; btnIndex.textContent = '建立 / 重建全文索引'; });
        };
        if (s.indexed > 0) {
          confirmModal('重建全文索引', `当前已有 ${s.indexed} 本索引。重建会清空并重新扫描当前语料全文，期间可正常阅读书目。继续？`, () => run(true));
        } else {
          run(false);
        }
      }
    }, '建立 / 重建全文索引');

    const btnManage = h('button', {
      class: 'btn', onclick: () => this.manageFolders(async () => {
        try {
          const s = await api('corpus:status');
          drawStatus(s);
          doSearch();
        } catch (e) { /* ignore */ }
      })
    }, '管理文件夹');

    el.appendChild(h('div', { class: 'page-head' },
      h('div', null,
        h('h1', null, '古籍库'),
        h('div', { class: 'desc' }, '自由选择本地古籍文件夹（引用式导入，不改动原始文件）。书目常驻，全文检索用本地 bigram 索引；选中文字可直接摘录为史料。')),
      h('div', { class: 'row' }, btnRoot, btnManage, btnImport, btnIndex)));

    el.appendChild(statusBox);

    const doSearch = () => {
      st.keyword = kw.value.trim();
      st.category = categorySel.value;
      resultBox.innerHTML = '';
      const loading = h('div', { class: 'empty' }, '检索中…');
      resultBox.appendChild(loading);
      api('corpus:search', { keyword: st.keyword, category: st.category })
        .then(r => {
          st.results = r;
          this.renderResults(resultBox, r);
          if (r.hint) toast(r.hint);
        })
        .catch(e => { resultBox.innerHTML = ''; resultBox.appendChild(h('div', { class: 'empty' }, '检索失败：' + e.message)); });
    };

    kw.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });
    categorySel.addEventListener('change', doSearch);

    el.appendChild(h('div', { class: 'card', style: 'padding:10px 14px' },
      h('div', { class: 'row' }, kw, categorySel,
        h('button', { class: 'btn', onclick: doSearch }, '检索'),
        h('span', { class: 'small muted' }, '书名/作者始终匹配；全文索引建好后可检索正文。'))));

    el.appendChild(resultBox);
    doSearch();
  },

  /** 管理文件夹：按目录删除书目（不动原始文件），重新导入可正常收录 */
  async manageFolders(onChange) {
    const box = h('div', { class: 'folder-manage' });
    const render = async () => {
      const list = await api('corpus:folders');
      box.innerHTML = '';
      box.appendChild(h('p', { class: 'small muted', style: 'line-height:1.8;margin:0 0 10px' },
        '删除只移除书目与检索入口，不改动原始 .txt；之后重新「导入 / 更新书目」会正常收录。索引占用空间会在「重建全文索引」时回收。'));
      if (!list.length) {
        box.appendChild(h('div', { class: 'empty' }, '还没有可管理的文件夹。'));
        return;
      }
      const wrap = h('div', { class: 'folder-list' });
      list.forEach(f => {
        wrap.appendChild(h('div', { class: 'folder-row' },
          h('div', { class: 'folder-path', style: `padding-left:${Math.max(0, f.depth) * 16}px` },
            h('span', null, f.path)),
          h('span', { class: 'folder-count' }, `${f.count} 本`),
          h('button', {
            class: 'btn small danger',
            onclick: () => {
              confirmModal('删除文件夹书目', `将删除「${f.path}」下 ${f.count} 本书目；原始 .txt 不会被删除，之后重新导入会再次收录。继续？`, async () => {
                try {
                  const s = await api('corpus:deleteFolder', { path: f.path });
                  toast(`已删除 ${s.result.books} 本：「${f.path}」`);
                  await render();
                  if (onChange) await onChange();
                } catch (e) { toast('删除失败：' + e.message, 'err'); }
              });
            }
          }, '删除整个文件夹')));
      });
      box.appendChild(wrap);
    };
    await render();
    openModal({ title: '管理文件夹', wide: true, body: box, actions: [{ label: '关闭' }] });
  },

  renderResults(box, r) {
    box.innerHTML = '';
    const books = (r && r.books) || [];
    if (!books.length) {
      box.appendChild(h('div', { class: 'empty' },
        r && r.indexed ? '没有命中。可以换个词，或检查类别筛选。' : '书目还是空的——先「导入 / 更新书目」，再「建立全文索引」。'));
      return;
    }
    box.appendChild(h('div', { class: 'small muted', style: 'margin:8px 2px' },
      `${r.total || books.length} 本` + (r.fullText ? '（含全文命中）' : '') + ` · ${r.ms || 0} ms`));
    for (const b of books) {
      const item = h('div', { class: 'lib-item corpus-book', onclick: () => App.go(`#/corpus/${b.id}${this.state.keyword ? '?q=' + encodeURIComponent(this.state.keyword) : ''}`) },
        h('div', { class: 'li-main' },
          h('div', { class: 'corpus-book-head' },
            h('div', { class: 'li-title' }, b.title),
            h('span', { class: 'ev-badge' }, b.category || '未分类')),
          h('div', { class: 'ev-meta' },
            b.author ? h('span', null, (b.dynasty ? b.dynasty + ' · ' : '') + b.author) : null,
            h('span', null, `${Math.round((b.chars || 0) / 10000)} 万字`)),
          ...(b.snippets || []).map(s => h('div', { class: 'corpus-snippet', html: this.highlight(s.text, this.state.keyword) }))));
      box.appendChild(item);
    }
  },

  highlight(text, q) {
    const e = esc(text || '');
    if (!q) return e;
    const eq = esc(q);
    if (!eq) return e;
    return e.split(eq).join(`<mark>${eq}</mark>`);
  },

  startPoll(el, drawStatus) {
    const st = this.state;
    const epoch = st.epoch;
    if (st.timer) { clearInterval(st.timer); st.timer = null; }
    st.timer = setInterval(async () => {
      if (epoch !== st.epoch || !String(location.hash || '').startsWith('#/corpus')) {
        clearInterval(st.timer); st.timer = null; return;
      }
      try {
        const s = await api('corpus:status');
        if (epoch !== st.epoch) { clearInterval(st.timer); st.timer = null; return; }
        drawStatus(s);
        if (!s.progress || !s.progress.running) { clearInterval(st.timer); st.timer = null; }
      } catch (e) { /* 忽略轮询错误 */ }
    }, 1200);
  },

  /* ---------------- 阅读器 ---------------- */

  async renderBook(el, ctx) {
    const id = ctx.id;
    const q = ctx.params.q || '';
    const off = Number(ctx.params.off || 0);
    let data;
    try {
      data = await api('corpus:book', { id, offset: off, len: 40000 });
    } catch (e) {
      el.appendChild(h('div', { class: 'card' }, h('p', { class: 'muted' }, '打开失败：' + e.message)));
      return;
    }
    const b = data.book;
    this.state.currentBook = b;
    el.innerHTML = '';
    const selBtn = h('button', {
      class: 'btn primary',
      onmousedown: e => e.preventDefault(),   // 保住正文选区
      onclick: () => this.excerpt(b)
    }, '摘录选中文字为史料');
    const fullBtn = h('button', {
      class: 'btn', onclick: async () => {
        if ((b.chars || 0) > 500000) { toast('本书超过 50 万字，请改用摘录', 'err'); return; }
        try {
          const r = await api('corpus:fullText', { id: b.id });
          const rec = await api('sources:save', {
            kind: 'source',
            title: r.book.title,
            authors: r.book.author || '',
            source: this.sourceLine(r.book),
            body: r.text,
            status: '未整理'
          });
          await App.refreshInfo().catch(() => {});
          toast('已收录为史料：' + (rec.title || b.title));
        } catch (e) { toast('收录失败：' + e.message, 'err'); }
      }
    }, '整本收录为史料');

    const prev = h('button', {
      class: 'btn small', disabled: data.offset <= 0,
      onclick: () => App.go(`#/corpus/${id}${data.offset > 0 ? '?off=' + Math.max(0, data.offset - 40000) : ''}`)
    }, '上一段');
    const next = h('button', {
      class: 'btn small', disabled: data.offset + data.text.length >= data.total,
      onclick: () => App.go(`#/corpus/${id}?off=${data.offset + data.text.length}`)
    }, '下一段');

    el.appendChild(h('div', { class: 'page-head' },
      h('div', { style: 'flex:1;min-width:320px' },
        h('h1', null, b.title),
        h('div', { class: 'small muted', style: 'margin-top:4px' },
          [b.dynasty, b.author].filter(Boolean).join(' · ') + (b.author ? '　' : '') +
          `${b.category || ''} · ${Math.round((b.chars || 0) / 10000)} 万字 · 第 ${data.offset + 1}–${data.offset + data.text.length} 字`)),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => App.go('#/corpus') }, '返回古籍库'),
        prev, next, selBtn, fullBtn)));

    const prefs = await api('settings:get').catch(() => ({}));
    const textBox = h('div', { class: 'corpus-text', html: this.highlight(data.text, q) });
    const zoom = createFontZoomControl(textBox, {
      initialPx: Number(prefs.bodyFontPx) || 17,
      defaultPx: 17,
      label: '阅读字号'
    });
    const footBar = h('div', { class: 'row', style: 'padding:10px 18px;border-top:1px solid var(--line);justify-content:space-between' },
      zoom.bar,
      h('span', { class: 'small muted' }, '提示：选中文字可直接点上方「摘录选中文字为史料」或右键添加'));
    el.appendChild(h('div', { class: 'card', style: 'padding:0' }, textBox, footBar));
    const mark = textBox.querySelector('mark');
    if (mark) setTimeout(() => { try { mark.scrollIntoView({ block: 'center' }); } catch (e) {} }, 60);
  },

  sourceLine(b) {
    return `《${b.title}》${b.author ? '，' + (b.dynasty ? b.dynasty + '·' : '') + b.author : ''}` +
      (b.category ? `，${b.category}` : '') + '（古籍库）';
  },

  async excerpt(b) {
    const sel = String(window.getSelection ? window.getSelection() : '').trim();
    if (!sel) { toast('请先在正文中选中要摘录的文字', 'err'); return; }
    if (sel.length > 50000) { toast('选区过长，请分段摘录', 'err'); return; }
    const firstLine = sel.split(/\r?\n/).map(x => x.trim()).filter(Boolean)[0] || b.title;
    const title = firstLine.length > 32 ? firstLine.slice(0, 32) + '…' : firstLine;
    try {
      const rec = await api('sources:save', {
        kind: 'source',
        title,
        authors: b.author || '',
        source: this.sourceLine(b),
        body: sel,
        status: '未整理'
      });
      await App.refreshInfo().catch(() => {});
      toast('已摘录为史料：' + (rec.title || title));
    } catch (e) {
      toast('摘录失败：' + e.message, 'err');
    }
  }
};
