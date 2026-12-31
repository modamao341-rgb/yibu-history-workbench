'use strict';

views.dashboard = {
  async render(el) {
    const list = await api('sources:query', {});
    const topics = await api('topics:list');
    const cards = await api('cards:list');

    const withNote = list.filter(s => s.hasNote).length;
    const noNote = list.length - withNote;
    const unsorted = list.filter(s => !s.hasTopic).length;
    const dated = list.filter(s => s.ceYear != null);

    el.appendChild(h('div', { class: 'page-head' },
      h('div', null, h('h1', null, '整理进度仪表盘'),
        h('div', { class: 'desc' }, '直观掌握课题进度：总量、笔记完成度、专题规模与时间分布。'))));

    const stat = (num, label) => h('div', { class: 'stat-card' },
      h('div', { class: 'stat-num' }, String(num)), h('div', { class: 'stat-label' }, label));
    el.appendChild(h('div', { class: 'grid-3', style: 'margin-bottom:14px' },
      stat(list.length, '史料总数'),
      stat(`${withNote} / ${noNote}`, '有笔记 / 无笔记'),
      stat(topics.length, '研究专题数'),
      stat(unsorted, '未归专题史料'),
      stat(cards.length, '名词索引卡片'),
      stat(dated.length, '已定公历纪年')));

    // 状态分布
    const statusCount = {};
    list.forEach(s => { const k = s.status || '未整理'; statusCount[k] = (statusCount[k] || 0) + 1; });
    // 专题分布
    const topicRows = topics.map(t => ({ name: t.name, n: t.count }));
    // 时间段分布（50 年一档）
    const buckets = {};
    dated.forEach(s => {
      const b = Math.floor(s.ceYear / 50) * 50;
      buckets[b] = (buckets[b] || 0) + 1;
    });

    const barBlock = (title, rows, desc, colorCls) => {
      const max = Math.max(1, ...rows.map(r => r.n));
      const card = h('div', { class: 'card' },
        h('h3', null, title),
        desc ? h('div', { class: 'small muted', style: 'margin-bottom:8px' }, desc) : null);
      if (!rows.length) { card.appendChild(h('div', { class: 'empty' }, '暂无数据')); return card; }
      rows.forEach(r => {
        const pct = Math.round(r.n / max * 100);
        // 按相对大小分 4 层，数值越大条越长且越深
        const rel = r.n / max;
        const lv = rel > .75 ? 'lv4' : rel > .5 ? 'lv3' : rel > .25 ? 'lv2' : 'lv1';
        card.appendChild(h('div', { class: 'bar-row ' + colorCls },
          h('span', { class: 'bl', title: r.name }, r.name),
          h('span', { class: 'bt' }, h('span', { class: 'bf ' + lv, style: `width:${pct}%` })),
          h('span', { class: 'bv', title: `占最大值 ${pct}%` }, String(r.n))));
      });
      return card;
    };

    el.appendChild(h('div', { class: 'grid-3' },
      barBlock('状态分布', Object.entries(statusCount).map(([k, n]) => ({ name: k, n })), null, 'c-status'),
      barBlock('各专题史料数量', topicRows, '单条史料可归属多个专题，此处计数含重复', 'c-topic'),
      barBlock('史料时间分布（每 50 年）', (() => {
        const entries = Object.entries(buckets).sort((a, b) => Number(a[0]) - Number(b[0]));
        return entries.map(([b, n]) => ({ name: bucketLabel(Number(b)), n }));
      })(), null, 'c-time')));

    // 完成度提示
    const tips = [];
    if (noNote) tips.push(`${noNote} 条史料还没有笔记`);
    if (unsorted) tips.push(`${unsorted} 条史料未归入任何专题`);
    const undated = list.length - dated.length;
    if (undated) tips.push(`${undated} 条史料缺少公历纪年`);
    el.appendChild(h('div', { class: 'card', style: 'margin-top:14px' },
      h('h3', null, '下一步建议'),
      tips.length
        ? h('ul', { style: 'line-height:2;margin:4px 0' }, ...tips.map(t => h('li', null, t)))
        : h('p', { class: 'muted' }, '全部史料已补笔记、归专题、定纪年，整理状态非常完整。')));
  }
};

/** 50 年档标签："1750 年代" / "前150–前101 年代"（公元前由近及远，故需给出区间） */
function bucketLabel(b) {
  if (b >= 0) return `${b} 年代`;
  return `前${-b}–前${-(b + 49)} 年代`;
}
