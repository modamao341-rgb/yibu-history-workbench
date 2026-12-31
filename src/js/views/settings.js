'use strict';

views.settings = {
  async render(el) {
    const [info, settings, build] = await Promise.all([
      api('app:info'),
      api('settings:get'),
      api('app:build').catch(() => null)
    ]);

    el.appendChild(h('div', { class: 'page-head' },
      h('div', null, h('h1', null, '设置与备份'),
        h('div', { class: 'desc' }, '所有史料、笔记、专题数据本地存储，支持一键整机备份与恢复。'))));

    /* 数据位置 */
    const locCard = h('div', { class: 'card' });
    const renderLoc = async () => {
      const li = await api('library:info');
      locCard.innerHTML = '';
      locCard.append(
        h('h3', null, '数据位置'),
        h('p', { class: 'muted', style: 'line-height:1.9' },
          '史料库根目录：', h('code', null, li.root),
          li.usingCustom ? h('span', { class: 'tag topic', style: 'margin-left:8px' }, '自定义位置') : h('span', { class: 'tag', style: 'margin-left:8px' }, '默认位置'),
          h('br'),
          '每条史料为一个独立 Markdown 文件（元数据 + 原文 + 笔记 + 操作日志），可跨软件打开、适配学术归档。'),
        h('div', { class: 'row' },
          h('button', { class: 'btn', onclick: async () => {
            try {
              const r = await api('library:migrate');
              if (r && r.canceled) return;
              toast('迁移完成，共 ' + r.total + ' 条史料');
              await App.refreshInfo();
              renderLoc();
            } catch (e) { toast('迁移失败：' + e.message, 'err'); }
          } }, '更改存储位置（整体迁移）…'),
          li.usingCustom ? h('button', { class: 'btn', onclick: async () => {
            try {
              const r = await api('library:reset');
              if (r && r.changed === false) { toast('已在默认位置'); return; }
              toast('已迁回默认位置');
              await App.refreshInfo();
              renderLoc();
            } catch (e) { toast('无法迁回：' + e.message, 'err'); }
          } }, '迁回默认位置') : null,
          h('span', { class: 'small muted' }, `史料 ${info.total} 条 · 专题 ${info.topics} 个 · 名词卡片 ${info.cards} 张`)),
        h('p', { class: 'small muted', style: 'margin-top:8px' },
          '更换位置时会自动把全部史料、笔记、专题、日志整体复制到新目录并校验文件数，确认无误后才切换；旧位置数据会保留为 _migrated-* 归档，确认新位置正常后可手动删除。'));
    };
    await renderLoc();
    el.appendChild(locCard);

    /* 备份与恢复 */
    el.appendChild(h('div', { class: 'card' },
      h('h3', null, '备份与恢复'),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', onclick: async () => {
          const r = await api('backup:create');
          if (r && r.canceled) return;
          toast('备份完成：' + r.dir);
        } }, '一键整机备份'),
        h('button', { class: 'btn danger', onclick: () => confirmModal('从备份恢复', '将用所选备份覆盖当前史料库（现有数据会自动归档为 _replaced-* 文件夹，不会真正丢失）。', async () => {
          const r = await api('backup:restore');
          if (r && r.canceled) return false;
          toast('恢复完成，共 ' + r.total + ' 条史料');
          await App.refreshInfo();
          route();
        }) }, '从备份恢复…')),
      h('p', { class: 'small muted', style: 'margin-top:10px' }, '备份会复制整个史料库（含 _state 状态目录）到你选择的文件夹；恢复时旧数据自动归档，可反向恢复。')));

    /* 导入导出 */
    el.appendChild(h('div', { class: 'card' },
      h('h3', null, '导入 / 导出'),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: async () => {
          const r = await api('sources:import');
          if (r && r.canceled) return;
          toast(`导入完成：新增 ${r.imported} 条`);
          await App.refreshInfo();
        } }, '批量导入 Markdown 文件…'),
        h('label', { class: 'row' },
          h('input', {
            type: 'checkbox', checked: !!settings.exportWithHighlights,
            onchange: async e => { await api('settings:set', { exportWithHighlights: e.target.checked }); toast('已更新导出默认设置'); }
          }), ' 导出时默认保留原文高亮标记')),
      h('p', { class: 'small muted', style: 'margin-top:10px' }, '导入时自动识别 frontmatter 元数据、史料正文、附属笔记与操作日志；id 冲突时自动生成新 id，不会覆盖已有史料。')));

    /* 外部 OCR 引擎（本地 MinerU） */
    const mineruCard = h('div', { class: 'card mineru-settings-card' });
    const mineruPathInp = h('input', {
      type: 'text',
      value: settings.mineruPath || '',
      placeholder: '留空自动检测（如 D:\\anaconda3\\envs\\mineru4）',
      style: 'flex:1;min-width:260px'
    });
    const mineruStatusBox = h('div', { class: 'mineru-status small muted' }, '正在检测本地 MinerU 环境…');
    const renderMineruStatus = st => {
      mineruStatusBox.innerHTML = '';
      if (!st) {
        mineruStatusBox.textContent = '无法获取环境状态';
        return;
      }
      if (st.available) {
        const meta = [
          st.version ? `MinerU ${st.version}` : '已找到 mineru-kit',
          st.pythonVersion ? `Python ${st.pythonVersion}` : '',
          st.device ? `设备：${st.device.toUpperCase()}` : '',
          st.hasVlm ? '支持基础档 / 标准档 (VLM)' : (st.hasOnnx ? '支持基础档 (ONNX)' : '')
        ].filter(Boolean).join(' · ');
        mineruStatusBox.append(
          h('span', { class: 'badge mineru-ok' }, '已就绪'),
          h('span', { style: 'margin-left:8px' }, meta),
          h('div', { class: 'small muted', style: 'margin-top:4px;word-break:break-all' },
            '可执行文件：', h('code', null, st.exe),
            st.auto ? '（自动发现）' : '',
            st.modelDir ? ` · 模型目录：${st.modelDir}` : ''));
      } else {
        mineruStatusBox.append(
          h('span', { class: 'badge mineru-off' }, '未检测到'),
          h('span', { style: 'margin-left:8px' }, st.error || '未找到本地 MinerU 环境'));
      }
    };
    const probeMineru = async (probe, saveFirst) => {
      const val = mineruPathInp.value.trim();
      if (saveFirst) {
        await api('settings:set', { mineruPath: val });
      }
      if (probe) {
        mineruStatusBox.innerHTML = '';
        mineruStatusBox.textContent = '正在校验 mineru-kit 版本与模型配置…';
      }
      try {
        const st = await api('mineru:status', { path: val, probe: !!probe });
        renderMineruStatus(st);
        if (probe) toast(st.available ? '本地 MinerU 环境检测通过' : (st.error || '未找到 mineru-kit'), st.available ? '' : 'err');
      } catch (e) {
        renderMineruStatus({ available: false, error: e.message });
      }
    };
    const tierSel = h('select', { style: 'width:auto' },
      [['standard', '标准档（1.2B VLM + GPU，推荐论文 / 表格 / 公式）'],
       ['basic', '基础档（ONNX GPU，速度快）']]
        .map(([v, t]) => h('option', { value: v, selected: (settings.mineruTier || 'standard') === v }, t)));
    tierSel.addEventListener('change', async () => {
      await api('settings:set', { mineruTier: tierSel.value });
      toast('已更新 MinerU 默认解析档位');
    });
    mineruCard.append(
      h('h3', null, '外部 OCR 引擎（本地 MinerU）'),
      h('p', { class: 'small muted', style: 'margin:4px 0 10px;line-height:1.75' },
        '按需拉起本机部署的 ', h('code', null, 'mineru-kit'), ' 解析 PDF / 图片，完成后自动退出释放显存；保留段落、标题、脚注、Markdown 表格与插图，并直接进入图文对照精校。'),
      h('div', { class: 'row', style: 'margin-bottom:8px' },
        mineruPathInp,
        h('button', { class: 'btn', onclick: async () => {
          try {
            const r = await api('mineru:pickPath');
            if (!r || r.canceled) return;
            mineruPathInp.value = r.path || '';
            renderMineruStatus(r.status);
            toast(r.status && r.status.available ? '已配置本地 MinerU 路径' : '所选目录下未找到 mineru-kit', (r.status && r.status.available) ? '' : 'err');
          } catch (e) { toast('选择目录失败：' + e.message, 'err'); }
        } }, '选择目录…'),
        h('button', { class: 'btn primary', onclick: () => probeMineru(true, true) }, '保存并检测')),
      mineruStatusBox,
      h('div', { class: 'row', style: 'margin-top:12px;gap:14px;flex-wrap:wrap' },
        h('label', { class: 'row', style: 'gap:6px' }, h('span', { class: 'small muted' }, '默认档位'), tierSel),
        h('label', { class: 'row', style: 'gap:6px' },
          h('input', {
            type: 'checkbox', checked: settings.mineruStripHeaderFooter !== false,
            onchange: async e => { await api('settings:set', { mineruStripHeaderFooter: e.target.checked }); toast('已更新默认过滤设置'); }
          }), ' 自动剔除页眉 / 页脚 / 页码'),
        h('label', { class: 'row', style: 'gap:6px' },
          h('input', {
            type: 'checkbox', checked: settings.mineruExtractImages !== false,
            onchange: async e => { await api('settings:set', { mineruExtractImages: e.target.checked }); toast('已更新插图提取设置'); }
          }), ' 提取文档插图到附件并嵌入正文')),
      h('p', { class: 'small muted', style: 'margin-top:8px;line-height:1.65' },
        '提示：MinerU 擅长现代学术论文、多栏排版、表格与公式；竖排古籍或上下栏扫描件建议仍选用内置 PaddleOCR。'));
    el.appendChild(mineruCard);
    probeMineru(false, false);

    /* 界面主题 */
    const curTheme = (settings.theme === 'ivory' || settings.theme === 'dark') ? settings.theme : 'paper';
    const themeTile = (value, label, desc, sideBg, canvasBg, cardBg, accentBg, on) => h('button', {
      class: 'theme-tile' + (on ? ' on' : ''),
      onclick: async () => {
        App.applyTheme(value);
        try { await api('settings:set', { theme: value }); }
        catch (e) { toast('主题保存失败：' + e.message, 'err'); }
        toast(`已切换为${label}主题`);
        route();
      }
    },
      h('span', { class: 'theme-swatch', style: `background:${canvasBg}` },
        h('span', { class: 'ts-side', style: `background:${sideBg}` }),
        h('span', { class: 'ts-card', style: `background:${cardBg}` },
          h('span', { class: 'ts-dot', style: `background:${accentBg}` }))),
      h('span', { class: 'theme-tile-meta' },
        h('span', { class: 'theme-tile-name' }, label),
        h('span', { class: 'theme-tile-desc' }, desc)));
    el.appendChild(h('div', { class: 'card' },
      h('h3', null, '界面主题'),
      h('p', { class: 'small muted', style: 'margin-top:4px' }, '切换后立即生效，也可在顶栏右上角一键轮换；主题会随备份与迁移一起保存。'),
      h('div', { class: 'theme-grid' },
        themeTile('paper', '宣纸（暖白）', '清透暖白 · Craft 轻盈纸感', '#f3f1eb', '#faf9f5', '#ffffff', '#9e4a36', curTheme === 'paper'),
        themeTile('ivory', '象牙（书页）', '柔暖象牙 · Apple Books 书感', '#efeae0', '#f7f3ea', '#fdfbf6', '#8b4c35', curTheme === 'ivory'),
        themeTile('dark', '松烟（暗色）', '温润炭墨 · 夜间低眩光阅读', '#141311', '#1a1917', '#23211e', '#d07a5f', curTheme === 'dark'))));

    /* 年号库与示例数据 */
    el.appendChild(h('div', { class: 'card' },
      h('h3', null, '其他'),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => App.go('#/nianhao') }, '管理年号库'),
        h('button', { class: 'btn danger', onclick: () => confirmModal('清空并重建示例数据', '将删除当前全部史料（含图片附件）、专题、名词卡片、操作日志与笔记修改历史，并重新写入内置示例史料。仅用于演示！', async () => {
          const n = await api('app:reseed');
          toast(`已清空并重建示例史料 ${n} 条`);
          await App.refreshInfo();
          App.go('#/home');
        }) }, '清空库并重建示例数据…'))));

    el.appendChild(h('div', { class: 'card' },
      h('h3', null, '开源软件与免责声明'),
      h('div', { class: 'disclaimer' },
        h('p', null, h('strong', null, '免责声明：'), '本软件按“现状”提供，不附带任何明示或默示的担保。使用风险由使用者自行承担；作者不对史料丢失、识别错误、日期换算偏差或由此引起的任何损失承担责任。'),
        h('ul', null,
          h('li', null, 'OCR 识别与年号 / 农历换算均可能出错，正式引用前请核对原件与权威工具书。'),
          h('li', null, '请定期使用「一键整机备份」；因未备份造成的数据丢失不在担保范围内。'),
          h('li', null, '所有史料、图片与 PDF 均在本机处理，软件不上传任何数据。'),
          h('li', null, '本软件为学术辅助工具，不构成学术结论或法律意见。'))),
      h('table', { class: 'tbl', style: 'margin-top:12px' },
        h('thead', null, h('tr', null,
          h('th', null, '组件'), h('th', null, '用途'), h('th', null, '许可证'))),
        h('tbody', null,
          [
            ['Electron', '桌面应用运行时', 'MIT'],
            ['ONNX Runtime', 'OCR 模型推理', 'MIT'],
            ['PP-OCRv6 small（PaddleOCR）', '中文文字检测与识别模型', 'Apache-2.0'],
            ['pdf.js', 'PDF 页面渲染', 'Apache-2.0'],
            ['霞鹜文楷 LXGW WenKai', '界面与正文字体', 'SIL OFL 1.1'],
            ['js-yaml', 'Markdown frontmatter 解析', 'MIT'],
            ['pngjs', '页面图像解码', 'MIT'],
            ['chinese-conv', '繁简归一（引用文献匹配）', 'MIT']
          ].map(r => h('tr', null,
            h('td', null, r[0]),
            h('td', { class: 'muted' }, r[1]),
            h('td', null, r[2]))))),
      h('p', { class: 'small muted', style: 'margin-top:8px' },
        '第三方组件的版权归其各自作者所有，许可证全文随软件分发（lib/data/licenses）。仅用于开发 / 构建、不随软件运行的工具：Electron Builder、date-chinese、lunar-javascript 等。'),
      h('div', { class: 'row', style: 'margin-top:10px' },
        h('button', { class: 'btn small', onclick: async () => {
          try {
            const list = await api('app:licenses');
            openModal({
              title: '第三方开源软件许可证',
              wide: true,
              body: h('div', { class: 'license-box' }, list.map(l =>
                h('details', null,
                  h('summary', null, l.name),
                  h('pre', { class: 'license-text' }, l.text)))),
              actions: [{ label: '关闭' }]
            });
          } catch (e) { toast('读取许可证失败：' + e.message, 'err'); }
        } }, '查看第三方许可证全文'))));

    el.appendChild(h('div', { class: 'card' },
      h('h3', null, '关于'),
      h('p', { class: 'muted small', style: 'line-height:2' },
        '乙部史学研究工作台 v1.0 —— 轻量化史料整理工具：单条 Markdown 史料、年号自动换算、一史料多专题、',
        '笔记随档导出、原文多色高亮、时间线与进度仪表盘。适配文献整理、课题研究、学术结题与史料归档全流程。'),
      h('p', { class: 'small muted', style: 'margin-top:6px' },
        '最后编译：' + formatBuildTime(build) + ((build && build.version) ? `（v${build.version}）` : ''))));
  }
};

/** 打包时间：本地时区 YYYY-MM-DD HH:mm；开发模式显示未打包 */
function formatBuildTime(b) {
  if (!b || !b.packaged) return '开发版（未打包）';
  if (!b.at) return '未知（缺少打包记录）';
  const d = new Date(b.at);
  if (isNaN(d.getTime())) return String(b.at);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
