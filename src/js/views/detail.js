'use strict';

views.detail = {
  draft: null,
  dirty: false,
  tabScroll: {},
  _saveTimer: null,
  _saveBadge: null,
  _pendingAction: null,
  _noteTa: null,
  _notePreview: null,
  refreshAttachments: null,

  async render(el, ctx) {
    // 进入新的史料详情：不继承上一份史料的页签滚动位置
    views.detail.tabScroll = {};
    if (views.detail._saveTimer) { clearTimeout(views.detail._saveTimer); views.detail._saveTimer = null; }
    const isNew = ctx.id === 'new';
    const rec = isNew
      ? { id: null, title: '', reignRaw: '', ceYear: null, ceMonth: null, ceDay: null, source: '', categories: [], topics: [], status: '未整理', body: '', note: '', log: [], addedAt: null, updatedAt: null }
      : await api('sources:get', ctx.id);
    views.detail.draft = JSON.parse(JSON.stringify(rec));
    views.detail.dirty = false;
    views.detail._pendingAction = null;

    const topics = await api('topics:list');
    const prefs = await api('settings:get').catch(() => ({}));
    const d = views.detail.draft;

    const saveBadge = createSaveBadge(isNew ? 'unsaved' : 'saved');
    views.detail._saveBadge = saveBadge;

    /* ---------- 头部 ---------- */
    const titleInp = h('input', { type: 'text', value: d.title, placeholder: '史料标题（可留空，留空时自动取正文首句）', style: 'width:100%;font-size:20px;font-weight:600;font-family:inherit' });
    titleInp.addEventListener('input', () => { d.title = titleInp.value; views.detail.markDirty('编辑元数据', '修改标题'); });

    const statusSel = h('select', null, ['未整理', '待考证', '已批注', '已结题'].map(v => h('option', { value: v, selected: d.status === v }, v)));
    statusSel.addEventListener('change', () => { d.status = statusSel.value; views.detail.markDirty('修改状态', d.status); });

    const nb = !isNew ? App.neighborOf('source', d.id) : { prev: '', next: '' };
    const pager = (!isNew && (nb.prev || nb.next)) ? h('span', { class: 'nav-pager' },
      h('button', { class: 'btn small', disabled: !nb.prev, title: '上一条史料（Alt+←）', onclick: () => nb.prev && App.openSource(nb.prev) }, '‹ 上一条'),
      h('button', { class: 'btn small', disabled: !nb.next, title: '下一条史料（Alt+→）', onclick: () => nb.next && App.openSource(nb.next) }, '下一条 ›')) : null;

    const head = h('div', { class: 'page-head' },
      h('div', { style: 'flex:1;min-width:320px' },
        h('div', { class: 'row', style: 'gap:8px;margin-bottom:4px' },
          h('h1', { style: 'margin:0' }, isNew ? '新建史料' : '史料详情'),
          saveBadge.el),
        h('div', { style: 'margin-top:8px' }, titleInp),
        h('div', { class: 'small muted', style: 'margin-top:6px' },
          isNew ? '保存后自动入库并归档，添加时间由系统生成、不可修改。'
            : `添加时间：${fmtTime(d.addedAt)} · 最后修改：${fmtTime(d.updatedAt)}`)),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => App.go('#/library') }, '← 返回史料库'),
        pager,
        h('span', { class: 'small muted' }, '状态'), statusSel,
        h('button', { class: 'btn primary', title: '保存（Ctrl+S）', onclick: () => views.detail.save(true) }, '保存'),
        isNew ? null : h('button', { class: 'btn', onclick: () => views.detail.exportOne(d.id) }, '导出 MD'),
        (!isNew && d.originalFile) ? h('button', { class: 'btn', title: '对照原件逐页精校 OCR 文字', onclick: () => App.go('#/proof/' + d.id) }, '精校') : null,
        isNew ? null : h('button', { class: 'btn danger', onclick: () => confirmModal('删除史料', `确定删除「${d.title || d.reignRaw || '未命名史料'}」？文件将从磁盘移除。`, async () => {
          views.detail.dirty = false;
          if (views.detail._saveTimer) { clearTimeout(views.detail._saveTimer); views.detail._saveTimer = null; }
          await api('sources:delete', [d.id]);
          toast('已删除');
          await App.refreshInfo();
          App.go('#/library');
        }) }, '删除')));

    /* ---------- 左：元数据 ---------- */
    const convHint = h('div', { class: 'conv-hint', style: 'display:none' });
    const reignInp = h('input', { type: 'text', value: d.reignRaw, placeholder: '如：1768-6-11 / 嘉靖3 / 乾隆33 6 11 / 乾隆33 闰6 11 / 万历十二年 / 前140' });
    const ceInp = h('input', { type: 'number', value: d.ceYear == null ? '' : d.ceYear, placeholder: '年', style: 'width:74px' });
    const ceMonInp = h('input', { type: 'number', min: 1, max: 12, value: d.ceMonth == null ? '' : d.ceMonth, placeholder: '月', style: 'width:54px' });
    const ceDayInp = h('input', { type: 'number', min: 1, max: 31, value: d.ceDay == null ? '' : d.ceDay, placeholder: '日', style: 'width:54px' });
    const lunarLine = h('div', { class: 'small muted lunar-line' });
    let lunarSeq = 0;
    // 公历三格里的日期同样实时给出农历（输入公历、显示农历）
    const updateLunarLine = async () => {
      const seq = ++lunarSeq;
      if (d.ceYear == null) { lunarLine.textContent = ''; return; }
      if (d.ceMonth == null || d.ceDay == null) { lunarLine.textContent = '农历：填写月、日即可换算'; return; }
      try {
        const sl = await api('nianhao:solarLunar', { year: d.ceYear, month: d.ceMonth, day: d.ceDay, reignRaw: d.reignRaw });
        if (seq !== lunarSeq) return;
        if (sl && sl.ok) lunarLine.textContent = '农历：' + sl.text;
        else if (sl && sl.code === 'bad-date') lunarLine.textContent = '农历：公历日期不存在，请核对';
        else if (sl && sl.code === 'out-of-range') lunarLine.textContent = '农历：朔闰表未覆盖（公元前 140 – 1911 年）';
        else lunarLine.textContent = '';
      } catch (e) { lunarLine.textContent = ''; }
    };
    const syncConv = (ok, month, day) => {
      if (ok) {
        d.ceMonth = month == null ? null : month;
        d.ceDay = day == null ? null : day;
        ceMonInp.value = d.ceMonth == null ? '' : d.ceMonth;
        ceDayInp.value = d.ceDay == null ? '' : d.ceDay;
      }
    };
    const updateConv = debounce(async (silent) => {
      const r = await api('nianhao:convert', reignInp.value.trim());
      if (!reignInp.value.trim()) { convHint.innerHTML = ''; convHint.style.display = 'none'; return; }
      convHint.style.display = '';
      renderConvHint(convHint, r);
      if (r.ok && r.ce != null) { ceInp.value = r.ce; d.ceYear = r.ce; syncConv(true, r.month, r.day); }
      d.reignRaw = reignInp.value.trim();
      updateLunarLine();
      if (!silent) views.detail.markDirty('编辑纪年', d.reignRaw);
    }, 260);
    reignInp.addEventListener('input', () => updateConv(false));
    if (d.reignRaw) updateConv(true);
    updateLunarLine();
    ceInp.addEventListener('change', () => { d.ceYear = ceInp.value === '' ? null : Number(ceInp.value); updateLunarLine(); views.detail.markDirty('编辑纪年', ''); });
    ceMonInp.addEventListener('change', () => { d.ceMonth = ceMonInp.value === '' ? null : Number(ceMonInp.value); updateLunarLine(); views.detail.markDirty('编辑纪年', ''); });
    ceDayInp.addEventListener('change', () => { d.ceDay = ceDayInp.value === '' ? null : Number(ceDayInp.value); updateLunarLine(); views.detail.markDirty('编辑纪年', ''); });

    const srcInp = h('input', { type: 'text', value: d.source, placeholder: '古籍、档案、文献、馆藏来源（必填）' });
    srcInp.addEventListener('input', () => { d.source = srcInp.value; views.detail.markDirty('编辑出处', ''); });

    // 分类
    const catBox = h('div', { class: 'chip-list' });
    const renderCats = () => {
      catBox.innerHTML = '';
      d.categories.forEach(c => catBox.appendChild(h('span', { class: 'chip', title: '点击移除', onclick: () => { d.categories = d.categories.filter(x => x !== c); renderCats(); views.detail.markDirty(); } }, c, ' ×')));
    };
    renderCats();
    const catInp = h('input', { type: 'text', placeholder: '输入分类后回车（支持 一级/二级）', style: 'flex:1;min-width:170px' });
    catInp.addEventListener('keydown', e => {
      if (e.key === 'Enter' && catInp.value.trim()) {
        catInp.value.split(/[;；、,，]/).map(s => s.trim()).filter(Boolean).forEach(c => { if (!d.categories.includes(c)) d.categories.push(c); });
        catInp.value = '';
        renderCats(); views.detail.markDirty();
      }
    });

    // 专题
    const topicBox = h('div', { class: 'topic-pick' });
    const renderTopics = (list) => {
      topicBox.innerHTML = '';
      const names = new Set(list.map(t => t.name).concat(d.topics));
      names.forEach(name => {
        const on = d.topics.includes(name);
        topicBox.appendChild(h('span', {
          class: 'chip' + (on ? ' on' : ''), title: on ? '点击移出专题' : '点击加入专题',
          onclick: () => {
            if (on) d.topics = d.topics.filter(x => x !== name);
            else d.topics = d.topics.concat([name]);
            renderTopics(list); views.detail.markDirty();
          }
        }, (on ? '✓ ' : '') + name));
      });
      const nw = h('input', { type: 'text', placeholder: '＋ 新建专题', style: 'width:130px;padding:3px 8px;font-size:15px' });
      nw.addEventListener('keydown', async e => {
        if (e.key === 'Enter' && nw.value.trim()) {
          const name = nw.value.trim();
          try { await api('topics:save', { name }); } catch (err) { /* 已存在则直接用 */ }
          if (!d.topics.includes(name)) d.topics.push(name);
          renderTopics(await api('topics:list'));
          views.detail.markDirty();
        }
      });
      topicBox.appendChild(nw);
    };
    renderTopics(topics);

    const left = h('div', { class: 'card' },
      h('h3', null, '元数据'),
      h('div', { class: 'field' }, h('label', { class: 'fld' }, '史料纪年（输入公历或年号纪年，自动换算农历 / 公历）'), reignInp, convHint),
      h('div', { class: 'field' }, h('label', { class: 'fld' }, '公历纪年（年 / 月 / 日，月日可留空）'),
        h('div', { class: 'row', style: 'gap:6px;flex-wrap:nowrap' }, ceInp, h('span', { class: 'small muted' }, '年'), ceMonInp, h('span', { class: 'small muted' }, '月'), ceDayInp, h('span', { class: 'small muted' }, '日')), lunarLine),
      d.originalFile ? h('div', { class: 'field' }, h('label', { class: 'fld' }, 'OCR 原件'),
        h('div', { class: 'small muted', style: 'margin-bottom:6px' }, `${d.originalFile}${d.ocr && d.ocr.pages ? ` · ${/^mineru/i.test(d.ocr.engine || '') ? 'MinerU ' : ''}已识别 ${d.ocr.pages} 页` : ''}`),
        h('button', { class: 'btn small', onclick: () => App.go('#/proof/' + d.id) }, '对照原件精校'),
        h('div', { class: 'small muted', style: 'margin-top:6px;line-height:1.6' }, '正文为 OCR 识别稿：在精校界面保存时会以页框文字为准，覆盖此处的直接改动。')) : null,
      h('div', { class: 'field' }, h('label', { class: 'fld' }, '史料出处（必填）'), srcInp),
      h('div', { class: 'field' }, h('label', { class: 'fld' }, '史料分类'), catBox, h('div', { class: 'row', style: 'margin-top:6px' }, catInp)),
      h('div', { class: 'field' }, h('label', { class: 'fld' }, '所属专题（可多选、可为空）'), topicBox),

      /* 图片附件 */
      (() => {
        const attBox = h('div', { class: 'att-box' });
        const attUrl = f => `attachment:///${d.id}/${encodeURIComponent(f)}`;
        const renderAtt = async () => {
          let list = [];
          if (d.id) {
            try { list = await api('images:list', d.id) || []; } catch (e) { list = []; }
          }
          attBox.innerHTML = '';
          if (!list.length) attBox.appendChild(h('div', { class: 'small muted' }, '暂无图片附件'));
          list.forEach(att => {
            const thumb = h('div', { class: 'att-item' },
              h('img', { src: attUrl(att.filename), class: 'att-thumb', title: '点击预览大图', onclick: () => openImageViewer(attUrl(att.filename), att.filename) }),
              h('div', { class: 'att-name', title: att.filename }, att.filename),
              h('button', {
                class: 'btn small', title: '把这张图插入正文末尾（Markdown 图片语法，可在预览中查看）',
                onclick: () => {
                  const url = `attachment:///${d.id}/${encodeURIComponent(att.filename)}`;
                  const md = `![${att.filename}](${url})`;
                  const cur = String(bodyEditor.getValue() || '').replace(/\s+$/, '');
                  bodyEditor.setValue((cur ? cur + '\n\n' : '') + md + '\n');
                  d.body = bodyEditor.getValue();
                  views.detail.markDirty('编辑正文', '插入图片');
                  toast('已插入正文，可点「预览」查看');
                }
              }, '插入正文'),
              h('button', { class: 'btn small danger', onclick: async () => {
                try {
                  await api('images:delete', { sourceId: d.id, filename: att.filename });
                  toast('已删除附件');
                  renderAtt();
                } catch (e) { toast('删除失败：' + e.message, 'err'); }
              } }, '删除'));
            attBox.appendChild(thumb);
          });
        };
        views.detail.refreshAttachments = renderAtt;
        renderAtt();

        const pasteArea = h('div', {
          class: 'att-paste', tabindex: '0',
          title: '点击获得焦点后按 Ctrl+V 粘贴；也可在本详情页任意位置直接 Ctrl+V，或直接拖入图片文件'
        }, h('span', null, '点击此处后 Ctrl+V 粘贴截图，或直接拖入图片'));

        const handlePaste = async e => {
          // 仅在详情页生效（切走视图后 document 上可能残留监听）
          if (!location.hash.startsWith('#/source/')) return;
          const cd = e.clipboardData;
          const items = cd && cd.items;
          if (!items || !items.length) return;
          const imgItem = Array.from(items).find(it => it.type && it.type.startsWith('image/'));
          if (!imgItem) return;
          // 剪贴板同时含文本时优先保持普通文本粘贴（如从网页复制的内容）
          if (cd.types && Array.from(cd.types).some(t => String(t).startsWith('text/'))) return;
          e.preventDefault();
          if (!d.id) { toast('请先保存史料，再添加图片附件', 'err'); return; }
          const blob = imgItem.getAsFile();
          if (!blob) return;
          const reader = new FileReader();
          reader.onload = async () => {
            try {
              const b64 = String(reader.result).split(',')[1];
              await api('images:select', { sourceId: d.id, files: [{ name: blob.name || '剪贴板截图.png', data: b64 }] });
              toast('截图已添加为图片附件');
              renderAtt();
            } catch (err) { toast('添加失败：' + err.message, 'err'); }
          };
          reader.readAsDataURL(blob);
        };
        // document 级监听：焦点在详情页任何位置（含标题输入框）甚至页头都能 Ctrl+V；
        // 监听器随每次渲染重挂（先摘旧的），且仅在详情路由下生效。
        // 注意：只挂 document 一处，避免冒泡重复触发。
        if (views.detail._pasteHandler) document.removeEventListener('paste', views.detail._pasteHandler);
        document.addEventListener('paste', handlePaste);
        views.detail._pasteHandler = handlePaste;

        const btnRow = h('div', { class: 'row', style: 'margin-top:8px' },
          h('button', { class: 'btn small', onclick: async () => {
            if (!d.id) { toast('请先保存史料，再添加附件', 'err'); return; }
            try {
              const r = await api('images:select', { sourceId: d.id });
              if (!r || r.canceled) return;
              const added = (r.results || []).length;
              if (added) { toast(`已添加 ${added} 张图片附件`); renderAtt(); }
            } catch (e) { toast('添加失败：' + e.message, 'err'); }
          } }, '选择图片文件'),
          h('button', { class: 'btn small', onclick: async () => {
            if (!d.id) { toast('请先保存史料，再添加附件', 'err'); return; }
            try {
              await api('images:paste', { sourceId: d.id });
              toast('剪贴板截图已添加');
              renderAtt();
            } catch (e) { toast('添加失败：' + e.message, 'err'); }
          } }, '粘贴剪贴板截图'));

        return h('div', { class: 'field' }, h('label', { class: 'fld' }, '图片附件'),
          attBox, btnRow, pasteArea,
          h('div', { class: 'small muted', style: 'margin-top:6px' }, '支持 PNG/JPG/GIF/WebP 等，存储于史料库 _attachments 目录；点击缩略图可预览大图'));
      })(),

      /* 反向关联：哪些论据引用了这条史料 */
      (() => {
        if (isNew || !d.id) return null;
        const box = h('div', { class: 'backlinks-box' },
          h('label', { class: 'fld' }, '被论据引用'));
        const list = h('div', null, h('div', { class: 'small muted' }, '检查中…'));
        box.appendChild(list);
        api('sources:backlinks', d.id).then(rows => {
          list.innerHTML = '';
          const lbl = box.querySelector('label.fld');
          if (lbl) lbl.textContent = `被论据引用（${(rows || []).length}）`;
          if (!rows || !rows.length) {
            list.appendChild(h('div', { class: 'small muted' }, '暂无论据文献关联此史料'));
            return;
          }
          rows.forEach(r => {
            const meta = [r.docType, r.authors, r.year, r.venue].filter(Boolean).join(' · ');
            const card = h('div', { class: 'backlink-item', onclick: () => App.openEvidence(r.id) },
              h('div', { class: 'backlink-title' }, r.title),
              meta ? h('div', { class: 'backlink-meta' }, meta) : null,
              ...r.excerpts.slice(0, 2).map(ex => h('div', { class: 'backlink-quote' },
                (ex.page != null ? `〔第 ${ex.page} 页〕` : '') + ex.text + (ex.text.length >= 140 ? '…' : ''))));
            list.appendChild(card);
          });
        }).catch(() => { list.innerHTML = ''; });
        return box;
      })(),

      h('div', { class: 'small muted', style: 'margin-top:14px;line-height:2' },
        h('div', null, '添加时间：' + (d.addedAt || '保存后自动生成')),
        h('div', null, '最后修改：' + (d.updatedAt || '—')),
        h('div', null, '文件 ID：' + (d.id || '保存后生成'))));

    /* ---------- 右：正文 / 笔记 / 日志 ---------- */
    const tabsBox = h('div', { class: 'card' });
    const tabs = h('div', { class: 'tabs' });
    const pane = h('div');
    let cur = 'body';

    // 正文编辑器：所见即所得，高亮直接以颜色显示（保存时仍写回 ==…{类型}==）
    const bodyEditor = createRichEditor({
      value: d.body || '',
      placeholder: '史料原文…（选中文字后点上方色块加高亮，颜色即时显示）',
      onChange: text => {
        d.body = text;
        views.detail.markDirty('编辑正文', '正文自动保存');
        views.detail.pushHistorySoon(d.id, 'body', text);
      }
    });
    views.detail.bodyEditor = bodyEditor;

    // 正文预览：表格、图片按 Markdown 渲染（编辑区仍保留原始语法）
    const bodyPreview = h('div', { class: 'preview body-preview', style: 'display:none;max-height:72vh;overflow:auto' });
    let previewing = false;
    const previewBtn = h('button', { class: 'btn small', title: '预览正文中的表格与图片' }, '预览');
    previewBtn.addEventListener('click', () => {
      previewing = !previewing;
      if (previewing) {
        bodyPreview.innerHTML = mdPreview(bodyEditor.getValue()) || '<span class="muted">（暂无正文）</span>';
        bodyEditor.el.style.display = 'none';
        hlBar.style.display = 'none';
        bodyPreview.style.display = '';
        previewBtn.textContent = '返回编辑';
      } else {
        bodyPreview.style.display = 'none';
        bodyEditor.el.style.display = '';
        hlBar.style.display = '';
        previewBtn.textContent = '预览';
      }
    });

    const applyHl = key => {
      if (key === '清除') {
        if (!bodyEditor.clearHighlight()) toast('请先选中含高亮的文字', 'err');
        return;
      }
      if (!bodyEditor.applyHighlight(key)) toast('请先选中要高亮的文字', 'err');
    };

    const hlBar = h('div', { class: 'hl-toolbar' },
      h('span', { class: 'small muted' }, '高亮：'),
      ...HL_KEYS.map(k => h('button', {
        class: 'hl-btn hl-' + k,
        onmousedown: e => e.preventDefault(),   // 保住选区
        onclick: () => applyHl(k)
      }, k)),
      h('button', { class: 'hl-btn', onmousedown: e => e.preventDefault(), onclick: () => applyHl('清除') }, '清除'),
      h('span', { style: 'flex:1' }),
      h('button', {
        class: 'btn small', title: '把选中文字摘录为人物/地名索引卡片',
        onmousedown: e => e.preventDefault(),
        onclick: () => views.detail.cardModal(bodyEditor)
      }, '摘录卡片'));

    /* —— 正文字号缩放：记住上次字号（settings.bodyFontPx）—— */
    const BODY_MIN = 14, BODY_MAX = 30, BODY_DEFAULT = 16;
    const fontLbl = h('span', { class: 'body-font-lbl small' });
    let fontPx = BODY_DEFAULT;
    const applyFont = px => {
      fontPx = Math.min(BODY_MAX, Math.max(BODY_MIN, Math.round(px)));
      bodyEditor.el.style.fontSize = fontPx + 'px';
      bodyPreview.style.fontSize = fontPx + 'px';
      fontLbl.textContent = fontPx + ' px';
    };
    const setFont = px => {
      applyFont(px);
      api('settings:set', { bodyFontPx: fontPx }).catch(() => {});
    };
    applyFont(Number(prefs.bodyFontPx) || BODY_DEFAULT);

    // 焦点在正文编辑器内时，Ctrl + = / - / 0 同样可缩放
    const fontKeys = e => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.key === '=' || e.key === '+') { e.preventDefault(); setFont(fontPx + 1); }
      else if (e.key === '-' || e.key === '_') { e.preventDefault(); setFont(fontPx - 1); }
      else if (e.key === '0') { e.preventDefault(); setFont(BODY_DEFAULT); }
    };
    bodyEditor.el.addEventListener('keydown', fontKeys);

    const fontBar = h('div', { class: 'row body-font-bar', style: 'margin-top:8px' },
      h('span', { class: 'small muted' }, '正文字号'),
      h('button', { class: 'btn small', title: '缩小正文（Ctrl + -）', onclick: () => setFont(fontPx - 1) }, 'A−'),
      fontLbl,
      h('button', { class: 'btn small', title: '放大正文（Ctrl + =）', onclick: () => setFont(fontPx + 1) }, 'A＋'),
      h('button', { class: 'btn small', title: '恢复默认字号（Ctrl + 0）', onclick: () => setFont(BODY_DEFAULT) }, '复位'),
      h('span', { style: 'flex:1' }),
      previewBtn);

    // 笔记编辑器
    const noteTa = h('textarea', { rows: 14, placeholder: '史料笔记：考证、批注、解读、溯源记录（自动实时保存，可无限次编辑）' });
    noteTa.value = d.note || '';
    noteTa.addEventListener('input', () => {
      d.note = noteTa.value;
      views.detail.markDirty('编辑笔记', '笔记自动保存');
      views.detail.pushHistorySoon(d.id, 'note', d.note);
    });
    const notePreview = h('div', { class: 'preview', style: 'display:none' });
    views.detail._noteTa = noteTa;
    views.detail._notePreview = notePreview;
    const noteToggle = h('button', { class: 'btn small', onclick: () => {
      const showPrev = notePreview.style.display === 'none';
      notePreview.style.display = showPrev ? '' : 'none';
      noteTa.style.display = showPrev ? 'none' : '';
      notePreview.innerHTML = mdPreview(noteTa.value) || '<span class="muted">（暂无笔记）</span>';
      noteToggle.textContent = showPrev ? '返回编辑' : '预览';
    } }, '预览');
    const histBtn = h('button', { class: 'btn small', onclick: () => views.detail.historyModal(d.id) }, '修改历史');

    const paneBody = () => {
      pane.innerHTML = '';
      if (cur === 'body') pane.append(hlBar, bodyEditor.el, bodyPreview, fontBar);
      else if (cur === 'note') pane.append(
        h('div', { class: 'row', style: 'margin-bottom:8px' }, h('span', { class: 'small muted' }, '笔记与正文分离存储，导出 Markdown 时自动随档附带'), h('span', { style: 'flex:1' }), histBtn, noteToggle),
        noteTa, notePreview);
      else {
        const list = (d.log || []).slice().reverse();
        if (!list.length) pane.appendChild(h('div', { class: 'empty' }, '暂无操作记录。'));
        list.forEach(l => pane.appendChild(h('div', { class: 'log-line' },
          h('span', { class: 't' }, fmtTime(l.time)), l.action, l.detail ? h('span', { class: 'muted' }, ' · ' + l.detail) : null)));
      }
    };

    const bodyInnerEl = () => (previewing ? bodyPreview : bodyEditor.el);
    const innerOf = k => (k === 'body' ? bodyInnerEl() : (k === 'note' ? noteTa : null));

    [['body', '史料原文'], ['note', '史料笔记'], ['log', '操作日志']].forEach(([k, t]) => {
      const b = h('button', { class: k === cur ? 'active' : '', onclick: () => {
        if (cur === k) return;
        const rec = views.detail.tabScroll[cur] || {};
        rec.outer = el.scrollTop;
        const ie = innerOf(cur);
        if (ie) rec.inner = ie.scrollTop;
        views.detail.tabScroll[cur] = rec;
        cur = k;
        tabs.querySelectorAll('button').forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        paneBody();
        // 切回上次看过的页签时回到当时的滚动位置；首次进入的页签从顶部开始
        requestAnimationFrame(() => {
          const m = views.detail.tabScroll[k];
          el.scrollTop = m ? (m.outer || 0) : 0;
          const target = innerOf(k);
          if (m && target) target.scrollTop = m.inner || 0;
        });
      } }, t);
      tabs.appendChild(b);
    });
    paneBody();
    // 正文含表格或图片时默认进入预览，避免一屏 Markdown 语法
    const richBody = /(^|\n)\s*\|.+\|/.test(bodyEditor.getValue()) || /!\[[^\]]*\]\([^)]+\)/.test(bodyEditor.getValue());
    if (richBody) previewBtn.click();
    tabsBox.append(tabs, pane);

    el.appendChild(head);
    el.appendChild(h('div', { class: 'detail-grid' }, left, tabsBox));
  },

  markDirty(action, detail) {
    views.detail.dirty = true;
    if (action) views.detail._pendingAction = { action, detail: detail || '' };
    const d = views.detail.draft;
    if (views.detail._saveBadge) {
      views.detail._saveBadge.set(d && d.id ? 'dirty' : 'unsaved', d && d.id ? '● 未保存' : '○ 未入库');
    }
    if (views.detail._saveTimer) clearTimeout(views.detail._saveTimer);
    if (d && d.id && d.source) {
      views.detail._saveTimer = setTimeout(() => {
        const pa = views.detail._pendingAction || {};
        views.detail.save(false, pa.action || '自动保存', pa.detail || '');
      }, 1200);
    }
  },

  async flush() {
    if (views.detail._saveTimer) { clearTimeout(views.detail._saveTimer); views.detail._saveTimer = null; }
    const d = views.detail.draft;
    if (views.detail.dirty && d && d.id && d.source) {
      const pa = views.detail._pendingAction || {};
      await views.detail.save(false, pa.action || '自动保存', pa.detail || '');
    }
  },

  async save(explicit, action, detail) {
    const d = views.detail.draft;
    if (!d) return;
    if (views.detail._saveTimer) { clearTimeout(views.detail._saveTimer); views.detail._saveTimer = null; }
    if (!d.source && (explicit || d.title || d.body)) {
      if (explicit) { toast('史料出处为必填项', 'err'); return false; }
      return; // 自动保存时不打断，但缺出处会在显式保存时提示
    }
    if (views.detail._saveBadge) views.detail._saveBadge.set('saving');
    try {
      const saved = await api('sources:save', Object.assign({}, d, { action, logDetail: detail }));
      const wasNew = !d.id;
      d.id = saved.id;
      d.addedAt = saved.addedAt;
      d.updatedAt = saved.updatedAt;
      if (wasNew) {
        history.replaceState(null, '', '#/source/' + saved.id);
        await App.refreshInfo();
        toast('已入库：' + saved.title);
      } else if (explicit) {
        toast('已保存');
      }
      views.detail.dirty = false;
      views.detail._pendingAction = null;
      if (views.detail._saveBadge) views.detail._saveBadge.set('saved');
      return true;
    } catch (e) {
      if (views.detail._saveBadge) views.detail._saveBadge.set('error');
      toast('保存失败：' + e.message, 'err');
      return false;
    }
  },

  pushHistorySoon: debounce(async (id, kind, text) => {
    if (!id) return;
    try { await api('sources:pushHistory', { id, kind, text }); } catch (e) { /* 忽略 */ }
  }, 3000),

  async historyModal(id) {
    if (!id) { toast('保存史料后才会记录修改历史', 'err'); return; }
    const arr = await api('sources:history', id);
    const list = arr.slice().reverse().filter(x => x.kind === 'note');
    let closeModal = null;
    const renderItem = x => {
      const text = String(x.text || '');
      const isLong = text.length > 360 || text.split('\n').length > 8;
      const bodyEl = h('div', { class: 'hist-body' + (isLong ? ' clamped' : '') }, text);
      const toggleBtn = isLong ? h('button', {
        class: 'btn small',
        onclick: () => {
          const clamped = bodyEl.classList.toggle('clamped');
          toggleBtn.textContent = clamped ? '展开全文' : '收起';
        }
      }, '展开全文') : null;
      const restoreBtn = h('button', {
        class: 'btn small primary',
        onclick: async () => {
          const d = views.detail.draft;
          if (!d) return;
          if (d.note && d.note !== text) {
            try { await api('sources:pushHistory', { id: d.id, kind: 'note', text: d.note }); } catch (e) { /* ignore */ }
          }
          d.note = text;
          if (views.detail._noteTa) views.detail._noteTa.value = text;
          if (views.detail._notePreview && views.detail._notePreview.style.display !== 'none') {
            views.detail._notePreview.innerHTML = mdPreview(text) || '<span class="muted">（暂无笔记）</span>';
          }
          await views.detail.save(false, '恢复笔记历史', fmtTime(x.time));
          toast('已恢复到此历史版本（原笔记已自动留档）');
          if (typeof closeModal === 'function') closeModal();
        }
      }, '恢复到此版本');
      return h('div', { class: 'card hist-card' },
        h('div', { class: 'hist-head' },
          h('span', { class: 'small muted' }, `${fmtTime(x.time)} · ${text.length} 字`),
          h('div', { class: 'row', style: 'gap:6px' }, toggleBtn, restoreBtn)),
        bodyEl);
    };
    closeModal = openModal({
      title: '笔记修改历史（最近 80 次）',
      wide: true,
      body: list.length
        ? h('div', null, list.map(renderItem))
        : h('div', { class: 'empty' }, '暂无历史版本（笔记编辑后约 3 秒记录一次）。')
    });
  },

  async cardModal(ed) {
    const sel = ed.getSelectionText().trim();
    if (!sel || sel.length > 20) { toast('请先在正文中选中一个名词（2–12 字为宜）', 'err'); return; }
    const d = views.detail.draft;
    if (!d.id) { toast('请先保存史料，再摘录卡片', 'err'); return; }
    const termInp = h('input', { type: 'text', value: sel });
    const typeSel = h('select', null, ['人名', '地名', '职官', '典章', '其他'].map(v => h('option', { value: v }, v)));
    const noteInp = h('input', { type: 'text', placeholder: '一句话说明（可空）' });
    openModal({
      title: '新建名词索引卡片',
      body: h('div', null,
        h('label', { class: 'fld' }, '名词'), termInp,
        h('label', { class: 'fld', style: 'margin-top:10px' }, '类型'), typeSel,
        h('label', { class: 'fld', style: 'margin-top:10px' }, '备注'), noteInp,
        h('p', { class: 'small muted' }, `将自动扫出「${sel}」在全库所有史料中的出现并记入卡片（当前史料：${d.title || d.reignRaw || '本史料'}）`)),
      actions: [
        { label: '取消' },
        {
          label: '建卡', primary: true, onClick: async () => {
            const term = termInp.value.trim();
            if (!term) return false;
            await api('cards:addRef', { term, type: typeSel.value, sourceId: d.id, excerpt: sel, note: noteInp.value.trim() });
            toast(`已加入名词索引：${term}`);
            await App.refreshInfo();
          }
        }
      ]
    });
  },

  async exportOne(id) {
    const settings = await api('settings:get');
    const cb = h('input', { type: 'checkbox', checked: !!settings.exportWithHighlights });
    openModal({
      title: '导出史料（含笔记）',
      body: h('div', null,
        h('p', { class: 'muted small' }, '导出内容包含：全部元数据 + 史料原文 + 附属笔记全文，实现史料与批注一体化备份。'),
        h('label', { class: 'row' }, cb, ' 保留原文高亮标记')),
      actions: [
        { label: '取消' },
        {
          label: '选择保存位置', primary: true, onClick: async () => {
            const r = await api('sources:exportOne', { id, withHighlights: cb.checked });
            if (r && r.canceled) return false;
            toast('已导出：' + r.path);
          }
        }
      ]
    });
  }
};
