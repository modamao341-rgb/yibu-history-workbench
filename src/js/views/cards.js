'use strict';

views.cards = {
  async render(el) {
    let cards = await api('cards:list');
    let typeFilter = '';
    let kw = '';

    el.appendChild(h('div', { class: 'page-head' },
      h('div', null, h('h1', null, '名词索引'),
        h('div', { class: 'desc' }, '在史料详情页选中人名、地名一键摘录生成；自动扫出该名词在全库所有史料（标题/正文/笔记）中的出现。'))));

    const typeSel = h('select', null, ['全部类型', '人名', '地名', '职官', '典章', '其他'].map(v => h('option', { value: v === '全部类型' ? '' : v }, v)));
    const kwInp = h('input', { type: 'search', placeholder: '检索名词或备注…', style: 'min-width:220px' });
    const listBox = h('div');

    const draw = () => {
      const list = cards.filter(c => (!typeFilter || c.type === typeFilter) &&
        (!kw || c.term.includes(kw) || (c.note || '').includes(kw)));
      listBox.innerHTML = '';
      if (!list.length) { listBox.appendChild(h('div', { class: 'card empty' }, '暂无索引卡片。到史料详情页选中正文里的名词，点「摘录卡片」即可建立。')); return; }
      const card = h('div', { class: 'card', style: 'padding:0' });
      const tbl = h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, h('th', null, '名词'), h('th', null, '类型'), h('th', null, '出现条数'), h('th', null, '备注'), h('th', null, '最近更新'))));
      const tb = h('tbody');
      list.forEach(c => tb.appendChild(h('tr', { style: 'cursor:pointer', onclick: () => views.cards.detail(c, draw) },
        h('td', { style: 'font-weight:600' }, c.term),
        h('td', null, c.type),
        h('td', null, String(c.refs.length)),
        h('td', { class: 'muted small' }, c.note || '—'),
        h('td', { class: 'muted small' }, fmtTime(c.updatedAt)))));
      tbl.appendChild(tb);
      card.appendChild(tbl);
      listBox.appendChild(card);
    };

    typeSel.addEventListener('change', () => { typeFilter = typeSel.value; draw(); });
    kwInp.addEventListener('input', debounce(() => { kw = kwInp.value.trim(); draw(); }, 250));

    el.appendChild(h('div', { class: 'lib-toolbar' }, typeSel, kwInp,
      h('span', { class: 'small muted' }, `共 ${cards.length} 张卡片`)));
    el.appendChild(listBox);
    draw();
  },

  detail(c, onChanged) {
    const noteInp = h('input', { type: 'text', value: c.note || '', placeholder: '一句话说明', style: 'width:100%' });
    const typeSel = h('select', null, ['人名', '地名', '职官', '典章', '其他'].map(v => h('option', { value: v, selected: c.type === v }, v)));
    openModal({
      title: `名词卡片：${c.term}`,
      wide: true,
      body: h('div', null,
        h('div', { class: 'row' }, h('span', { class: 'small muted' }, '类型'), typeSel),
        h('label', { class: 'fld', style: 'margin-top:10px' }, '备注'), noteInp,
        h('h3', { style: 'margin-top:14px' }, `出现于 ${c.refs.length} 条史料`),
        h('div', { class: 'small muted', style: 'margin:-4px 0 8px' }, '按全库标题 / 正文 / 笔记自动扫描补全；带摘录的为手工选中或出现处上下文。'),
        c.refs.length ? h('div', null, c.refs.map(r => h('div', { class: 'home-item', onclick: () => { closeRef(); App.openSource(r.sourceId); } },
          h('div', { class: 'hi-title' }, r.sourceTitle),
          h('div', { class: 'hi-meta' }, fmtTime(r.time)),
          r.excerpt ? h('div', { class: 'hi-meta' }, '…' + r.excerpt + '…') : null))) : h('div', { class: 'empty' }, '暂无引用')),
      actions: [
        {
          label: '删除卡片', danger: true, onClick: async () => {
            await api('cards:delete', c.id);
            toast('卡片已删除');
            route();
          }
        },
        { label: '关闭' },
        {
          label: '保存', primary: true, onClick: async () => {
            await api('cards:save', { id: c.id, term: c.term, type: typeSel.value, note: noteInp.value, refs: c.refs });
            toast('已保存');
            if (onChanged) onChanged();
          }
        }
      ]
    });
    function closeRef() { document.querySelectorAll('.modal-mask').forEach(m => m.remove()); }
  }
};
