'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const CHANNELS = [
  'app:info', 'app:build', 'app:seed', 'app:reseed', 'app:licenses',
  'sources:query', 'sources:get', 'sources:save', 'sources:delete',
  'sources:history', 'sources:pushHistory', 'sources:import', 'sources:importPaths', 'sources:backlinks',
  'corpus:status', 'corpus:pickRoot', 'corpus:import', 'corpus:index',
  'corpus:search', 'corpus:book', 'corpus:fullText',
  'corpus:folders', 'corpus:deleteFolder',
  'sources:exportToFolder', 'sources:exportOne', 'sources:bulkEdit',
  'topics:list', 'topics:save', 'topics:delete', 'topics:assign',
  'cards:list', 'cards:save', 'cards:delete', 'cards:addRef',
  'evidence:excerpts', 'evidence:saveExcerpt', 'evidence:deleteExcerpt',
  'evidence:refs', 'evidence:analysis', 'evidence:analyze', 'evidence:updateRef', 'evidence:createFromRef',
  'nianhao:list', 'nianhao:add', 'nianhao:delete', 'nianhao:deleteGroup', 'nianhao:restoreGroup', 'nianhao:convert', 'nianhao:solarLunar',
  'logs:list', 'settings:get', 'settings:set',
  'backup:create', 'backup:restore',
  'library:info', 'library:migrate', 'library:reset',
  'images:paste', 'images:select', 'images:list', 'images:delete',
  'ocr:pick', 'ocr:prepare', 'ocr:discard', 'ocr:page', 'ocr:commit', 'ocr:get', 'ocr:save',
  'mineru:status', 'mineru:pickPath', 'mineru:parse', 'mineru:cancel',
  'ui:contextMenu', 'ui:theme'
];

contextBridge.exposeInMainWorld('bridge', {
  invoke(channel, payload) {
    if (!CHANNELS.includes(channel)) return Promise.reject(new Error('未授权的通道：' + channel));
    return ipcRenderer.invoke(channel, payload);
  },
  onContextAction(handler) {
    if (typeof handler !== 'function') return () => {};
    const listener = (_e, data) => { try { handler(data); } catch (err) { console.error(err); } };
    ipcRenderer.on('ui:contextAction', listener);
    return () => { try { ipcRenderer.removeListener('ui:contextAction', listener); } catch (e) { /* ignore */ } };
  },
  onMineruProgress(handler) {
    if (typeof handler !== 'function') return () => {};
    const listener = (_e, data) => { try { handler(data); } catch (err) { console.error(err); } };
    ipcRenderer.on('mineru:progress', listener);
    return () => { try { ipcRenderer.removeListener('mineru:progress', listener); } catch (e) { /* ignore */ } };
  },
  getPathForFile(file) {
    try {
      if (webUtils && typeof webUtils.getPathForFile === 'function') return webUtils.getPathForFile(file) || '';
    } catch (e) { /* ignore */ }
    return (file && typeof file.path === 'string') ? file.path : '';
  }
});
