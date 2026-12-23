import { t } from '../i18n.js';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { h, iconButton, attempt } from './ui.js';

const THEME = {
  background: '#12161c', foreground: '#d5dbe3', cursor: '#d5dbe3', cursorAccent: '#12161c', selectionBackground: '#3a4a5e',
  black: '#2a313b', red: '#ec7a74', green: '#8bc48a', yellow: '#dfb766', blue: '#7fb0e6', magenta: '#c39be0', cyan: '#74c3c4', white: '#c3cad3',
  brightBlack: '#6f7b8a', brightRed: '#ff9790', brightGreen: '#a6dba4', brightYellow: '#f2cf86', brightBlue: '#a0c8f5', brightMagenta: '#d8b7f0', brightCyan: '#95dbdc', brightWhite: '#f4f6f8',
};

const statusText = (status) => ({ connecting: t('pane.connecting'), ready: t('pane.ready'), closed: t('pane.closed') }[status]);

export class Pane {
  /** actions: focus, split, files, drop, close, status, shortcut — each called with this pane. */
  constructor(host, actions) {
    this.id = crypto.randomUUID();
    this.host = host;
    this.actions = actions;
    this.status = 'connecting';
    this.term = new Terminal({
      fontFamily: '"Cascadia Mono", Consolas, "Leelawadee UI", monospace',
      fontSize: 14,
      lineHeight: 1.15,
      scrollback: 10_000,
      cursorBlink: true,
      theme: THEME,
    });
    this.fit = new FitAddon();
    this.term.loadAddon(this.fit);
    this.term.loadAddon(new WebLinksAddon((e, url) => window.api.openLink(url)));

    this.screen = h('div.screen', { oncontextmenu: (e) => this.#rightClick(e) });
    this.dot = h('span.status-dot');
    this.bar = h('div.pane-bar');
    this.el = h('section.pane', { 'data-color': host.color, ariaLabel: host.label }, this.bar, this.screen);
    this.relabel();
    this.el.addEventListener('focusin', () => actions.focus(this));
    this.el.addEventListener('mousedown', () => actions.focus(this));
    this.#acceptDrops();
    // Some shells announce their folder themselves (OSC 7).
    this.term.parser.registerOscHandler(7, (data) => {
      try {
        const url = new URL(data);
        if (url.protocol === 'file:') this.reportedFolder = decodeURIComponent(url.pathname);
      } catch { /* Not an address: ignore it. */ }
      return true;
    });
    this.#setStatus('connecting');

    this.term.onData((data) => this.#input(data));
    this.term.onResize(({ cols, rows }) => window.api.resize(this.id, cols, rows));
    this.term.attachCustomKeyEventHandler((e) => this.#key(e));
    this.observer = new ResizeObserver(() => {
      cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(() => this.#refit());
    });
  }

  /** Writes all text again, for a new language. */
  relabel() {
    const { host, actions } = this;
    this.dot.title = statusText(this.status);
    this.bar.replaceChildren(
      this.dot,
      h('span.pane-name', {}, host.label),
      h('span.pane-address', {}, `${host.username}@${host.address}`),
      h('span.spacer'),
      iconButton('folder', t('pane.files'), () => actions.files(this)),
      iconButton('right', t('pane.right'), () => actions.split(this, 'row')),
      iconButton('down', t('pane.down'), () => actions.split(this, 'column')),
      iconButton('close', t('pane.close'), () => actions.close(this)));
  }

  /** Call once this.el is in the page. */
  start(shareWith) {
    this.term.open(this.screen);
    this.#refit();
    this.observer.observe(this.screen);
    this.connect(shareWith);
  }

  async connect(shareWith) {
    this.reportedFolder = undefined;
    this.#setStatus('connecting');
    this.#note(t('pane.connectingTo', { address: this.host.address }));
    try {
      await window.api.open({ paneId: this.id, hostId: this.host.id, cols: this.term.cols, rows: this.term.rows, shareWith });
      // The window may have been resized while the user answered a question.
      window.api.resize(this.id, this.term.cols, this.term.rows);
    } catch (err) {
      this.onClosed(err.message);
    }
  }

  onReady() {
    this.#setStatus('ready');
  }

  onData(bytes) {
    this.term.write(bytes, () => window.api.drawn(this.id, bytes.length));
  }

  onClosed(reason) {
    if (this.disposed) return;
    // Leave full-screen apps and mouse modes that the server never got to switch off.
    this.term.write('\x1b[?1049l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?25h\x1b[0m');
    this.#note(reason, true);
    this.#note(t('pane.reconnect'));
    this.#setStatus('closed');
  }

  send(text, run) {
    if (this.status !== 'ready') return false;
    if (run) window.api.write(this.id, `${text.replace(/\n/g, '\r')}\r`);
    else this.term.paste(text);
    this.term.focus();
    return true;
  }

  dispose() {
    this.disposed = true;
    this.observer.disconnect();
    cancelAnimationFrame(this.frame);
    window.api.close(this.id);
    this.term.dispose();
    this.el.remove();
  }

  #acceptDrops() {
    const hasFiles = (e) => e.dataTransfer.types.includes('Files');
    // Capture: the terminal's own text box would otherwise take the drop.
    const on = (type, fn) => this.el.addEventListener(type, (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      fn(e);
    }, true);
    const leave = () => this.dropHint.remove();
    this.dropHint = h('div.drop-hint');
    on('dragenter', () => {
      this.dropHint.textContent = this.status === 'ready' ? t('drop.hint', { host: this.host.label }) : t('drop.notConnected');
      this.el.append(this.dropHint);
    });
    on('dragover', (e) => { e.dataTransfer.dropEffect = this.status === 'ready' ? 'copy' : 'none'; });
    on('dragleave', (e) => { if (!this.el.contains(e.relatedTarget)) leave(); });
    on('drop', (e) => {
      leave();
      this.actions.drop(this, [...e.dataTransfer.files].map((f) => window.api.pathOf(f)).filter(Boolean));
    });
  }

  #refit() {
    if (!this.disposed && this.screen.offsetWidth > 40 && this.screen.offsetHeight > 20) this.fit.fit();
  }

  #note(text, isProblem = false) {
    // Messages can quote the server: strip anything the terminal would act on.
    const clean = text.replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ');
    this.term.write(`\r\n\x1b[${isProblem ? 33 : 90}m${clean}\x1b[0m\r\n`);
  }

  #setStatus(status) {
    this.status = status;
    this.dot.dataset.status = status;
    this.dot.title = statusText(status);
    this.actions.status(this);
  }

  #input(data) {
    if (this.status === 'ready') window.api.write(this.id, data);
    else if (this.status === 'closed' && data === '\r') this.connect();
  }

  #copy() {
    window.api.copy(this.term.getSelection());
    this.term.clearSelection();
  }

  async #paste() {
    const text = await attempt(() => window.api.paste());
    if (text && this.status === 'ready') this.term.paste(text);
  }

  #rightClick(e) {
    e.preventDefault();
    if (this.term.hasSelection()) this.#copy();
    else this.#paste();
  }

  #key(e) {
    if (e.type !== 'keydown' || !e.ctrlKey || e.altKey) return true;
    if (e.code === 'KeyC' && this.term.hasSelection()) this.#copy();
    else if (e.code === 'KeyV' && e.shiftKey) this.#paste();
    else if (e.code === 'KeyC' && e.shiftKey) { /* Nothing selected: do not send Ctrl+C by accident. */ }
    else return !this.actions.isShortcut(e); // Handled at window level.
    e.preventDefault();
    return false;
  }
}
