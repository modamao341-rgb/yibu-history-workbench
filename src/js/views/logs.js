'use strict';

views.logs = {
  limit: 200,

  async render(el) {
    const actionSel = h('select', null,
      [['', '全部操作'], ['新增', '新增'], ['编辑', '编辑'], ['笔记', '笔记'], ['专题', '专题'], ['归入', '归入'], ['导入', '导入'], ['导出', '导出'], ['删除', '删除'], ['年号', '年号'], ['名词', '名词']]
        .map(([v, t]) => h('option', { value: v }, t)));
    const kw = h('input', { type: 'search', placeholder: '检索日志内容…', style: 'min-width:220px' });
    const listBox = h('div');
    let action = '', keyword = '';

    const draw = async () => {
      const all = await api('logs:list', { action });
      const list = all.filter(l => !keyword || (l.title + l.action + l.detail).includes(keyword)).slice(0, views.logs.limit);
      listBox.innerHTML = '';
      const card = h('div', { class: 'card', style: 'padding:6px 16px' });
      if (!list.length) card.appendChild(h('div', { class: 'empty' }, '暂无日志。'));
      list.forEach(l => card.appendChild(h('div', { class: 'log-row log-line' },
        h('span', { class: 't' }, fmtTime(l.time)),
        h('b', null, l.action),
        l.title ? h('span', { style: 'margin-left:8px' }, l.title) : null,
        l.detail ? h('span', { class: 'muted' }, ' · ' + l.detail) : null,
        l.sourceId ? h('a', { href: '#/source/' + l.sourceId, style: 'margin-left:10px;color:var(--accent)' }, '查看史料') : null)));
      listBox.appendChild(card);
      if (all.length > list.length) {
        listBox.appendChild(h('div', { class: 'row', style: 'margin-top:10px;justify-content:center' },
          h('button', { class: 'btn small', onclick: () => { views.logs.limit += 300; draw(); } }, `加载更多（共 ${all.length} 条，已显示 ${list.length}）`)));
      }
    };

    actionSel.addEventListener('change', () => { action = actionSel.value; views.logs.limit = 200; draw(); });
    kw.addEventListener('input', debounce(() => { keyword = kw.value.trim(); draw(); }, 250));

    el.appendChild(h('div', { class: 'page-head' },
      h('div', null, h('h1', null, '操作日志'),
        h('div', { class: 'desc' }, '记录每条史料的新增、修改、归入专题、笔记编辑时间，可溯源整理过程。'))));
    el.appendChild(h('div', { class: 'lib-toolbar' }, actionSel, kw));
    el.appendChild(listBox);
    draw();
  }
};
