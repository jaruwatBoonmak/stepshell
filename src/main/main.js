const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, safeStorage, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { copyOldData } = require('./migrate');
const { Store } = require('./store');
const { Sessions } = require('./sessions');
const { safeLocalName, freeLocalPath } = require('./transfer');
const { formatName, WRITERS, parseShare } = require('./share');
const { t, setLanguage, getLanguage, matchLanguage } = require('../i18n');

// The two variables are for tests.
const { STEPSHELL_DATA, STEPSHELL_OLD_DATA } = process.env;
if (STEPSHELL_DATA) app.setPath('userData', STEPSHELL_DATA);
if (!app.requestSingleInstanceLock()) app.exit();
if (!STEPSHELL_DATA || STEPSHELL_OLD_DATA) {
  try {
    copyOldData(STEPSHELL_OLD_DATA ?? path.join(app.getPath('appData'), 'SSHterminal'), app.getPath('userData'));
  } catch (err) {
    dialog.showErrorBox('StepShell', `SSHterminal → StepShell: ${err.message}`);
    app.exit(1);
  }
}

let win;
let store;
let sessions;
const questions = new Map();

const send = (channel, ...args) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
};

function ask(kind, details, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(null);
    const id = randomUUID();
    const finish = (answer) => {
      questions.delete(id);
      signal.removeEventListener('abort', onAbort);
      resolve(answer);
    };
    const onAbort = () => {
      send('question-gone', id);
      finish(null);
    };
    signal.addEventListener('abort', onAbort);
    questions.set(id, finish);
    send('question', { id, kind, details });
  });
}

/** Errors travel as values: Electron would otherwise prefix the message with its own text. */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return { value: await fn(...args) };
    } catch (err) {
      return { error: err.message };
    }
  });
}

function applyLanguage() {
  setLanguage(store.language === 'auto' ? matchLanguage(app.getPreferredSystemLanguages()) : store.language);
}

