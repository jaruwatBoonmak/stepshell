import { t, getLanguage } from '../i18n.js';
import { h, icon, iconButton } from './ui.js';
import { hostDialog, snippetDialog } from './dialogs.js';
import { taskDialog } from './tasks.js';
import { exportDialog, importDialog } from './share.js';

const views = () => ({
  hosts: { tab: 'Hosts', add: t('host.add'), none: t('side.noHosts') },
  snippets: { tab: 'Snippets', add: t('snippet.add'), none: t('side.noSnippets') },
  tasks: { tab: t('side.tasks'), add: t('task.add'), none: t('side.noTasks') },
});

export class Sidebar {
  constructor(el, { onChange, onConnect, onSplit, canSplit, onSnippet, onTask, onLanguage }) {
    Object.assign(this, { onChange, onConnect, onSplit, canSplit, onSnippet, onTask });
    this.data = { hosts: [], snippets: [], tasks: [] };
    this.view = 'hosts';
    this.search = h('input.search', {
      type: 'search', spellcheck: false,
      oninput: () => this.render(),
      onkeydown: (e) => {
        if (e.key === 'Enter') this.list.querySelector('.item-main')?.click();
        if (e.key === 'ArrowDown') { e.preventDefault(); this.list.querySelector('.item-main')?.focus(); }
      },
    });
    this.language = iconButton('globe', '', onLanguage);
    this.switcher = h('div.switcher', { role: 'tablist' });
    this.list = h('div.list', {
      onkeydown: (e) => {
        const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (!by) return;
        e.preventDefault();
        const items = [...this.list.querySelectorAll('.item-main')];
        const i = items.indexOf(e.target.closest('.item')?.querySelector('.item-main'));
        (items[i + by] ?? (by < 0 ? this.search : null))?.focus();
      },
    });
    this.add = h('button.add', { type: 'button', onclick: () => this.addNew() });
    this.sharing = h('div.sharing', {},
      h('button', { type: 'button', onclick: () => importDialog(this.onChange) }, 'Import'),
      h('button', { type: 'button', onclick: () => exportDialog(this.data, (item) => this.data[this.view].includes(item)) }, 'Export'));
    el.append(h('div.brand', {}, 'StepShell', h('span.spacer'), this.language), this.switcher, this.search, this.list, this.sharing, this.add);
    this.render();
  }

  setData(data) {
    this.data = data;
    this.render();
  }

  addNew() {
    if (this.view === 'hosts') this.editHost();
    else if (this.view === 'snippets') snippetDialog(null, this.onChange);
    else this.editTask();
  }

  editTask(task = null) {
    return taskDialog(task, this.data.snippets, this.onChange);
  }

  editHost(host = null) {
    const groups = [...new Set(this.data.hosts.map((h) => h.group).filter(Boolean))].sort();
    return hostDialog(host, groups, this.onChange);
  }

  show(view) {
    this.view = view;
    this.search.value = '';
    this.render();
  }

  focusHosts() {
    this.show('hosts');
    this.search.focus();
  }

  render() {
    const text = views();
    this.search.placeholder = t('side.search');
    this.search.ariaLabel = t('side.search');
    this.language.title = this.language.ariaLabel = t('language.change');
    const tab = (view, label) => h('button', {
      type: 'button', role: 'tab', ariaSelected: String(this.view === view),
      onclick: () => this.show(view),
    }, label);
    this.switcher.replaceChildren(...Object.entries(text).map(([view, v]) => tab(view, v.tab)));
    this.add.replaceChildren(icon('plus'), text[this.view].add);
    this.sharing.hidden = this.view === 'hosts';
    const words = this.search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const match = (...texts) => words.every((w) => texts.join(' ').toLowerCase().includes(w));
    const rows = { hosts: () => this.#hosts(match), snippets: () => this.#snippets(match), tasks: () => this.#tasks(match) }[this.view]();
    if (rows.length) this.list.replaceChildren(...rows);
    else this.list.replaceChildren(h('p.note', {}, words.length ? t('side.noMatch') : text[this.view].none));
  }

  #hosts(match) {
    const groups = new Map();
    for (const host of this.data.hosts) {
      if (!match(host.label, host.address, host.username, host.group)) continue;
      if (!groups.has(host.group)) groups.set(host.group, []);
      groups.get(host.group).push(host);
    }
    const byName = (a, b) => a.localeCompare(b, getLanguage(), { numeric: true });
    return [...groups].sort(([a], [b]) => byName(a, b)).flatMap(([group, hosts]) => [
      group && h('h3', {}, group),
      ...hosts.sort((a, b) => byName(a.label, b.label)).map((host) => h('div.item', { 'data-color': host.color },
        h('button.item-main', { type: 'button', title: t('side.newTab'), onclick: () => this.onConnect(host) },
          h('strong', {}, host.label),
          h('small', {}, `${host.username}@${host.address}${host.port === 22 ? '' : `:${host.port}`}`)),
        this.canSplit() && iconButton('right', t('side.beside', { name: host.label }), () => this.onSplit(host)),
        iconButton('edit', t('common.edit', { name: host.label }), () => this.editHost(host)))),
    ]).filter(Boolean);
  }

  #tasks(match) {
    return this.data.tasks.filter((task) => match(task.name, task.description, ...task.steps.map((s) => s.title))).map((task) => h('div.item', {},
      h('button.item-main', { type: 'button', title: task.description || task.name, onclick: () => this.onTask(task) },
        h('strong', {}, task.name), h('small', {}, t('side.stepCount', { count: task.steps.length }))),
      iconButton('edit', t('common.edit', { name: task.name }), () => this.editTask(task))));
  }

  #snippets(match) {
    return this.data.snippets.filter((s) => match(s.name, s.command)).map((s) => h('div.item', {},
      h('button.item-main', { type: 'button', title: s.run ? t('side.runs', { command: s.command }) : t('side.types', { command: s.command }), onclick: () => this.onSnippet(s) },
        h('strong', {}, s.name), h('code', {}, s.command.split('\n')[0])),
      iconButton('edit', t('common.edit', { name: s.name }), () => snippetDialog(s, this.onChange))));
  }
}
