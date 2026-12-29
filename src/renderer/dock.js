import { divider } from './ui.js';

// Side by side needs more room, so each layout keeps its own width.
const DEFAULTS = { sideBySide: false, width: 380, sideWidth: 640, split: 0.5 };
const limit = (value, low, high) => Math.min(high, Math.max(low, value));

/** The area on the right: files and task, stacked or side by side. Either can be open alone. Sizes are remembered. */
export class Dock {
  constructor(el, files, task, onChange) {
    Object.assign(this, { el, files, task, onChange });
    this.sizes = { ...DEFAULTS };
    try {
      Object.assign(this.sizes, JSON.parse(localStorage.getItem('dock')));
    } catch { /* Unreadable: use the defaults. */ }
    this.edge = divider('row', {
      onDrag: (e) => this.#setWidth(this.el.getBoundingClientRect().right - e.clientX),
      onNudge: (by) => this.#setWidth(this.el.offsetWidth - by * 400),
      onReset: () => this.#setWidth(DEFAULTS[this.#widthName()]),
    });
    this.edge.classList.add('dock-edge');
    const splitOptions = {
      onDrag: (e) => {
        const box = this.el.getBoundingClientRect();
        this.#resize({ split: this.sizes.sideBySide ? (e.clientX - box.left) / box.width : (e.clientY - box.top) / box.height });
      },
      onNudge: (by) => this.#resize({ split: this.sizes.split + by }),
      onReset: () => this.#resize({ split: DEFAULTS.split }),
    };
    this.lines = { column: divider('column', splitOptions), row: divider('row', splitOptions) };
    el.prepend(this.edge);
    files.after(this.lines.column, this.lines.row);
    const observer = new MutationObserver(() => this.#update());
    for (const panel of [files, task]) observer.observe(panel, { attributeFilter: ['hidden'] });
    this.#update();
  }

  get both() {
    return !this.files.hidden && !this.task.hidden;
  }

  get sideBySide() {
    return this.sizes.sideBySide;
  }

  toggleLayout() {
    this.sizes.sideBySide = !this.sizes.sideBySide;
    this.#update();
  }

  #widthName() {
    return this.both && this.sizes.sideBySide ? 'sideWidth' : 'width';
  }

  #setWidth(width) {
    this.#resize({ [this.#widthName()]: limit(width, 280, Math.max(280, window.innerWidth - 256 - 320)) });
  }

  #resize(change) {
    Object.assign(this.sizes, change);
    this.sizes.split = limit(this.sizes.split, 0.15, 0.85);
    this.el.style.setProperty('--dock-width', `${this.sizes[this.#widthName()]}px`);
    // Alone, a panel fills the dock: flex-grow below 1 would leave the rest empty.
    this.files.style.flexGrow = this.both ? this.sizes.split : 1;
    this.task.style.flexGrow = this.both ? 1 - this.sizes.split : 1;
    localStorage.setItem('dock', JSON.stringify(this.sizes));
  }

  #update() {
    const side = this.sizes.sideBySide;
    this.el.hidden = this.files.hidden && this.task.hidden;
    this.el.classList.toggle('side-by-side', side);
    this.lines.row.hidden = !this.both || !side;
    this.lines.column.hidden = !this.both || side;
    this.#resize({});
    this.onChange(this);
  }
}
