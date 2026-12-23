import { t } from '../i18n.js';
import { h, field, iconButton, openDialog, confirmDialog, attempt } from './ui.js';

export function taskDialog(task, snippets, onChange) {
  const list = h('ol.steps-edit');
  const move = (row, by) => {
    const other = by < 0 ? row.previousElementSibling : row.nextElementSibling;
    if (other) (by < 0 ? other : row).before(by < 0 ? row : other);
  };
  const addStep = (step = {}) => {
    const row = h('li', {},
      h('div.step-head', {},
        h('input', { 'data-step': 'title', value: step.title ?? '', placeholder: t('task.stepTitleHint'), ariaLabel: t('task.stepTitle') }),
        iconButton('up', t('task.up'), () => move(row, -1)),
        iconButton('downArrow', t('task.down'), () => move(row, 1)),
        iconButton('trash', t('task.removeStep'), () => row.remove())),
      h('textarea.plain', { 'data-step': 'note', value: step.note ?? '', rows: 2, placeholder: t('task.noteHint'), ariaLabel: t('task.note') }),
      h('textarea', { 'data-step': 'command', value: step.command ?? '', rows: 2, spellcheck: false, placeholder: t('task.commandHint'), ariaLabel: t('snippet.command') }));
    list.append(row);
    return row;
  };
  for (const step of task?.steps ?? [{}]) addStep(step);

  const fromSnippet = h('select', {
    ariaLabel: t('task.addFromSnippet'),
    onchange: () => {
      const s = snippets.find((x) => x.id === fromSnippet.value);
      fromSnippet.value = '';
      if (s) addStep({ title: s.name, command: s.command }).querySelector('[data-step=note]').focus();
    },
  }, h('option', { value: '' }, t('task.fromSnippet')), snippets.map((s) => h('option', { value: s.id }, s.name)));

  return openDialog({
    title: task ? t('task.edit') : t('task.add'),
    confirm: t('common.save'),
    wide: true,
    guard: true,
    body: [
      field(t('task.name'), h('input', { name: 'title', value: task?.name ?? '', placeholder: t('task.nameExample') })),
      field(t('task.overview'), h('textarea.plain', { name: 'description', value: task?.description ?? '', rows: 2, placeholder: t('task.overviewHint') })),
      h('div.stack', {}, h('span.label', {}, t('task.steps')), list,
        h('div.step-add', {}, h('button', { type: 'button', onclick: () => addStep().querySelector('input').focus() }, t('task.addStep')), snippets.length > 0 && fromSnippet)),
    ],
    extra: task && ((done) => h('button.quiet-danger', {
      type: 'button',
      onclick: async () => {
        done(null);
        if (await confirmDialog(t('task.delete'), t('task.deleteText', { name: task.name }), t('task.delete'))) {
          await attempt(async () => onChange((await window.api.deleteTask(task.id)).data));
        }
      },
    }, t('common.delete'))),
    submit: async (form) => {
      const steps = [...list.children].map((row) => Object.fromEntries(
        [...row.querySelectorAll('[data-step]')].map((el) => [el.dataset.step, el.value])));
      const { data } = await window.api.saveTask({
        id: task?.id, name: form.elements.title.value, description: form.elements.description.value, steps,
      });
      onChange(data);
      return true;
    },
  });
}

/** Walks through one task. Ticks last until the app closes. */
export class TaskPanel {
  constructor(el, { onSend, onEdit, onExport }) {
    Object.assign(this, { el, onSend, onEdit, onExport });
    this.task = null;
    this.ticks = new Map();
  }

  open(task) {
    this.task = task;
    this.el.hidden = false;
    this.render();
    this.el.querySelector('.task-body').scrollTop = 0;
  }

  /** Keeps the task, so it can be shown again where it was left. */
  close() {
    this.el.hidden = true;
  }

  setData({ tasks }) {
    if (!this.task) return;
    const fresh = tasks.find((task) => task.id === this.task.id);
    if (!fresh) {
      this.task = null;
      return this.close();
    }
    // An edited task may have different steps under the same numbers.
    if (JSON.stringify(fresh.steps) !== JSON.stringify(this.task.steps)) this.ticks.delete(fresh.id);
    this.task = fresh;
    this.render();
  }

  render() {
    const { task } = this;
    const done = this.ticks.get(task.id) ?? new Set();
    this.ticks.set(task.id, done);
    const count = h('small');
    const progress = h('progress', { max: task.steps.length, ariaLabel: t('task.progress') });
    const rows = task.steps.map((step, i) => {
      const box = h('input', {
        type: 'checkbox', checked: done.has(i),
        onchange: () => { if (box.checked) done.add(i); else done.delete(i); update(); },
      });
      return h('li.step', {},
        h('label', {}, box, h('span.step-number', {}, `${i + 1}`), h('strong', {}, step.title || t('task.runCommand'))),
        step.note && h('p', {}, step.note),
        step.command && h('pre', {}, step.command),
        step.command && h('div.step-actions', {},
          h('button', { type: 'button', onclick: () => this.onSend(step.command, true) }, t('common.run')),
          h('button', { type: 'button', title: t('task.typeHint'), onclick: () => this.onSend(step.command, false) }, t('task.type')),
          h('button', { type: 'button', onclick: () => window.api.copy(step.command) }, t('common.copy'))));
    });
    const update = () => {
      const next = task.steps.findIndex((s, i) => !done.has(i));
      rows.forEach((row, i) => { row.classList.toggle('done', done.has(i)); row.classList.toggle('next', i === next); });
      count.textContent = t('task.doneCount', { done: done.size, total: task.steps.length });
      progress.value = done.size;
      reset.disabled = done.size === 0;
    };
    const reset = h('button', { type: 'button', onclick: () => { done.clear(); this.render(); } }, t('task.restart'));
    this.el.replaceChildren(
      h('div.files-head', {}, h('strong', {}, task.name), h('span.spacer'),
        iconButton('share', t('task.export'), () => this.onExport(task)),
        iconButton('edit', t('task.edit'), () => this.onEdit(task)),
        iconButton('close', t('task.close'), () => this.close())),
      h('div.task-progress', {}, count, h('span.spacer'), reset, progress),
      h('div.task-body', {}, task.description && h('p', {}, task.description), h('ol', {}, rows)));
    update();
  }
}
