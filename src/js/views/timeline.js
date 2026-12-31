'use strict';

const UNTOPIC = '未归专题';

views.timeline = {
  async render(el, ctx) {
    const list = await api('sources:query', { sort: 'ceAsc' });
    const topics = await api('topics:list');
    const dated = list.filter(s => s.ceYear != null);
    const undated = list.filter(s => s.ceYear == null);

    const min = dated.length ? dated[0].ceYear : 1368;
    const max = dated.length ? dated[dated.length - 1].ceYear : new Date().getFullYear();
    const topicNames = topics.map(t => t.name);

    el.appendChild(h('div', { class: 'page-head' },
      h('div', null,
        h('h1', null, '时间线'),
        h('div', { class: 'desc' }, `按换算后的公历年份自动生成（${ceYearText(min)}–${ceYearText(max)}），可切换「按年份 / 按专题」两种视图，适配中外关系史时序梳理与专题内时序检证。`))));

    /* ---------- 控件 ---------- */
    const modeSel = h('select', { class: 'tl-mode' },
      h('option', { value: 'year' }, '按年份'),
      h('option', { value: 'topic' }, '按专题'));
    const centurySel = h('select', null, [h('option', { value: '' }, '全部年代')].concat(
      buildRanges(min, max).map(r => h('option', { value: r.from + '-' + r.to }, rangeLabel(r)))));
    const topicSel = h('select', { class: 'tl-topic-sel', style: 'display:none' },
      [h('option', { value: '' }, '全部专题')]
        .concat(topicNames.map(n => h('option', { value: n }, n)))
        .concat([h('option', { value: UNTOPIC }, UNTOPIC)]));

    let mode = 'year';
    let range = null;
    let topicFilter = '';

    const metaOf = s => `${s.reignRaw || '纪年未填'}${ceText(s) ? ' · ' + ceText(s) : ''} · ${s.source || '出处未填'}`;
    const yearHead = y => h('div', { class: 'tl-year' }, h('div', { class: 'y' }, `${y < 0 ? '' : '公历 '}${ceYearText(y)} 年`));
    const item = (s, meta) => h('div', { class: 'tl-item', onclick: () => App.openSource(s.id) },
      h('div', { class: 'hi-title' }, s.title, ' ', statusBadge(s.status)),
      h('div', { class: 'hi-meta' }, meta),
      h('div', null, s.topics.map(t => h('span', { class: 'tag topic' }, t))));

    const wrap = h('div', { class: 'tl-wrap' });
    const topicWrap = h('div', { class: 'tl-topics', style: 'display:none' });
    const info = h('span', { class: 'small muted' });

    /* 按年份：年份分组（原视图） */
    const drawYear = items => {
      if (!items.length) { wrap.appendChild(h('div', { class: 'empty' }, '该年代范围内没有史料。')); return; }
      let curYear = null;
      let yearBox = null;
      for (const s of items) {
        if (s.ceYear !== curYear) {
          curYear = s.ceYear;
          yearBox = yearHead(curYear);
          wrap.appendChild(yearBox);
        }
        yearBox.appendChild(item(s, metaOf(s)));
      }
    };

    /* 按专题：先按专题分节，节内再按年份分组（单条史料可属多个专题，各出现一次） */
    const drawTopic = items => {
      const map = new Map();
      const put = (name, s) => { if (!map.has(name)) map.set(name, []); map.get(name).push(s); };
      for (const s of items) ((s.topics && s.topics.length) ? s.topics : [UNTOPIC]).forEach(t => put(t, s));
      let names = Array.from(map.keys()).sort((a, b) => {
        const ia = topicNames.indexOf(a), ib = topicNames.indexOf(b);
        return (ia < 0 ? 1e4 : ia) - (ib < 0 ? 1e4 : ib) || String(a).localeCompare(String(b));
      });
      if (topicFilter) names = names.filter(n => n === topicFilter);
      if (!names.length) { topicWrap.appendChild(h('div', { class: 'empty' }, '该条件下没有史料。')); return; }

      for (const name of names) {
        const arr = map.get(name);
        const sec = h('div', { class: 'tl-topic' },
          h('div', { class: 'tl-topic-h' },
            h('span', null, name),
            h('span', { class: 'cnt' }, `${arr.length} 条`)));
        let curYear = null;
        let yearBox = null;
        for (const s of arr) {
          if (s.ceYear == null) { sec.appendChild(item(s, metaOf(s))); continue; }
          if (s.ceYear !== curYear) {
            curYear = s.ceYear;
            yearBox = yearHead(curYear);
            sec.appendChild(yearBox);
          }
          yearBox.appendChild(item(s, metaOf(s)));
        }
        topicWrap.appendChild(sec);
      }
    };

    const draw = () => {
      wrap.innerHTML = '';
      topicWrap.innerHTML = '';
      const filtered = range ? dated.filter(s => s.ceYear >= range.from && s.ceYear <= range.to) : dated;
      if (mode === 'year') {
        wrap.style.display = '';
        topicWrap.style.display = 'none';
        topicSel.style.display = 'none';
        info.textContent = `共 ${dated.length} 条有公历纪年`;
        drawYear(filtered);
      } else {
        wrap.style.display = 'none';
        topicWrap.style.display = '';
        topicSel.style.display = '';
        const items = range ? filtered : filtered.concat(undated);
        info.textContent = `共 ${items.length} 条史料，分属 ${topicNames.length} 个专题`;
        drawTopic(items);
      }
    };

    modeSel.addEventListener('change', () => { mode = modeSel.value; draw(); });
    topicSel.addEventListener('change', () => { topicFilter = topicSel.value; draw(); });
    centurySel.addEventListener('change', () => {
      range = null;
      if (centurySel.value) {
        const [from, to] = centurySel.value.split('-').map(Number);
        range = { from, to };
      }
      draw();
    });

    el.appendChild(h('div', { class: 'row', style: 'margin-bottom:14px;flex-wrap:wrap;gap:8px' },
      h('span', { class: 'small muted' }, '展示方式'), modeSel,
      h('span', { class: 'small muted' }, '年代范围'), centurySel,
      topicSel, info));
    el.appendChild(wrap);
    el.appendChild(topicWrap);

    const undatedCard = h('div', { class: 'card' },
      h('h3', null, `未定年史料（${undated.length}）`),
      h('div', { class: 'small muted', style: 'margin-bottom:6px' }, '以下史料尚未填写纪年或年号无法自动换算，补全后将自动进入时间线。'),
      ...undated.map(s => h('div', { class: 'home-item', onclick: () => App.openSource(s.id) },
        h('div', { class: 'hi-title' }, s.title),
        h('div', { class: 'hi-meta' }, s.reignRaw || '纪年未填'))));
    el.appendChild(undatedCard);

    draw();
  }
};

function buildRanges(min, max) {
  const start = Math.floor(min / 50) * 50;
  const out = [];
  for (let y = start; y <= max; y += 50) out.push({ from: y, to: y + 49 });
  return out;
}

/** 年代筛选项文本："1750–1799" / "前150–前101"（公元前范围） */
function rangeLabel(r) {
  const t = y => (y < 0 ? '前' + (-y) : String(y));
  return `${t(r.from)}–${t(r.to)}`;
}
