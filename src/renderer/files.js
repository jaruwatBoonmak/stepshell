import { t } from '../i18n.js';
import { h, icon, iconButton, attempt, confirmDialog, askName, openDialog, field, toast } from './ui.js';

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
function size(bytes) {
  let i = 0;
  while (bytes >= 1024 && i < UNITS.length - 1) { bytes /= 1024; i++; }
  return `${i && bytes < 10 ? bytes.toFixed(1) : Math.round(bytes)} ${UNITS[i]}`;
}
const dateFormat = () => new Intl.DateTimeFormat(t('language.dates'), { day: '2-digit', month: '2-digit', year: t('language.dates') === 'sv-SE' ? 'numeric' : '2-digit', hour: '2-digit', minute: '2-digit' });

const fileName = (local) => local.split(/[\\/]/).pop();

/** File panel for the focused pane. Remembers the folder of each pane. */
export class Files {
  /** onUpload(pane): an upload from a drop is starting, so show this panel. */
  constructor(el, { onUpload }) {
    this.onUpload = onUpload;
    this.el = el;
    this.pane = null;
    this.folders = new WeakMap();
    this.transfers = new Map();
    this.selected = new Set();
    this.listing = null;
    this.path = h('input.path', { spellcheck: false, onkeydown: (e) => { if (e.key === 'Enter') this.go(this.path.value); } });
    this.list = h('div.file-list', { role: 'listbox', ariaMultiSelectable: 'true', onclick: (e) => { if (e.target === this.list) this.#select(null); } });
    this.actionsEl = h('div.file-actions');
    this.head = h('div.files-head');
    this.pathRow = h('div.path-row');
    this.jobs = h('div.jobs');
    el.append(this.head, this.pathRow, this.actionsEl, this.list, this.jobs);
    this.relabel();
    el.addEventListener('dragover', (e) => { e.preventDefault(); if (this.listing) el.classList.add('dropping'); });
    el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('dropping'); });
    el.addEventListener('drop', (e) => {
      el.classList.remove('dropping');
      this.#upload([...e.dataTransfer.files].map((f) => window.api.pathOf(f)).filter(Boolean));
    });
    window.api.on('session:transfer', (job) => this.#onTransfer(job));
  }

  /** Writes all text again, for a new language. */
  relabel() {
    this.path.ariaLabel = t('files.path');
    this.list.ariaLabel = t('files.title');
    this.head.replaceChildren(h('strong', {}, t('files.title')), h('span.spacer'), iconButton('close', t('files.close'), () => this.toggle(false)));
    this.pathRow.replaceChildren(
      iconButton('up', t('files.up'), () => this.listing && this.go(this.listing.parent)),
      this.path,
      iconButton('newfolder', t('files.newFolder'), () => this.listing && this.#mkdir()),
      iconButton('refresh', t('files.reload'), () => this.go(this.listing?.path)));
    this.selected.clear();
    this.#render();
    for (const { job } of this.transfers.values()) this.#onTransfer(job);
  }

  toggle(show = this.el.hidden) {
    this.el.hidden = !show;
    if (show) this.#load();
  }

  /** Also called when the pane connects or disconnects. */
  setPane(pane) {
    const key = pane && `${pane.id} ${pane.status}`;
    if (this.key === key) return;
    this.key = key;
    this.pane = pane;
    this.listing = null;
    if (!this.el.hidden) this.#load();
  }

  #load() {
    if (this.pane?.status === 'ready') this.go(this.folders.get(this.pane));
    else {
      this.listing = null;
      this.#render();
    }
  }

  async go(dir) {
    const { pane } = this;
    if (pane?.status !== 'ready') return;
    const request = (this.request = Symbol());
    const listing = await attempt(() => window.api.list(pane.id, dir));
    if (request !== this.request || pane !== this.pane) return;
    if (listing) {
      if (listing.path !== this.listing?.path) this.list.scrollTop = 0;
      this.listing = listing;
      this.folders.set(pane, listing.path);
      this.selected.clear();
    }
    this.#render();
  }

  #select(entry, { add = false, range = false } = {}) {
    const entries = this.listing?.entries ?? [];
    if (!entry) this.selected.clear();
    else if (range && this.anchor) {
      const [from, to] = [entries.indexOf(this.anchor), entries.indexOf(entry)].sort((a, b) => a - b);
      this.selected = new Set(entries.slice(Math.max(0, from), to + 1));
    } else {
      if (add) {
        if (!this.selected.delete(entry)) this.selected.add(entry);
      } else this.selected = new Set([entry]);
      this.anchor = entry;
    }
    entries.forEach((e, i) => { this.list.children[i].ariaSelected = String(this.selected.has(e)); });
    this.#renderActions();
  }

  #open(entry) {
    if (entry.dir) this.go(entry.path);
    else this.#download([entry]);
  }