function registerIpc() {
  handle('language', (choice) => {
    store.setLanguage(choice);
    applyLanguage();
    return getLanguage();
  });
  const change = (fn) => (...args) => {
    const result = fn(...args);
    return { result, data: store.view() };
  };
  handle('data', () => ({ ...store.view(), damagedCopy: store.damagedCopy }));
  handle('host:save', change((h) => store.saveHost(h)));
  handle('host:delete', change((id) => store.deleteHost(id)));
  handle('snippet:save', change((s) => store.saveSnippet(s)));
  handle('snippet:delete', change((id) => store.deleteSnippet(id)));
  handle('task:save', change((t) => store.saveTask(t)));
  handle('task:delete', change((id) => store.deleteTask(id)));
  handle('share:export', async ({ taskIds, snippetIds, format }) => {
    const all = store.view();
    const items = {
      tasks: all.tasks.filter((t) => taskIds.includes(t.id)),
      snippets: all.snippets.filter((s) => snippetIds.includes(s.id)),
    };
    const chosen = [...items.tasks, ...items.snippets];
    const name = chosen.length === 1 ? safeLocalName(chosen[0].name) : t('share.guide');
    const { filePath } = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath('documents'), `${name}.${format}`),
      filters: [{ name: formatName(format), extensions: [format] }],
    });
    if (!filePath) return null;
    await fs.promises.writeFile(filePath, WRITERS[format](items));
    return filePath;
  });
  handle('share:read', async () => {
    const { filePaths: [file] } = await dialog.showOpenDialog(win, {
      title: t('share.openTitle'),
      filters: [{ name: formatName('json'), extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (!file) return null;
    if ((await fs.promises.stat(file)).size > 5_000_000) throw new Error(t('share.tooBig'));
    const items = parseShare(await fs.promises.readFile(file, 'utf8'));
    if (!items.tasks.length && !items.snippets.length) throw new Error(t('share.nothingInside'));
    return items;
  });
  handle('share:import', change((items) => store.importShare(items)));
  handle('key:choose', async () => {
    const ssh = path.join(app.getPath('home'), '.ssh');
    const { filePaths } = await dialog.showOpenDialog(win, {
      title: t('key.choose'),
      defaultPath: fs.existsSync(ssh) ? ssh : app.getPath('home'),
      properties: ['openFile', 'showHiddenFiles'],
    });
    return filePaths[0] ?? null;
  });

  handle('pane:open', (options) => sessions.open(options));
  ipcMain.on('pane:write', (e, id, data) => sessions.write(id, data));
  ipcMain.on('pane:resize', (e, id, cols, rows) => sessions.resize(id, cols, rows));
  ipcMain.on('pane:drawn', (e, id, bytes) => sessions.drawn(id, bytes));
  ipcMain.on('pane:close', (e, id) => sessions.close(id));
  ipcMain.on('answer', (e, id, answer) => questions.get(id)?.(answer));

  handle('files:list', (id, dir) => sessions.list(id, dir));
  handle('files:folder', (id) => sessions.folder(id));
  handle('files:mkdir', (id, dir, name) => sessions.mkdir(id, dir, name));
  handle('files:rename', (id, from, name) => sessions.rename(id, from, name));
  handle('files:remove', async (id, targets) => {
    for (const target of targets) await sessions.remove(id, target);
  });
  handle('files:choose', async (folders) => {
    const { filePaths } = await dialog.showOpenDialog(win, {
      title: folders ? t('files.chooseFolders') : t('files.chooseFiles'),
      properties: [folders ? 'openDirectory' : 'openFile', 'multiSelections'],
    });
    return filePaths;
  });
  handle('files:upload', async (id, locals, remoteDir) => {
    for (const local of locals) await sessions.upload(id, local, remoteDir);
  });
  handle('files:download', async (id, entries) => {
    const folder = app.getPath('downloads');
    if (entries.length === 1 && !entries[0].dir) {
      const { filePath } = await dialog.showSaveDialog(win, { defaultPath: path.join(folder, safeLocalName(entries[0].name)) });
      if (filePath) await sessions.download(id, entries[0].path, filePath);
      return;
    }
    const { filePaths: [target] } = await dialog.showOpenDialog(win, {
      title: t('files.chooseTarget'), defaultPath: folder, properties: ['openDirectory', 'createDirectory'],
    });
    if (!target) return;
    for (const entry of entries) {
      await sessions.download(id, entry.path, freeLocalPath(target, safeLocalName(entry.name)));
    }
  });
  ipcMain.on('files:cancel', (e, id) => sessions.cancelTransfer(id));

  ipcMain.on('copy', (e, value) => clipboard.writeText(String(value)));
  handle('paste', () => clipboard.readText());
  ipcMain.on('link', (e, url) => {
    // The address comes from server output: only ever hand web links to Windows.
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 760,
    minHeight: 480,
    show: false,
    backgroundColor: '#1b2027',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1b2027', symbolColor: '#aab4c0', height: 40 },
    webPreferences: { preload: path.join(__dirname, '../preload.js'), additionalArguments: [`--ui-language=${store.language},${getLanguage()}`] },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('render-process-gone', () => sessions.closeAll());
  win.loadFile(path.join(__dirname, '../../dist/index.html'));
}

app.on('second-instance', () => {
  if (win?.isMinimized()) win.restore();
  win?.focus();
});
app.on('window-all-closed', () => {
  sessions?.closeAll();
  app.quit();
});
app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  session.defaultSession.setPermissionRequestHandler((wc, permission, done) => done(false));
  store = new Store(path.join(app.getPath('userData'), 'data.json'), {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (value) => safeStorage.encryptString(value).toString('base64'),
    decrypt: (value) => safeStorage.decryptString(Buffer.from(value, 'base64')),
  });
  sessions = new Sessions({ store, ask, emit: (event, ...args) => send(`session:${event}`, ...args) });
  applyLanguage();
  registerIpc();
  createWindow();
});
