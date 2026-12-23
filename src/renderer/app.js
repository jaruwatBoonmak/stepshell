import { t, setLanguage, getLanguage, languages } from '../i18n.js';
import { h, attempt, toast, field, iconButton, openDialog } from './ui.js';
import { listenForQuestions } from './dialogs.js';
import { Sidebar } from './sidebar.js';
import { Tabs } from './tabs.js';
import { Files } from './files.js';
import { Dock } from './dock.js';
import { TaskPanel } from './tasks.js';
import { exportDialog } from './share.js';

let languageChoice = window.api.language.choice;
setLanguage(window.api.language.active);
document.documentElement.lang = getLanguage();

const $ = (id) => document.getElementById(id);

const SHORTCUTS = {
  'ctrl+shift+KeyT': () => sidebar.focusHosts(),
  'ctrl+shift+KeyW': () => tabs.pane && tabs.closePane(tabs.pane),
  'ctrl+shift+KeyD': () => tabs.pane && tabs.split(tabs.pane, 'row'),
  'ctrl+shift+KeyE': () => tabs.pane && tabs.split(tabs.pane, 'column'),
  'ctrl+shift+KeyF': () => files.toggle(),
  'ctrl+shift+KeyG': () => toggleTask(),
  'ctrl+Tab': () => tabs.step(1),
  'ctrl+shift+Tab': () => tabs.step(-1),
};
const shortcut = (e) => !e.altKey && SHORTCUTS[`${e.ctrlKey ? 'ctrl+' : ''}${e.shiftKey ? 'shift+' : ''}${e.code}`];

const files = new Files($('files'), {
  onUpload: (pane) => {
    tabs.reveal(pane);
    files.toggle(true);
  },
});
function toggleTask() {
  if (!taskPanel.el.hidden) taskPanel.close();
  else if (taskPanel.task) taskPanel.open(taskPanel.task);
  else sidebar.show('tasks'); // Nothing opened yet: let the user pick one.
}
function send(command, run) {
  if (!tabs.pane?.send(command, run)) toast(t('app.connectFirst'), true);
}
const taskPanel = new TaskPanel($('task'), {
  onSend: send,
  onEdit: (task) => sidebar.editTask(task),
  onExport: (task) => exportDialog(sidebar.data, (item) => item.id === task.id),
});
const emptyAction = h('button.primary', { type: 'button', onclick: () => (sidebar.data.hosts.length ? sidebar.focusHosts() : sidebar.editHost()) });
const empty = h('div.empty', {}, h('h1'), h('p'), emptyAction, h('dl.keys'));
const keyHelp = () => [['Ctrl+Shift+T', t('app.keyHost')], ['Ctrl+Shift+D / E', t('app.keySplit')], ['Ctrl+Shift+F', t('app.keyFiles')], ['Ctrl+Shift+G', t('app.keyTask')], ['Ctrl+Tab', t('app.keyTab')], ['Ctrl+Shift+W', t('app.keyClose')]]
  .flatMap(([keys, what]) => [h('dt', {}, keys), h('dd', {}, what)]);
$('workspace').append(empty);

const sidebar = new Sidebar($('sidebar'), {
  onChange: setData,
  onConnect: (host) => tabs.openTab(host),
  onSplit: (host) => tabs.split(tabs.pane, 'row', host),
  canSplit: () => Boolean(tabs?.pane),
  onLanguage: chooseLanguage,
  onSnippet: (s) => send(s.command, s.run),
  onTask: (task) => taskPanel.open(task),
});

const panelButtons = h('div.panel-buttons');
function renderPanelButtons(dock) {
  const button = (name, label, panel, onclick) => iconButton(name, label, onclick, { ariaPressed: String(!panel.hidden) });
  panelButtons.replaceChildren(...[
    dock.both && iconButton(dock.sideBySide ? 'down' : 'right', t(dock.sideBySide ? 'dock.stack' : 'dock.side'), () => dock.toggleLayout()),
    button('folder', t('pane.files'), files.el, () => files.toggle()),
    button('task', t('app.taskPanel'), taskPanel.el, toggleTask),
  ].filter(Boolean));
}
const dock = new Dock($('dock'), files.el, taskPanel.el, renderPanelButtons);

let hadPane = false;
// `var`: the sidebar and shortcuts look this up while it is still being built.
var tabs = new Tabs({
  bar: $('tabbar'),
  workspace: $('workspace'),
  empty,
  extra: panelButtons,
  isShortcut: (e) => Boolean(shortcut(e)),
  onNew: () => sidebar.focusHosts(),
  onFiles: () => files.toggle(),
  onDrop: (pane, paths) => files.dropOn(pane, paths),
  onFocus: (pane) => {
    files.setPane(pane);
    if (Boolean(pane) !== hadPane) {
      hadPane = Boolean(pane);
      sidebar.render();
    }
  },
});

function setData(data) {
  sidebar.setData(data);
  taskPanel.setData(data);
  showEmpty(data);
}

function showEmpty(data) {
  const any = data.hosts.length > 0;
  empty.querySelector('dl').replaceChildren(...keyHelp());
  empty.querySelector('h1').textContent = any ? t('app.start') : t('app.first');
  empty.querySelector('p').textContent = any ? t('app.startHint') : t('app.firstHint');
  emptyAction.textContent = any ? t('app.findHost') : t('host.add');
}

/** Open connections carry on: only the text around them changes. */
async function chooseLanguage() {
  const select = h('select', { name: 'language' },
    h('option', { value: 'auto' }, t('language.auto')),
    languages().map(({ code, name }) => h('option', { value: code, lang: code }, name)));
  select.value = languageChoice;
  await openDialog({
    title: t('language.title'),
    confirm: t('common.save'),
    body: [field(t('language.title'), select)],
    submit: async () => {
      setLanguage(await window.api.setLanguage(select.value));
      languageChoice = select.value;
      document.documentElement.lang = getLanguage();
      sidebar.render();
      showEmpty(sidebar.data);
      files.relabel();
      tabs.relabel();
      renderPanelButtons(dock);
      if (taskPanel.task) taskPanel.render();
      return true;
    },
  });
}

window.addEventListener('keydown', (e) => {
  const action = shortcut(e);
  if (!action || document.querySelector('dialog[open]')) return;
  e.preventDefault();
  if (!e.repeat || e.code === 'Tab') action();
});
// A file dropped outside the panel must not replace the page.
for (const type of ['dragover', 'drop']) window.addEventListener(type, (e) => e.preventDefault());

listenForQuestions();
window.api.on('session:ready', (id) => tabs.panes.get(id)?.onReady());
window.api.on('session:data', (id, bytes) => tabs.panes.get(id)?.onData(bytes));
window.api.on('session:closed', (id, reason) => tabs.panes.get(id)?.onClosed(reason));

(async () => {
  const loaded = await attempt(() => window.api.data());
  if (!loaded) return;
  setData(loaded);
  if (loaded.damagedCopy) toast(t('app.damaged', { path: loaded.damagedCopy }), true);
})();