  #render() {
    this.path.value = this.listing?.path ?? '';
    this.path.disabled = !this.listing;
    this.#renderActions();
    if (!this.listing) {
      this.list.replaceChildren(h('p.note', {}, this.pane?.status === 'ready' ? t('files.cannotOpen') : t('files.connectFirst')));
      return;
    }
    if (!this.listing.entries.length) {
      this.list.replaceChildren(h('p.note', {}, t('files.empty')));
      return;
    }
    const date = dateFormat();
    this.list.replaceChildren(...this.listing.entries.map((entry) => h(entry.dir ? 'div.file.folder' : 'div.file', {
      role: 'option', tabIndex: 0, ariaSelected: 'false', title: entry.name,
      onclick: (e) => this.#select(entry, { add: e.ctrlKey, range: e.shiftKey }),
      ondblclick: () => this.#open(entry),
      onkeydown: (e) => {
        if (e.key === 'Enter') this.#open(entry);
        else if (e.key === ' ') { e.preventDefault(); this.#select(entry, { add: true }); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); e.currentTarget.nextElementSibling?.focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); e.currentTarget.previousElementSibling?.focus(); }
      },
    },
    icon(entry.dir ? 'folder' : 'file'),
    h('span.file-name', {}, entry.name, entry.link && h('small', {}, ' ↗')),
    h('small.file-size', {}, entry.dir ? '' : size(entry.size)),
    h('small.file-date', {}, date.format(entry.modified)))));
  }

