'use strict';

/**
 * 论据库：一篇文献一条记录（论文 / 专著 / 资料），
 * 记录内含文献题录、原文（可 OCR 导入）与若干“子论据”摘录。
 */
views.evidence = {
  state: { keyword: '', type: '', topic: '', sort: 'updatedDesc', selected: new Set() },

  async render(el) {
    const st = views.evidence.state;
    if (!(st.selected instanceof Set)) st.selected = new Set();
    const topics = await api('topics:list');

    const typeSel = h('select', null,
      [['', '全部类型'], ['论文', '论文'], ['专著', '专著'], ['资料', '资料'], ['其他', '其他'], ['未分类', '未分类']]
        .map(([v, t]) => h('option', { value: v, selected: st.type === v }, t)));
    const topicSel = h('select', null, [h('option', { value: '' }, '全部专题')]
      .concat(topics.map(t => h('option', { value: t.name, selected: st.topic === t.name }, t.name))));
    const sortSel = h('select', null,
      [['updatedDesc', '按最近修改'], ['addedDesc', '按添加时间'], ['title', '按标题']]
        .map(([v, t]) => h('option', { value: v, selected: st.sort === v }, t)));
    const kw = h('input', { type: 'search', value: st.keyword, placeholder: '检索：标题 / 作者 / 出版信息 / 年份 / 正文…', style: 'min-width:220px;flex:1' });

    const activeFilters = () => [st.keyword, st.type, st.topic].filter(Boolean).length;
    const resetBtn = h('button', {
      class: 'btn small filter-reset', type: 'button', style: 'display:none',
      onclick: () => {
        st.keyword = ''; st.type = ''; st.topic = '';
        kw.value = ''; typeSel.value = ''; topicSel.value = '';
        syncReset();
        reloadNow();
      }
    }, '重置筛选');
    const syncReset = () => {
      const n = activeFilters();
      resetBtn.style.display = n ? '' : 'none';
      resetBtn.textContent = `重置筛选（${n}）`;
    };

    const listBox = h('div', { class: 'card', style: 'padding:0' });
    const stat = h('span', { class: 'small muted' });

    const scrollToItem = (view, id) => {
      const item = Array.from(view.querySelectorAll('.ev-item')).find(x => x.dataset.id === id);
      if (!item) return;
      const vr = view.getBoundingClientRect();
      const ir = item.getBoundingClientRect();
      const top = view.scrollTop + (ir.top - vr.top) - Math.max(0, (vr.height - ir.height) / 2);
      view.scrollTop = Math.max(0, top);
      item.classList.add('li-focus');
      setTimeout(() => item.classList.remove('li-focus'), 1700);
    };

    const reloadNow = async (focusId) => {
      syncReset();
      const list = await api('sources:query', {
        kind: 'evidence', keyword: st.keyword, topic: st.topic || null, sort: st.sort
      });
      const filtered = st.type
        ? list.filter(x => st.type === '未分类' ? !x.docType : (x.docType || '') === st.type)
        : list;
      App.navList.evidence = filtered.map(s => s.id);
      const validIds = new Set(filtered.map(s => s.id));
      st.selected = new Set([...st.selected].filter(id => validIds.has(id)));

      listBox.innerHTML = '';
      stat.textContent = `共 ${filtered.length} 条文献`;

      const batch = h('div', { class: 'batch-bar' });
      const renderBatch = () => {
        batch.innerHTML = '';
        const n = st.selected.size;
        batch.appendChild(h('span', { class: 'small' }, `已选 ${n} 篇`));
        if (!n) return;
        batch.append(
          h('button', { class: 'btn small', onclick: () => views.evidence.exportModal(Array.from(st.selected)) }, '导出 Markdown'),
          h('button', { class: 'btn small', onclick: () => views.evidence.typeModal(st, reloadNow) }, '批量改类型'),
          h('button', { class: 'btn small', onclick: () => views.evidence.topicModal(st, topics, reloadNow) }, '归入专题'),
          h('button', {
            class: 'btn small danger',
            onclick: () => confirmModal('删除文献', `确定删除选中的 ${n} 篇文献及其全部子论据、原文与页框数据？不可撤销。`, async () => {
              await api('sources:delete', Array.from(st.selected));
              st.selected.clear();
              toast('已删除');
              await App.refreshInfo();
              reloadNow();
            })
          }, '删除')
        );
      };

      const allBox = h('input', { type: 'checkbox', title: '全选' });
      allBox.addEventListener('change', () => {
        st.selected = allBox.checked ? new Set(filtered.map(s => s.id)) : new Set();
        listBox.querySelectorAll('.ev-item input[type=checkbox]').forEach(c => { c.checked = allBox.checked; });
        renderBatch();
      });

      listBox.appendChild(h('div', { class: 'lib-toolbar', style: 'padding:10px 18px;border-bottom:1px solid var(--line);margin-bottom:0' },
        allBox, h('span', { class: 'small muted' }, `共 ${filtered.length} 篇文献`)));
      listBox.appendChild(batch);
      renderBatch();

      if (!filtered.length) {
        listBox.appendChild(h('div', { class: 'empty' },
          st.keyword || st.type || st.topic ? '没有符合条件的文献。' : '论据库还是空的——从 PDF / 图像识别导入，或手动录入一篇文献。'));
        return;
      }

      const makeRow = s => {
        const cb = h('input', { type: 'checkbox', checked: st.selected.has(s.id) });
        cb.addEventListener('click', e => e.stopPropagation());
        cb.addEventListener('change', () => {
          if (cb.checked) st.selected.add(s.id); else st.selected.delete(s.id);
          renderBatch();
        });
        return h('div', { class: 'lib-item ev-item', dataset: { id: s.id }, onclick: () => App.openEvidence(s.id) },
          cb,
          h('div', { class: 'li-main' },
            h('div', { class: 'ev-head' },
              h('div', { class: 'li-title' }, ...highlightKeywordNodes(s.title, st.keyword)),
              h('span', { class: 'ev-badge' }, s.docType || '未分类')),
            h('div', { class: 'ev-meta' },
              s.authors ? h('span', null, ...highlightKeywordNodes(s.authors, st.keyword)) : null,
              s.year ? h('span', null, s.year) : null,
              s.venue ? h('span', null, ...highlightKeywordNodes(s.venue, st.keyword)) : null,
              h('span', { class: 'ev-count' }, `子论据 ${s.excerptCount || 0} 条`),
              s.hasOcr ? h('span', { style: 'color:var(--teal);font-weight:500' }, 'OCR 原件') : null,
              h('span', null, '改于 ' + fmtTime(s.updatedAt))),
            h('div', { class: 'li-excerpt' }, ...highlightKeywordNodes(s.excerpt || '（尚未录入原文）', st.keyword)),
            h('div', null, (s.topics || []).map(t => h('span', { class: 'tag topic' }, t)))));
      };

      views.evidence._gen = (views.evidence._gen || 0) + 1;
      const gen = views.evidence._gen;
      const CHUNK = 80;
      const focusIdx = focusId ? filtered.findIndex(s => s.id === focusId) : -1;
      let cursor = 0;
      const addRows = until => {
        if (views.evidence._gen !== gen || !listBox.isConnected) return;
        const end = Math.min(until, filtered.length);
        for (; cursor < end; cursor++) listBox.appendChild(makeRow(filtered[cursor]));
        if (cursor < filtered.length) setTimeout(() => addRows(cursor + CHUNK), 16);
      };
      addRows(Math.max(CHUNK, focusIdx + 1));
      if (focusId) scrollToItem(document.getElementById('view'), focusId);
    };

    const reload = debounce(() => reloadNow(), 180);

    kw.addEventListener('input', () => { st.keyword = kw.value.trim(); reload(); });
    typeSel.addEventListener('change', () => { st.type = typeSel.value; reload(); });
    topicSel.addEventListener('change', () => { st.topic = topicSel.value; reload(); });
    sortSel.addEventListener('change', () => { st.sort = sortSel.value; reload(); });

    el.appendChild(h('div', { class: 'page-head' },
      h('div', null,
        h('h1', null, '论据库'),
        h('div', { class: 'desc' }, '按“一篇文献一条”整理论文与专著：可 OCR 导入原文或手动录入题录，再从原文中摘录子论据，关联专题与史料。')),
      h('div', { class: 'row' },
        h('button', { class: 'btn', title: '选择 PDF 或图片，识别后创建一条文献，可继续摘录子论据', onclick: () => OcrImport.start('evidence') }, '＋ 从 PDF / 图像导入'),
        h('button', { class: 'btn primary', onclick: () => App.go('#/evidence/new') }, '＋ 手动录入'))));

    el.appendChild(h('div', { class: 'card', style: 'padding:10px 14px' },
      h('div', { class: 'row' }, kw, typeSel, topicSel, sortSel, resetBtn, stat)));

    el.appendChild(listBox);
    mountToTop(el, document.getElementById('view'), '_evToTop');

    const focusId = App.returnEvidenceId || '';
    App.returnEvidenceId = '';
    await reloadNow(focusId);
  },

  async exportModal(ids) {
    openModal({
      title: `导出 ${ids.length} 篇论据文献`,
      body: h('div', null,
        h('p', { class: 'muted small' }, '将导出为标准 Markdown 文件（含题录、文献原文、表格/图片与文献笔记），正文图片会自动复制到同目录资源文件夹。')),
      actions: [
        { label: '取消' },
        {
          label: '选择文件夹并导出', primary: true, onClick: async () => {
            const r = await api('sources:exportToFolder', { ids, withHighlights: true, withAssets: true });
            if (r && r.canceled) return false;
            toast(`已导出 ${r.count} 篇到 ${r.dir}` + (r.assets ? `，含 ${r.assets} 张图` : ''));
          }
        }
      ]
    });
  },

  async typeModal(st, reloadNow) {
    const sel = h('select', null, [['论文', '论文'], ['专著', '专著'], ['资料', '资料'], ['其他', '其他'], ['', '未分类']]
      .map(([v, t]) => h('option', { value: v }, t)));
    openModal({
      title: '批量修改文献类型',
      body: h('div', null, h('label', { class: 'fld' }, '目标类型'), sel),
      actions: [
        { label: '取消' },
        {
          label: '应用', primary: true, onClick: async () => {
            const n = await api('sources:bulkEdit', { ids: Array.from(st.selected), patch: { docType: sel.value } });
            toast(`已更新 ${n} 篇文献类型`);
            reloadNow();
          }
        }
      ]
    });
  },

  async topicModal(st, topics, reloadNow) {
    const sel = h('select', null, topics.map(t => h('option', { value: t.name }, `${t.name}（${t.count} 条）`)));
    const nw = h('input', { type: 'text', placeholder: '或输入新专题名称…' });
    openModal({
      title: '归入专题',
      body: h('div', null,
        h('label', { class: 'fld' }, '选择已有专题'), sel,
        h('label', { class: 'fld', style: 'margin-top:10px' }, '新建专题'), nw),
      actions: [
        { label: '取消' },
        {
          label: '归入', primary: true, onClick: async () => {
            const topic = nw.value.trim() || sel.value;
            if (!topic) return false;
            const n = await api('topics:assign', { ids: Array.from(st.selected), topic, add: true });
            toast(`已将 ${n} 篇文献归入「${topic}」`);
            await App.refreshInfo();
            reloadNow();
          }
        }
      ]
    });
  }
};
