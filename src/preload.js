const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (channel) => async (...args) => {
  const { value, error } = await ipcRenderer.invoke(channel, ...args);
  if (error !== undefined) throw new Error(error);
  return value;
};
const tell = (channel) => (...args) => ipcRenderer.send(channel, ...args);
const EVENTS = ['session:ready', 'session:data', 'session:closed', 'session:transfer', 'question', 'question-gone'];

const [choice, active] = process.argv.find((a) => a.startsWith('--ui-language=')).split('=')[1].split(',');

contextBridge.exposeInMainWorld('api', {
  language: { choice, active },
  setLanguage: invoke('language'),
  data: invoke('data'),
  saveHost: invoke('host:save'),
  deleteHost: invoke('host:delete'),
  saveSnippet: invoke('snippet:save'),
  deleteSnippet: invoke('snippet:delete'),
  saveTask: invoke('task:save'),
  deleteTask: invoke('task:delete'),
  exportShare: invoke('share:export'),
  readShare: invoke('share:read'),
  importShare: invoke('share:import'),
  chooseKey: invoke('key:choose'),
  open: invoke('pane:open'),
  write: tell('pane:write'),
  resize: tell('pane:resize'),
  drawn: tell('pane:drawn'),
  close: tell('pane:close'),
  answer: tell('answer'),
  list: invoke('files:list'),
  folder: invoke('files:folder'),
  mkdir: invoke('files:mkdir'),
  rename: invoke('files:rename'),
  remove: invoke('files:remove'),
  chooseFiles: invoke('files:choose'),
  upload: invoke('files:upload'),
  download: invoke('files:download'),
  cancelTransfer: tell('files:cancel'),
  copy: tell('copy'),
  paste: invoke('paste'),
  openLink: tell('link'),
  pathOf: (file) => webUtils.getPathForFile(file),
  on: (event, fn) => {
    if (EVENTS.includes(event)) ipcRenderer.on(event, (e, ...args) => fn(...args));
  },
});
