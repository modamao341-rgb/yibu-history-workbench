'use strict';

views.topics = {
  async render(el) {
    const topics = await api('topics:list');
    el.appendChild(h('div', { class: 'page-head' },
      h('div', null, h('h1', null, '专题研究'),
        h('div', { class: 'desc' }, '专题为虚拟归类，无文件实体限制；单条史料可自由加入任意多个专题。')),
      h('button', { class: 'btn primary', onclick: () => views.topics.editModal(null) }, '＋ 新建专题')));

    const card = h('div', { class: 'card', style: 'padding:0' });
    if (!topics.length) {
      card.appendChild(h('div', { class: 'empty' }, '还没有专题。点击右上角新建，或在史料详情页把史料勾选进专题。'));
    } else {
      const tbl = h('table', { class: 'tbl' },
        h('thead', null, h('tr', null,
          h('th', null, '专题'), h('th', null, '史料数'), h('th', null, '说明'), h('th', null, '最近操作'), h('th', null, '操作'))));
      const tb = h('tbody');
      topics.forEach(t => tb.appendChild(h('tr', null,
        h('td', null, h('a', { href: '#/topic/' + encodeURIComponent(t.name), style: 'color:var(--accent);font-weight:600' }, t.name)),
        h('td', null, String(t.count)),
        h('td', { class: 'muted small' }, t.desc || '—'),
        h('td', { class: 'muted small' }, fmtTime(t.updatedAt)),
        h('td', null,
          h('button', { class: 'btn small', onclick: () => views.topics.editModal(t) }, '重命名'),
          ' ',
          h('button', { class: 'btn small danger', onclick: () => confirmModal('删除专题', `删除专题「${t.name}」？专题内史料不会被删除，只会解除归属。`, async () => {
            await api('topics:delete', t.id);
            toast('专题已删除');
            await App.refreshInfo();
            route();
          }) }, '删除')))));
      tbl.appendChild(tb);
      card.appendChild(tbl);
    }
    el.appendChild(card);
  },

  editModal(t) {
    const nameInp = h('input', { type: 'text', value: t ? t.name : '', placeholder: '专题名称，如：中琉关系专题', style: 'width:100%' });
    const descInp = h('input', { type: 'text', value: t && t.desc ? t.desc : '', placeholder: '一句话说明（可空）', style: 'width:100%' });
    openModal({
      title: t ? '编辑专题' : '新建专题',
      body: h('div', null,
        h('label', { class: 'fld' }, '名称'), nameInp,
        h('label', { class: 'fld', style: 'margin-top:10px' }, '说明'), descInp),
      actions: [
        { label: '取消' },
        {
          label: '保存', primary: true, onClick: async () => {
            if (!nameInp.value.trim()) { toast('名称不能为空', 'err'); return false; }
            await api('topics:save', { id: t ? t.id : null, name: nameInp.value.trim(), desc: descInp.value.trim() });
            toast('已保存');
            await App.refreshInfo();
            route();
          }
        }
      ]
    });
  }
};

