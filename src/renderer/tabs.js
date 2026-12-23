import { t } from '../i18n.js';
import { h, icon, iconButton, divider } from './ui.js';
import { Pane } from './pane.js';

/** Each tab holds a tree: a leaf is a Pane, a split is { dir, a, b, ratio }. */
export class Tabs {
  constructor({ bar, workspace, onFocus, onFiles, onDrop, onNew, isShortcut, empty, extra }) {
    Object.assign(this, { bar, workspace, onFocus, onFiles, onDrop, onNew, isShortcut, empty, extra });
    this.tabs = [];
    this.active = null;
    this.panes = new Map();
    this.render();
  }

  get pane() {
    return this.active?.focused ?? null;
  }

  #newPane(host) {
    const pane = new Pane(host, {
      focus: (p) => this.focus(p),
      split: (p, dir) => this.split(p, dir),
      files: (p) => { this.focus(p); this.onFiles(p); },
      drop: (p, paths) => { this.focus(p); this.onDrop(p, paths); },
      close: (p) => this.closePane(p),
      status: (p) => { if (this.panes.has(p.id)) { this.render(); if (p === this.pane) this.onFocus(p); } },
      isShortcut: this.isShortcut,
    });
    this.panes.set(pane.id, pane);
    return pane;
  }

  openTab(host) {
    const pane = this.#newPane(host);
    const tab = { root: pane, focused: pane, el: h('div.tab-content') };
    this.tabs.push(tab);
    this.workspace.append(tab.el);
    this.active = tab;
    this.#layout(tab);
    this.render();
    pane.start();
    this.focus(pane, true);
  }

  split(pane, dir, host = pane.host) {
    const tab = this.#tabOf(pane);
    const added = this.#newPane(host);
    const node = { dir, a: pane, b: added, ratio: 0.5 };
    this.#replace(tab, pane, node);
    this.#layout(tab);
    added.start(host.id === pane.host.id ? pane.id : undefined);
    this.focus(added, true);
  }

  closePane(pane) {
    const tab = this.#tabOf(pane);
    if (!tab) return;
    this.panes.delete(pane.id);
    pane.dispose();
    if (tab.root === pane) {
      const i = this.tabs.indexOf(tab);
      this.tabs.splice(i, 1);
      tab.el.remove();
      if (this.active === tab) this.active = this.tabs[i] ?? this.tabs[i - 1] ?? null;
    } else {
      const parent = this.#find(tab.root, (n) => n.a === pane || n.b === pane);
      const sibling = parent.a === pane ? parent.b : parent.a;
      this.#replace(tab, parent, sibling);
      if (tab.focused === pane) tab.focused = this.#leaves(sibling)[0];
      this.#layout(tab);
    }
    this.render();
    if (this.pane) this.focus(this.pane, true);
    else this.onFocus(null);
  }

  closeTab(tab) {
    for (const pane of this.#leaves(tab.root)) this.closePane(pane);
  }

  select(tab) {
    this.active = tab;
    this.render();
    this.focus(tab.focused, true);
  }

  /** Brings a pane to the front, whichever tab it is in. */
  reveal(pane) {
    const tab = this.#tabOf(pane);
    if (!tab) return;
    tab.focused = pane;
    this.select(tab);
  }

  step(by) {
    if (this.tabs.length < 2) return;
    const i = this.tabs.indexOf(this.active);
    this.select(this.tabs[(i + by + this.tabs.length) % this.tabs.length]);
  }

  focus(pane, moveCursor = false) {
    const tab = this.#tabOf(pane);
    if (!tab) return;
    const changed = tab.focused !== pane || moveCursor;
    tab.focused = pane;
    if (moveCursor) pane.term.focus();
    if (!changed) return;
    this.render();
    this.onFocus(this.pane);
  }

  #leaves(node) {
    return node instanceof Pane ? [node] : [...this.#leaves(node.a), ...this.#leaves(node.b)];
  }

  #find(node, test) {
    if (node instanceof Pane) return null;
    return test(node) ? node : this.#find(node.a, test) ?? this.#find(node.b, test);
  }

  #tabOf(pane) {
    return this.tabs.find((t) => this.#leaves(t.root).includes(pane));
  }

  #replace(tab, old, next) {
    if (tab.root === old) tab.root = next;
    else {
      const parent = this.#find(tab.root, (n) => n.a === old || n.b === old);
      parent[parent.a === old ? 'a' : 'b'] = next;
    }
  }

  #layout(tab) {
    const build = (node) => {
      if (node instanceof Pane) return node.el;
      const first = h('div.split-side', {}, build(node.a));
      const second = h('div.split-side', {}, build(node.b));
      const apply = () => {
        first.style.flexGrow = node.ratio;
        second.style.flexGrow = 1 - node.ratio;
      };
      const nudge = (to) => {
        node.ratio = Math.min(0.9, Math.max(0.1, to));
        apply();
      };
      const row = node.dir === 'row';
      const line = divider(node.dir, {
        onDrag: (e) => {
          const box = el.getBoundingClientRect();
          nudge(row ? (e.clientX - box.left) / box.width : (e.clientY - box.top) / box.height);
        },
        onNudge: (by) => nudge(node.ratio + by),
        onReset: () => nudge(0.5),
      });
      const el = h(`div.split.${node.dir}`, {}, first, line, second);
      apply();
      return el;
    };
    tab.el.replaceChildren(build(tab.root));
  }

  /** Writes all text again, for a new language. */
  relabel() {
    this.render();
    for (const pane of this.panes.values()) pane.relabel();
    for (const el of document.querySelectorAll('.divider')) el.ariaLabel = t('tabs.resize');
  }

  render() {
    this.bar.replaceChildren(
      h('div.tabs', { role: 'tablist' }, this.tabs.map((tab) => {
        const leaves = this.#leaves(tab.root);
        const { host, status } = tab.focused;
        const label = leaves.length > 1 ? `${host.label} +${leaves.length - 1}` : host.label;
        return h(tab === this.active ? 'div.tab.active' : 'div.tab', { 'data-color': host.color, onauxclick: (e) => { if (e.button === 1) this.closeTab(tab); } },
          h('button.tab-select', { type: 'button', role: 'tab', ariaSelected: String(tab === this.active), title: `${host.username}@${host.address}`, onclick: () => this.select(tab) },
            h('span.status-dot', { 'data-status': status }), h('span', {}, label)),
          iconButton('close', t('tabs.close', { name: host.label }), () => this.closeTab(tab)));
      })),
      h('button.icon-button.new-tab', { type: 'button', title: t('tabs.newHint'), ariaLabel: t('tabs.new'), onclick: this.onNew }, icon('plus')),
      h('span.spacer'), this.extra);
    this.bar.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    this.empty.hidden = this.tabs.length > 0;
    for (const tab of this.tabs) {
      tab.el.hidden = tab !== this.active;
      const leaves = this.#leaves(tab.root);
      for (const pane of leaves) pane.el.classList.toggle('focused', leaves.length > 1 && pane === tab.focused);
    }
  }
}
