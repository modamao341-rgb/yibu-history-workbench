'use strict';

views.nianhao = {
  async render(el) {
    const data = await api('nianhao:list');

    el.appendChild(h('div', { class: 'page-head' },
      h('div', null, h('h1', null, '年号库'),
        h('div', { class: 'desc' }, `共 ${data.total} 条，收录中国历代年号（汉至清及民国）并支持自定义增补；删除分类只会隐藏该分类（不删数据文件），可随时恢复。输入「嘉靖3」自动换算公历，支持到日：「乾隆33 6 11」或公历「1768-6-11」双向换算农历。`)),
      h('button', { class: 'btn primary', onclick: () => views.nianhao.addModal(() => route()) }, '＋ 增补年号')));

    // 换算试验台
    const inp = h('input', { type: 'text', placeholder: '试试：嘉靖3 / 乾隆33 6 11 / 万历十二年 / 民国26 / 1768-6-11 / 前140', style: 'min-width:280px' });
    const out = h('div', { class: 'conv-hint', style: 'display:none' });
    inp.addEventListener('input', debounce(async () => {
      if (!inp.value.trim()) { out.style.display = 'none'; return; }
      const r = await api('nianhao:convert', inp.value.trim());
      out.style.display = '';
      renderConvHint(out, r);
    }, 200));
    el.appendChild(h('div', { class: 'card' },
      h('h3', null, '换算试验'),
      h('div', { class: 'row' }, inp), out));

    /* ---------- 分类整理 ---------- */
    const custom = data.custom.map(x => Object.assign({ custom: true }, x));
    const byGroup = {};
    data.builtin.forEach(x => {
      const g = x.group || '中国';
      (byGroup[g] = byGroup[g] || []).push(Object.assign({ custom: false }, x));
    });
    byGroup['自定义'] = custom;
    Object.keys(byGroup).forEach(g => byGroup[g].sort((a, b) => (a.start - b.start) || a.name.localeCompare(b.name)));

    const hidden = data.hidden || [];
    const order = ['中国', '自定义'].filter(g => byGroup[g] && byGroup[g].length);

    const card = h('div', { class: 'card', style: 'padding:0' });
    const kw = h('input', { type: 'search', placeholder: '筛选：年号名 / 说明 / 年份…', style: 'min-width:240px;flex:1' });
    const stat = h('span', { class: 'small muted' });
    const groupsBox = h('div', { class: 'nh-groups' });
    card.appendChild(h('div', { class: 'nh-toolbar' },
      kw, stat,
      h('span', { class: 'small muted' }, '点击分类标题可展开 / 收起')));
    card.appendChild(groupsBox);

    let filter = '';
    const match = r => {
      if (!filter) return true;
      const t = `${r.name} ${r.note || ''} ${r.start ?? ''} ${r.end ?? ''} ${r.group || ''}`.toLowerCase();
      return t.includes(filter);
    };

    const groupSection = (group, rows, total) => {
      const det = h('details', { class: 'nh-group', open: !!filter });
      const sum = h('summary', { class: 'nh-group-sum' },
        h('span', { class: 'nh-group-name' }, group),
        h('span', { class: 'small muted' }, filter && rows.length !== total ? `${rows.length} / 共 ${total} 条` : `${rows.length} 条`),
        h('span', { style: 'flex:1' }),
        group === '自定义'
          ? h('span', { class: 'small muted' }, '自定义年号可在行末逐条删除')
          : h('button', {
            class: 'btn small danger',
            title: '隐藏整个分类（可恢复）',
            onclick: e => {
              e.preventDefault(); e.stopPropagation();
              confirmModal('删除年号分类', `确定删除「${group}」分类（${total} 条年号）？\n删除后该分类不参与年号换算与「同时期纪年」显示；不会删除数据文件，可随时在页面底部恢复。`, async () => {
                await api('nianhao:deleteGroup', group);
                toast(`已删除「${group}」分类`);
                route();
              });
            }
          }, '删除该分类'));

      const tbl = h('table', { class: 'tbl' },
        h('thead', null, h('tr', null,
          h('th', null, '年号'), h('th', null, '起'), h('th', null, '止'), h('th', null, '说明'), h('th', null, '来源'), h('th', null, '操作'))));
      const tb = h('tbody');
      rows.forEach(r => tb.appendChild(h('tr', { class: 'nh-row' },
        h('td', { style: 'font-weight:600' }, r.name),
        h('td', null, ceYearText(r.start)),
        h('td', null, r.end == null ? '—' : ceYearText(r.end)),
        h('td', { class: 'muted small' }, r.note || '—'),
        h('td', { class: 'muted small' }, r.custom ? '自定义' : (r.group || '内置')),
        h('td', null, r.custom ? h('button', {
          class: 'btn small danger', onclick: () => confirmModal('删除年号', `删除自定义年号「${r.name}」？不影响已录入史料。`, async () => {
            await api('nianhao:delete', r.name);
            toast('已删除');
            route();
          })
        }, '删除') : h('span', { class: 'muted small' }, '—')))));
      tbl.appendChild(tb);
      det.append(sum, tbl);
      return det;
    };

    const renderGroups = () => {
      groupsBox.innerHTML = '';
      let shown = 0;
      for (const g of order) {
        if (hidden.includes(g)) continue;
        const all = byGroup[g] || [];
        const rows = all.filter(match);
        shown += rows.length;
        if (!rows.length) continue;
        groupsBox.appendChild(groupSection(g, rows, all.length));
      }
      if (!shown) groupsBox.appendChild(h('div', { class: 'empty' }, '没有匹配的年号。'));
      stat.textContent = `显示 ${shown} 条`;
    };
    kw.addEventListener('input', debounce(() => { filter = kw.value.trim().toLowerCase(); renderGroups(); }, 200));
    renderGroups();

    el.appendChild(card);

    /* ---------- 已删除的分类 ---------- */
    if (hidden.length) {
      const hiddenCard = h('div', { class: 'card nh-hidden' },
        h('h3', null, '已删除的分类'),
        h('p', { class: 'small muted', style: 'margin-top:4px' }, '这些分类目前不参与年号换算与「同时期纪年」显示；数据文件仍在，可随时恢复。'));
      hidden.forEach(g => {
        const n = (byGroup[g] || []).length;
        hiddenCard.appendChild(h('div', { class: 'row', style: 'margin-top:8px' },
          h('strong', null, g),
          h('span', { class: 'small muted' }, `${n} 条`),
          h('span', { style: 'flex:1' }),
          h('button', {
            class: 'btn small', onclick: async () => {
              await api('nianhao:restoreGroup', g);
              toast(`已恢复「${g}」分类`);
              route();
            }
          }, '恢复该分类')));
      });
      el.appendChild(hiddenCard);
    }
  },

  addModal(onSaved) {
    const name = h('input', { type: 'text', placeholder: '年号名，如：大顺', style: 'width:100%' });
    const start = h('input', { type: 'number', placeholder: '起始公历，如：1644', style: 'width:100%' });
    const end = h('input', { type: 'number', placeholder: '结束公历（可空）', style: 'width:100%' });
    const note = h('input', { type: 'text', placeholder: '说明，如：大顺政权纪年', style: 'width:100%' });
    openModal({
      title: '增补自定义年号',
      body: h('div', null,
        h('label', { class: 'fld' }, '年号名称'), name,
        h('div', { class: 'grid-2', style: 'margin-top:10px' },
          h('div', null, h('label', { class: 'fld' }, '起始公历'), start),
          h('div', null, h('label', { class: 'fld' }, '结束公历'), end)),
        h('label', { class: 'fld', style: 'margin-top:10px' }, '说明'), note,
        h('p', { class: 'small muted' }, '换算规则：公历 = 起始年 + 年数 − 1（元年记为 1）。')),
      actions: [
        { label: '取消' },
        {
          label: '保存', primary: true, onClick: async () => {
            if (!name.value.trim() || !start.value) { toast('名称与起始年不能为空', 'err'); return false; }
            await api('nianhao:add', { name: name.value.trim(), start: start.value, end: end.value, note: note.value.trim() });
            toast('年号已增补');
            if (onSaved) onSaved();
          }
        }
      ]
    });
  }
};