views.topic = {
  async render(el, ctx) {
    const name = ctx.id;
    const topics = await api('topics:list');
    const meta = topics.find(t => t.name === name);
    if (!meta) { el.appendChild(h('div', { class: 'empty' }, '专题不存在或已删除。')); return; }
    const st = views.topic.state;
    st.selected = new Set();

    el.appendChild(h('div', { class: 'page-head' },
      h('div', null,
        h('h1', null, name),
        h('div', { class: 'desc' }, `${meta.desc || '（无说明）'} · 史料 ${meta.count} 条 · 建于 ${fmtTime(meta.createdAt)}`)),
      h('div', { class: 'row' },
        h('a', { class: 'btn', href: '#/topics' }, '← 全部专题'),
        h('button', { class: 'btn', onclick: () => views.topics.editModal(meta) }, '编辑专题'),
        h('button', { class: 'btn', onclick: () => views.topic.exportAll(name) }, '批量导出'))));

    const list = await api('sources:query', { topic: name, sort: 'ceAsc' });
    const listBox = h('div', { class: 'card', style: 'padding:0' });
    views.topic.reload(listBox, list, name, st);
    el.appendChild(listBox);
  },

  state: { selected: new Set() },

  async exportAll(name) {
    const list = await api('sources:query', { topic: name });
    if (!list.length) { toast('该专题暂无史料', 'err'); return; }
    const settings = await api('settings:get');
    const cb = h('input', { type: 'checkbox', checked: !!settings.exportWithHighlights });
    openModal({
      title: `批量导出专题「${name}」（${list.length} 条）`,
      body: h('div', null, h('label', { class: 'row' }, cb, ' 保留原文高亮标记')),
      actions: [
        { label: '取消' },
        {
          label: '选择文件夹并导出', primary: true, onClick: async () => {
            const r = await api('sources:exportToFolder', { ids: list.map(s => s.id), withHighlights: cb.checked });
            if (r && r.canceled) return false;
            toast(`已导出 ${r.count} 条` + (r.assets ? `，含 ${r.assets} 张图` : ''));
          }
        }
      ]
    });
  },

  reload(listBox, list, name, st) {
    listBox.innerHTML = '';
    const refresh = async () => {
      const fresh = await api('sources:query', { topic: name, sort: 'ceAsc' });
      views.topic.reload(listBox, fresh, name, st);
    };
    const batch = h('div', { class: 'batch-bar' });
    const renderBatch = () => {
      batch.innerHTML = '';
      batch.appendChild(h('span', { class: 'small' }, `已选 ${st.selected.size} 条`));
      if (!st.selected.size) return;
      batch.append(
        h('button', { class: 'btn small', onclick: () => views.library.exportModal(Array.from(st.selected)) }, '导出'),
        h('button', { class: 'btn small', onclick: () => views.library.categoryModal(refresh, st) }, '批量改分类'),
        h('button', { class: 'btn small', onclick: () => views.library.statusModal(refresh, st) }, '批量改状态'),
        h('button', { class: 'btn small danger', onclick: () => confirmModal('移出专题', `将 ${st.selected.size} 条史料移出「${name}」？史料本身保留。`, async () => {
          await api('topics:assign', { ids: Array.from(st.selected), topic: name, add: false });
          toast('已移出');
          await refresh();
        }) }, '移出专题'));
    };
    renderBatch();

    const allBox = h('input', { type: 'checkbox' });
    allBox.addEventListener('change', () => {
      st.selected = allBox.checked ? new Set(list.map(s => s.id)) : new Set();
      listBox.querySelectorAll('.lib-item input[type=checkbox]').forEach(c => { c.checked = allBox.checked; });
      renderBatch();
    });

    listBox.appendChild(h('div', { class: 'lib-toolbar', style: 'padding:8px 14px;border-bottom:1px solid var(--line)' },
      allBox, h('span', { class: 'small muted' }, `按公历排序 · 共 ${list.length} 条`)));
    listBox.appendChild(batch);

    if (!list.length) { listBox.appendChild(h('div', { class: 'empty' }, '该专题下暂无史料。')); return; }

    for (const s of list) {
      const cb = h('input', { type: 'checkbox' });
      cb.addEventListener('click', e => e.stopPropagation());
      cb.addEventListener('change', () => { if (cb.checked) st.selected.add(s.id); else st.selected.delete(s.id); renderBatch(); });
      listBox.appendChild(h('div', { class: 'lib-item', onclick: () => App.openSource(s.id) },
        cb,
        h('div', { class: 'li-main' },
          h('div', { class: 'li-title' }, s.title, ' ', statusBadge(s.status)),
          h('div', { class: 'li-excerpt' }, s.excerpt),
          h('div', { class: 'li-meta' },
            h('span', null, s.reignRaw || '纪年未填'),
            s.ceYear != null ? h('span', null, ceLabel(s)) : null,
            s.lunarText ? h('span', null, '农历 ' + s.lunarText) : null,
            s.source ? h('span', null, s.source) : null,
            h('span', null, s.hasNote ? '✓ 有笔记' : '· 无笔记')))));
    }
  }
};
