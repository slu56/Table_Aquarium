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
  release: (uid) => ipcRenderer.invoke('fish:sell', uid),
  sell: (uid) => ipcRenderer.invoke('fish:sell', uid),
  swapIn: (uid, targetUid) => ipcRenderer.invoke('fish:swapIn', uid, targetUid),
  sellBelow: (tier) => ipcRenderer.invoke('fish:sellBelow', tier),
  draw: (n) => ipcRenderer.invoke('fish:draw', n),
  noticeAction: (action) => ipcRenderer.send('notice:action', action),
  devCatch: (tier) => ipcRenderer.invoke('dev:catch', tier),
  openPanel: (tab) => ipcRenderer.send('panel:open', tab),
  hidePond: () => ipcRenderer.send('pond:hide'),
  setIgnoreMouse: (ignore) => ipcRenderer.send('pond:mouse', ignore),
  quit: () => ipcRenderer.send('app:quit'),
  installHooks: () => ipcRenderer.invoke('hooks:install'),
  uninstallHooks: () => ipcRenderer.invoke('hooks:uninstall'),
  dismissAgent: (id) => ipcRenderer.send('agent:dismiss', id),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.send('update:install'),
  onUpdate: on('update'),
  onAgents: on('agents'),
  onProgress: on('progress'),
  onDraw: on('draw'),
  onCoin: on('coin'),
  onNotice: on('notice'),
  onState: on('state'),
  onTab: on('panel:tab'),
  onDebug: (name, cb) => on('debug:' + name)(cb),
});