  #renderActions() {
    const picked = [...this.selected];
    const ready = Boolean(this.listing);
    this.actionsEl.replaceChildren(...(picked.length ? [
      h('span', {}, t('files.selected', { count: picked.length })),
      h('span.spacer'),
      iconButton('download', t('files.download'), () => this.#download(picked)),
      picked.length === 1 && iconButton('edit', t('files.rename'), () => this.#rename(picked[0])),
      iconButton('trash', t('common.delete'), () => this.#remove(picked)),
    ] : [
      h('button', { type: 'button', disabled: !ready, onclick: () => this.#choose(false) }, icon('upload'), t('files.upload')),
      h('button', { type: 'button', disabled: !ready, onclick: () => this.#choose(true) }, t('files.folder')),
    ]).filter(Boolean));
  }

  async #choose(folders) {
    this.#upload(await attempt(() => window.api.chooseFiles(folders)) ?? []);
  }

  /** Files dropped on a terminal: suggest the folder its shell is in, and let the user confirm. */
  async dropOn(pane, paths) {
    if (!paths.length) return;
    if (pane.status !== 'ready') return toast(t('drop.notConnected'), true);
    const found = await window.api.folder(pane.id).catch(() => null) ?? pane.reportedFolder;
    const names = paths.map(fileName);
    const listing = await openDialog({
      title: t('drop.title', { host: pane.host.label }),
      confirm: t('files.uploadNow'),
      body: [
        h('ul.names', {}, names.slice(0, 6).map((name) => h('li', {}, name)), names.length > 6 && h('li', {}, t('drop.more', { count: names.length - 6 }))),
        field(t('drop.folder'), h('input', { name: 'folder', value: found ?? this.folders.get(pane) ?? '~', spellcheck: false, required: true }),
          found ? t('drop.found') : t('drop.guess')),
      ],
      // SFTP knows no "~": relative paths start at the home folder.
      submit: (form) => window.api.list(pane.id, form.elements.folder.value.trim().replace(/^~(\/|$)/, '') || '.'),
    });
    if (!listing) return;
    this.folders.set(pane, listing.path);
    await this.#upload(paths, pane, listing, () => this.onUpload(pane));
  }

  async #upload(paths, pane = this.pane, listing = this.listing, onStart = () => {}) {
    if (!paths.length || !listing) return;
    const names = new Set(listing.entries.map((e) => e.name));
    const clash = paths.map(fileName).filter((n) => names.has(n));
    if (clash.length && !(await confirmDialog(t('files.exists'), t('files.overwriteText', { names: clash.join(', ') }), t('files.overwrite')))) return;
    onStart();
    await attempt(() => window.api.upload(pane.id, paths, listing.path));
    this.#refresh(pane, listing.path);
  }

  #download(entries) {
    const { pane } = this;
    attempt(() => window.api.download(pane.id, entries.map(({ name, path, dir }) => ({ name, path, dir }))));
  }

  /** Changes the server, then reloads if that folder is still the one on screen. */
  async #change(action) {
    const { pane, listing } = this;
    await attempt(() => action(pane.id, listing.path));
    this.#refresh(pane, listing.path);
  }

  #refresh(pane, dir) {
    if (this.pane === pane && this.listing?.path === dir) this.go(dir);
  }

  async #mkdir() {
    const name = await askName(t('files.newFolder'), '', t('files.create'));
    if (name) this.#change((id, dir) => window.api.mkdir(id, dir, name));
  }

  async #rename(entry) {
    const name = await askName(t('files.rename'), entry.name, t('files.rename'));
    if (name) this.#change((id) => window.api.rename(id, entry.path, name));
  }

  async #remove(entries) {
    const what = entries.length === 1 ? `"${entries[0].name}"` : t('files.items', { count: entries.length });
    const text = entries.some((e) => e.dir && !e.link) ? t('files.deleteAllText', { what }) : t('files.deleteText', { what });
    if (await confirmDialog(t('files.deleteTitle'), text, t('common.delete'))) {
      this.#change((id) => window.api.remove(id, entries.map((e) => e.path)));
    }
  }

  #dismiss(id) {
    this.transfers.get(id)?.el.remove();
    this.transfers.delete(id);
  }

  #onTransfer(job) {
    let row = this.transfers.get(job.id);
    if (!row) {
      row = { bar: h('progress', { max: 1 }), text: h('small'), button: h('span') };
      row.el = h('div.job', {}, icon(job.direction), h('span.job-name', { title: job.name }, job.name), row.text, row.button, row.bar);
      this.transfers.set(job.id, row);
      this.jobs.prepend(row.el);
    }
    row.job = job;
    const share = job.total ? job.done / job.total : 0;
    row.bar.value = job.state === 'done' ? 1 : share;
    row.el.dataset.state = job.state;
    row.text.textContent = {
      active: t('files.progress', { percent: Math.floor(share * 100), size: size(job.total) }),
      done: t('files.done', { size: size(job.total) }),
      cancelled: t('files.cancelled'),
      failed: t('files.failed', { error: job.error }),
    }[job.state];
    row.text.title = row.text.textContent;
    // Finished rows make way for the files; failures stay until they have been seen.
    if (job.state === 'done' || job.state === 'cancelled') setTimeout(() => this.#dismiss(job.id), 5000);
    const label = job.state === 'active' ? t('common.cancel') : t('files.dismiss');
    if (row.button.title === label) return; // Replacing it on every update would swallow clicks.
    const button = iconButton('close', label, () => {
      if (row.job.state === 'active') return window.api.cancelTransfer(job.id);
      return this.#dismiss(job.id);
    });
    row.button.replaceWith(button);
    row.button = button;
  }
}
