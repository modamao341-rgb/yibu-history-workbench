'use strict';

views.library = {
  state: {
    keyword: '', scope: 'all', status: '全部', topic: '', category: '',
    yearFrom: '', yearTo: '', sort: 'addedDesc', selected: new Set()
  },

  async render(el, ctx) {
    const st = views.library.state;
    if (ctx.params.q != null) st.keyword = ctx.params.q;
    if (App.search.keyword) { st.keyword = App.search.keyword; st.scope = App.search.scope || 'all'; App.search = { keyword: '', scope: 'all' }; }

    const [topics, all] = await Promise.all([api('topics:list'), api('sources:query', {})]);
    const catSet = new Set();
    all.forEach(s => s.categories.forEach(c => catSet.add(c)));
    const categories = Array.from(catSet).sort();

    const toolbar = h('div', { class: 'lib-toolbar card', style: 'padding:12px 14px' });
    const kw = h('input', { type: 'search', value: st.keyword, placeholder: '关键词：年号 / 出处 / 正文 / 笔记…' });
    kw.addEventListener('input', debounce(() => { st.keyword = kw.value.trim(); views.library.reload(listBox, st); }, 350));

    const scopeSel = h('select', null,
      [['all', '全部字段'], ['reign', '年号纪年'], ['ce', '公历纪年'], ['source', '出处'], ['category', '分类'], ['topic', '专题'], ['body', '正文'], ['note', '笔记']]
        .map(([v, t]) => h('option', { value: v, selected: st.scope === v }, t)));
    scopeSel.addEventListener('change', () => { st.scope = scopeSel.value; views.library.reload(listBox, st); });

    const statusSel = h('select', null, ['全部', '未整理', '待考证', '已批注', '已结题'].map(v => h('option', { value: v, selected: st.status === v }, v)));
    statusSel.addEventListener('change', () => { st.status = statusSel.value; views.library.reload(listBox, st); });

    const topicSel = h('select', null, [h('option', { value: '' }, '全部专题')].concat(topics.map(t => h('option', { value: t.name, selected: st.topic === t.name }, `${t.name}（${t.count}）`))));
    topicSel.addEventListener('change', () => { st.topic = topicSel.value; views.library.reload(listBox, st); });

    const catSel = h('select', null, [h('option', { value: '' }, '全部分类')].concat(categories.map(c => h('option', { value: c, selected: st.category === c }, c))));
    catSel.addEventListener('change', () => { st.category = catSel.value; views.library.reload(listBox, st); });

    const yf = h('input', { type: 'number', value: st.yearFrom, placeholder: '起始公历', style: 'width:96px' });
    const yt = h('input', { type: 'number', value: st.yearTo, placeholder: '截止公历', style: 'width:96px' });
    const applyYear = () => { st.yearFrom = yf.value; st.yearTo = yt.value; views.library.reload(listBox, st); };
    yf.addEventListener('change', applyYear);
    yt.addEventListener('change', applyYear);

    const sortSel = h('select', null,
      [['addedDesc', '按添加时间'], ['ceAsc', '按公历升序'], ['ceDesc', '按公历降序'], ['updatedDesc', '按最近修改']]
        .map(([v, t]) => h('option', { value: v, selected: st.sort === v }, t)));
    sortSel.addEventListener('change', () => { st.sort = sortSel.value; views.library.reload(listBox, st); });

    const activeFilters = () => [
      st.keyword,
      st.scope !== 'all',
      st.status !== '全部',
      st.topic,
      st.category,
      st.yearFrom !== '' && st.yearFrom != null,
      st.yearTo !== '' && st.yearTo != null
    ].filter(Boolean).length;

    const resetBtn = h('button', {
      class: 'btn small filter-reset',
      type: 'button',
      style: 'display:none',
      onclick: () => {
        st.keyword = ''; st.scope = 'all'; st.status = '全部';
        st.topic = ''; st.category = ''; st.yearFrom = ''; st.yearTo = '';
        kw.value = ''; scopeSel.value = 'all'; statusSel.value = '全部';
        topicSel.value = ''; catSel.value = ''; yf.value = ''; yt.value = '';
        syncReset();
        views.library.reload(listBox, st);
      }
    }, '重置筛选');

    const syncReset = () => {
      const n = activeFilters();
      resetBtn.style.display = n ? '' : 'none';
      resetBtn.textContent = `重置筛选（${n}）`;
    };
    views.library._syncReset = syncReset;

    toolbar.append(kw, scopeSel, statusSel, topicSel, catSel,
      h('span', { class: 'small muted' }, '公历'), yf, h('span', { class: 'small muted' }, '–'), yt, sortSel, resetBtn);
    syncReset();

    const listBox = h('div', { class: 'card', style: 'padding:0' });
    el.appendChild(h('div', { class: 'page-head' },
      h('div', null, h('h1', null, '史料库'), h('div', { class: 'desc' }, '按年号、公历、出处、分类、专题、正文与笔记关键词全库检索；支持时间范围批量筛选与批量操作。')),
      h('div', { class: 'row' },
        h('button', { class: 'btn', title: '选择 PDF 或图片，识别后自动入库（可精校）', onclick: () => OcrImport.start() }, '＋ 导入 PDF / 图像'),
        h('button', { class: 'btn primary', onclick: () => App.openSource('new') }, '＋ 新建史料'))
    ));
    el.appendChild(toolbar);
    el.appendChild(listBox);

    /* 右下角「返回顶部」：滚动一段距离后才出现 */
    mountToTop(el, document.getElementById('view'), '_libToTop');

    // 只有「从详情返回」这一次才定位；此后筛选、批量操作都不再跳动
    const focusId = App.returnToId || '';
    App.returnToId = '';
    await views.library.reload(listBox, st, focusId, topics);
  },

  /** 从详情返回史料库时，把刚才看的那条滚到视野中间 */
  scrollToItem(view, id) {
    const item = Array.from(view.querySelectorAll('.lib-item')).find(x => x.dataset.id === id);
    if (!item) return;
    const vr = view.getBoundingClientRect();
    const ir = item.getBoundingClientRect();
    const top = view.scrollTop + (ir.top - vr.top) - Math.max(0, (vr.height - ir.height) / 2);
    view.scrollTop = Math.max(0, top);
    item.classList.add('li-focus');
    setTimeout(() => item.classList.remove('li-focus'), 1700);
  },

  async reload(listBox, st, focusId, listTopics) {
    if (typeof views.library._syncReset === 'function') views.library._syncReset();
    const list = await api('sources:query', {
      keyword: st.keyword, scope: st.scope, status: st.status,
      topic: st.topic || null, category: st.category || null,
      yearFrom: st.yearFrom, yearTo: st.yearTo, sort: st.sort
    });
    App.navList.source = list.map(s => s.id);
    listBox.innerHTML = '';
    const listIds = new Set(list.map(s => s.id));
    st.selected = new Set([...st.selected].filter(id => listIds.has(id)));

    const batch = h('div', { class: 'batch-bar' });
    const renderBatch = () => {
      batch.innerHTML = '';
      const n = st.selected.size;
      batch.appendChild(h('span', { class: 'small' }, `已选 ${n} 条`));
      if (!n) return;
      batch.append(
        h('button', { class: 'btn small', onclick: () => views.library.exportModal(Array.from(st.selected)) }, '导出为 Markdown'),
        h('button', { class: 'btn small', onclick: () => views.library.statusModal(listBox, st) }, '批量改状态'),
        h('button', { class: 'btn small', onclick: () => views.library.topicModal(listBox, st, topics) }, '归入专题'),
        h('button', { class: 'btn small', onclick: () => views.library.categoryModal(listBox, st) }, '批量改分类'),
        h('button', { class: 'btn small danger', onclick: () => confirmModal('删除史料', `确定删除选中的 ${n} 条史料？文件将从磁盘移除，不可撤销。`, async () => {
          await api('sources:delete', Array.from(st.selected));
          st.selected.clear();
          toast('已删除');
          await App.refreshInfo();
          views.library.reload(listBox, st);
        }) }, '删除')
      );
    };

    const topics = listTopics || await api('topics:list');

    const allBox = h('input', { type: 'checkbox', title: '全选' });
    allBox.addEventListener('change', () => {
      st.selected = allBox.checked ? new Set(list.map(s => s.id)) : new Set();
      listBox.querySelectorAll('.lib-item input[type=checkbox]').forEach(c => { c.checked = allBox.checked; });
      renderBatch();
    });

    listBox.appendChild(h('div', { class: 'lib-toolbar', style: 'padding:10px 18px;border-bottom:1px solid var(--line);margin-bottom:0' },
      allBox, h('span', { class: 'small muted' }, `共 ${list.length} 条结果`)));
    listBox.appendChild(batch);
    renderBatch();

    if (!list.length) {
      listBox.appendChild(h('div', { class: 'empty' }, '没有符合条件的史料。'));
      return;
    }

    const makeRow = s => {
      const cb = h('input', { type: 'checkbox', checked: st.selected.has(s.id) });
      cb.addEventListener('click', e => e.stopPropagation());
      cb.addEventListener('change', () => {
        if (cb.checked) st.selected.add(s.id); else st.selected.delete(s.id);
        renderBatch();
      });
      return h('div', { class: 'lib-item', dataset: { id: s.id }, onclick: () => App.openSource(s.id) },
        cb,
        h('div', { class: 'li-main' },
          h('div', { class: 'li-title' }, ...highlightKeywordNodes(s.title, st.keyword), ' ', statusBadge(s.status)),
          h('div', { class: 'li-excerpt' }, ...highlightKeywordNodes(s.excerpt, st.keyword)),
          h('div', { class: 'li-meta' },
            h('span', null, s.reignRaw || '纪年未填'),
            s.ceYear != null ? h('span', null, ceLabel(s)) : null,
            s.lunarText ? h('span', null, '农历 ' + s.lunarText) : null,
            s.source ? h('span', null, s.source) : null,
            s.hasOcr ? h('span', { style: 'color:var(--teal);font-weight:500' }, 'OCR 原件') : null,
            h('span', null, '添加 ' + fmtTime(s.addedAt)),
            h('span', null, s.hasNote ? '✓ 有笔记' : '· 无笔记')),
          h('div', null,
            s.topics.map(t => h('span', { class: 'tag topic' }, t)),
            s.categories.map(c => h('span', { class: 'tag' }, c))))
      );
    };

    // 大量结果分批渲染：先出首屏，再逐帧追加，避免一次插入几千行卡住界面
    views.library._gen = (views.library._gen || 0) + 1;
    const gen = views.library._gen;
    const CHUNK = 80;
    const focusIdx = focusId ? list.findIndex(s => s.id === focusId) : -1;
    let cursor = 0;
    const addRows = until => {
      if (views.library._gen !== gen || !listBox.isConnected) return;
      const end = Math.min(until, list.length);
      for (; cursor < end; cursor++) listBox.appendChild(makeRow(list[cursor]));
      if (cursor < list.length) setTimeout(() => addRows(cursor + CHUNK), 16);
    };
    addRows(Math.max(CHUNK, focusIdx + 1));
    if (focusId) views.library.scrollToItem(document.getElementById('view'), focusId);
  },

  async exportModal(ids) {
    const settings = await api('settings:get');
    const cb = h('input', { type: 'checkbox', checked: !!settings.exportWithHighlights });
    openModal({
      title: `导出 ${ids.length} 条史料`,
      body: h('div', null,
        h('p', { class: 'muted small' }, '将导出标准 Markdown 文件（含元数据 + 史料原文 + 附属笔记 + 操作日志），可跨软件打开与学术归档。'),
        h('label', { class: 'row' }, cb, ' 导出时保留原文高亮标记（==文本{人物}== 形式）')),
      actions: [
        { label: '取消' },
        {
          label: '选择文件夹并导出', primary: true, onClick: async close => {
            const r = await api('sources:exportToFolder', { ids, withHighlights: cb.checked });
            if (r && r.canceled) return false;
            toast(`已导出 ${r.count} 条到 ${r.dir}` + (r.assets ? `，含 ${r.assets} 张图` : ''));
          }
        }
      ]
    });
  },

  async statusModal(listBox, st) {
    const sel = h('select', null, ['未整理', '待考证', '已批注', '已结题'].map(v => h('option', { value: v }, v)));
    openModal({
      title: '批量修改状态',
      body: h('div', null, h('label', { class: 'fld' }, '目标状态'), sel),
      actions: [
        { label: '取消' },
        {
          label: '应用', primary: true, onClick: async () => {
            const n = await api('sources:bulkEdit', { ids: Array.from(st.selected), patch: { status: sel.value } });
            toast(`已更新 ${n} 条史料状态`);
            views.library.reload(listBox, st);
          }
        }
      ]
    });
  },

  async topicModal(listBox, st, topics) {
    const sel = h('select', null, topics.map(t => h('option', { value: t.name }, `${t.name}（${t.count} 条）`)));
    const nw = h('input', { type: 'text', placeholder: '或输入新专题名称…' });
    openModal({
      title: '归入专题',
      body: h('div', null,
        h('label', { class: 'fld' }, '选择已有专题'), sel,
        h('label', { class: 'fld', style: 'margin-top:10px' }, '新建专题'), nw,
        h('p', { class: 'small muted' }, '一史料可同时归属任意多个专题。')),
      actions: [
        { label: '取消' },
        {
          label: '归入', primary: true, onClick: async () => {
            const topic = nw.value.trim() || sel.value;
            if (!topic) return false;
            const n = await api('topics:assign', { ids: Array.from(st.selected), topic, add: true });
            toast(`已将 ${n} 条史料归入「${topic}」`);
            await App.refreshInfo();
            views.library.reload(listBox, st);
          }
        }
      ]
    });
  },

  async categoryModal(listBox, st) {
    const inp = h('input', { type: 'text', placeholder: '例：琉球往来/朝贡；海难/抚恤', style: 'width:100%' });
    openModal({
      title: '批量修改分类（将覆盖原分类）',
      body: h('div', null, h('label', { class: 'fld' }, '分类（多个用分号/顿号分隔，支持 一级/二级 两级）'), inp),
      actions: [
        { label: '取消' },
        {
          label: '应用', primary: true, onClick: async () => {
            const cats = inp.value.split(/[;；、,，]/).map(s => s.trim()).filter(Boolean);
            if (!cats.length) return false;
            const n = await api('sources:bulkEdit', { ids: Array.from(st.selected), patch: { categories: cats } });
            toast(`已更新 ${n} 条史料的分类`);
            views.library.reload(listBox, st);
          }
        }
      ]
    });
  }
};
