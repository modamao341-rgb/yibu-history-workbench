'use strict';

views.home = {
  async render(el) {
    const topics = await api('topics:list');

    const grid = h('div', { class: 'home-grid' });

    /* ---- 1. 最近新增史料 ---- */
    const allRecords = await api('sources:query', { sort: 'addedDesc' });
    const recent = allRecords.slice(0, 5);
    const col1 = h('div', { class: 'home-col' }, h('div', { class: 'card' },
      h('div', { class: 'row', style: 'justify-content:space-between' },
        h('h2', { style: 'margin:0' }, '最近新增史料'),
        h('a', { class: 'btn small', href: '#/library' }, '查看全部 ' + allRecords.length + ' 条'))));
    if (!recent.length) {
      col1.firstChild.appendChild(h('div', { class: 'empty' }, '史料库还是空的——点击左侧「新建史料」或「导入 Markdown」开始整理。'));
    }
    for (const s of recent) {
      col1.firstChild.appendChild(h('div', {
        class: 'home-item', onclick: () => App.openSource(s.id), title: s.excerpt
      },
        h('div', { class: 'hi-title' }, s.title),
        h('div', { class: 'hi-meta' }, `${s.reignRaw || '纪年未填'}${s.ceYear != null ? '（' + ceLabel(s) + '）' : ''} · ${fmtTime(s.addedAt)}`),
        h('div', { style: 'margin-top:4px' },
          s.topics.map(t => h('span', { class: 'tag topic' }, t)),
          s.categories.map(c => h('span', { class: 'tag' }, c)))
      ));
    }

    /* ---- 2. 最近处理专题 ---- */
    const col2 = h('div', { class: 'home-col' }, h('div', { class: 'card' },
      h('div', { class: 'row', style: 'justify-content:space-between' },
        h('h2', { style: 'margin:0' }, '最近处理专题'),
        topics.length > 5 ? h('a', { class: 'btn small', href: '#/topics' }, '全部专题') : null)));
    const active = topics.slice(0, 5);
    if (!active.length) {
      col2.firstChild.appendChild(h('div', { class: 'empty' }, '暂无专题。可在史料详情页把史料勾选进专题，或到「专题研究」新建。'));
    }
    for (const t of active) {
      col2.firstChild.appendChild(h('div', {
        class: 'home-item', onclick: () => App.go('#/topic/' + encodeURIComponent(t.name))
      },
        h('div', { class: 'hi-title' }, t.name),
        h('div', { class: 'hi-meta' }, `史料 ${t.count} 条 · 最近操作 ${fmtTime(t.updatedAt)}`),
        t.desc ? h('div', { class: 'hi-meta' }, t.desc) : null
      ));
    }

    /* ---- 3. 随机待处理史料 ---- */
    const col3 = h('div', { class: 'home-col' });
    const box = h('div', { class: 'card' }, h('h2', null, '待处理史料推荐'));
    col3.appendChild(box);
    const renderRandom = async () => {
      const pool = allRecords.filter(s => !s.hasNote || !s.hasTopic || s.status === '未整理');
      box.innerHTML = '';
      box.appendChild(h('h2', null, '待处理史料推荐'));
      if (!pool.length) {
        box.appendChild(h('div', { class: 'empty' }, '太好了——没有待处理的存量史料，全部都已补全笔记、完成归类。'));
        return;
      }
      const pick = pool[Math.floor(Math.random() * pool.length)];
      const tips = [];
      if (!pick.hasNote) tips.push('补全笔记');
      if (!pick.hasTopic) tips.push('归入专题');
      if (pick.status === '未整理') tips.push('标记整理状态');
      box.appendChild(h('div', { class: 'random-box' },
        h('div', { class: 'hi-title' }, pick.title),
        h('div', { class: 'hi-meta' }, `${pick.reignRaw || '纪年未填'}${pick.ceYear != null ? '（' + ceLabel(pick) + '）' : ''} · ${pick.source || '出处未填'}`),
        h('div', { class: 'random-excerpt' }, pick.excerpt),
        h('div', { class: 'small muted' }, '建议：' + tips.join('、')),
        h('div', { class: 'row', style: 'margin-top:10px' },
          h('button', { class: 'btn primary small', onclick: () => App.openSource(pick.id) }, '去处理'),
          h('button', { class: 'btn small', onclick: renderRandom }, '换一条'))
      ));
      const cnt = h('div', { class: 'small muted', style: 'margin-top:10px' }, `待处理存量：${pool.length} 条 / 全库 ${allRecords.length} 条`);
      box.appendChild(cnt);
    };
    renderRandom();

    grid.appendChild(col1);
    grid.appendChild(col2);
    grid.appendChild(col3);
    el.appendChild(h('div', { class: 'page-head' },
      h('div', null, h('h1', null, '近期任务'), h('div', { class: 'desc' }, '近期新增史料、最近处理专题与待处理推荐，帮助你延续整理节奏。'))
    ));
    el.appendChild(grid);
  }
};
