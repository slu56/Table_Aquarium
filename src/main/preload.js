// 预加载脚本：只暴露有限的 API 给页面
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => {
  const fn = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
};

contextBridge.exposeInMainWorld('pond', {
  getState: () => ipcRenderer.invoke('state:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  setInPond: (uid, v) => ipcRenderer.invoke('fish:setInPond', uid, v),
  release: (uid) => ipcRenderer.invoke('fish:release', uid),
  devCatch: (tier) => ipcRenderer.invoke('dev:catch', tier),
  openPanel: (tab) => ipcRenderer.send('panel:open', tab),
  hidePond: () => ipcRenderer.send('pond:hide'),
  setIgnoreMouse: (ignore) => ipcRenderer.send('pond:mouse', ignore),
  quit: () => ipcRenderer.send('app:quit'),
  installHooks: () => ipcRenderer.invoke('hooks:install'),
  uninstallHooks: () => ipcRenderer.invoke('hooks:uninstall'),
  dismissAgent: (id) => ipcRenderer.send('agent:dismiss', id),
  onAgents: on('agents'),
  contextMenu: (info) => ipcRenderer.send('pond:context', info),
  onAction: on('pond:action'),
  onProgress: on('progress'),
  onCatch: on('catch'),
  onState: on('state'),
  onTab: on('panel:tab'),
  onDebug: (name, cb) => on('debug:' + name)(cb),
});
