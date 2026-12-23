import { t } from '../i18n.js';
/** h('button.primary', { onclick }, 'text', child) */
export function h(spec, props = {}, ...children) {
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key in el && key !== 'list' && key !== 'form') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const PATHS = {
  plus: 'M8 3v10M3 8h10',
  close: 'M4 4l8 8M12 4l-8 8',
  right: 'M2.5 3h11v10h-11zM8 3v10',
  down: 'M2.5 3h11v10h-11zM2.5 8h11',
  folder: 'M2 4.5h4.2l1.4 1.7H14v6.3H2z',
  file: 'M4 2.5h5l3 3v8H4zM9 2.5v3h3',
  edit: 'M3 13l.6-2.8 7-7 2.2 2.2-7 7z',
  up: 'M8 13V4M4 7.5L8 3.5l4 4',
  downArrow: 'M8 3v9M4 8.5l4 4 4-4',
  share: 'M7 3H3v10h10V9M9.5 2.5h4v4M13.5 2.5L7.5 8.5',
  upload: 'M8 10.5V3M5 6l3-3 3 3M3 13h10',
  download: 'M8 3v7.5M5 7.5l3 3 3-3M3 13h10',
  globe: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM2 8h12M8 2c-4.4 4-4.4 8 0 12M8 2c4.4 4 4.4 8 0 12',
  task: 'M2.5 4l1 1 2-2M2.5 8.5l1 1 2-2M2.5 13l1 1 2-2M8 4h5.5M8 8.5h5.5M8 13h5.5',
  trash: 'M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5',
  refresh: 'M12.8 6.5A5 5 0 1 0 13 9M13 3v3.6H9.4',
  newfolder: 'M2 4.5h4.2l1.4 1.7H14v6.3H2zM8 7.7v3.2M6.4 9.3h3.2',
};

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}

export const iconButton = (name, label, onclick, extra = {}) =>
  h('button.icon-button', { type: 'button', title: label, ariaLabel: label, onclick, ...extra }, icon(name));

/** A draggable line. dir 'row' sits between things side by side. onNudge gets ±0.05 from the arrow keys. */
export function divider(dir, { onDrag, onNudge, onReset }) {
  const row = dir === 'row';
  const el = h(`div.divider.${dir}`, {
    role: 'separator', tabIndex: 0, ariaLabel: t('tabs.resize'), ariaOrientation: row ? 'vertical' : 'horizontal',
    onpointerdown: (e) => { e.preventDefault(); el.setPointerCapture(e.pointerId); },
    onpointermove: (e) => { if (el.hasPointerCapture(e.pointerId)) onDrag(e); },
    onkeydown: (e) => {
      const by = { ArrowLeft: -0.05, ArrowUp: -0.05, ArrowRight: 0.05, ArrowDown: 0.05 }[e.key];
      if (by) { e.preventDefault(); onNudge(by); }
    },
    ondblclick: onReset,
  });
  return el;
}

export function toast(message, isError = false) {
  const el = h(isError ? 'div.toast.error' : 'div.toast', {}, message);
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), isError ? 8000 : 4000);
}

/** Runs an action and shows its failure. Returns undefined when it failed. */
export async function attempt(action) {
  try {
    return await action();
  } catch (err) {
    toast(err.message, true);
    return undefined;
  }
}

let queue = Promise.resolve();

/**
 * One dialog at a time; later ones wait. `submit(formElement)` returns the result, or throws to
 * keep the dialog open with the message. Resolves to null when dismissed.
 */
export function openDialog({ title, body, confirm, danger = false, extra = null, submit = () => true, signal, wide = false, guard = false }) {
  const run = () => new Promise((resolve) => {
    if (signal?.aborted) return resolve(null);
    const before = document.activeElement;
    const problem = h('p.problem', { role: 'alert', hidden: true });
    let result = null;
    let edited = false;
    const done = (value) => {
      result = value;
      dialog.close();
    };
    const form = h('form', {
      oninput: () => { problem.hidden = true; edited = true; },
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          done(await submit(form));
        } catch (err) {
          problem.textContent = err.message;
          problem.hidden = false;
        }
      },
    },
    h('h2', {}, title),
    h('div.dialog-body', {}, body),
    h('div.dialog-actions', {},
      problem,
      extra && extra(done),
      h('span.spacer'),
      h('button', { type: 'button', onclick: () => done(null) }, t('common.cancel')),
      h(danger ? 'button.danger' : 'button.primary', { type: 'submit' }, confirm)));
    const dialog = h(wide ? 'dialog.wide' : 'dialog', { ariaLabel: title }, form);
    dialog.addEventListener('cancel', (e) => {
      if (!guard || !edited) return;
      e.preventDefault();
      edited = false;
      problem.textContent = t('common.unsaved');
      problem.hidden = false;
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      before?.focus?.();
      resolve(result);
    });
    signal?.addEventListener('abort', () => done(null), { once: true });
    document.body.append(dialog);
    dialog.showModal();
    (form.querySelector('[autofocus]') ?? form.querySelector('.dialog-body input, .dialog-body textarea'))?.focus();
  });
  const next = queue.then(run);
  queue = next.catch(() => {});
  return next;
}

export const field = (label, control, hint) =>
  h('label.field', {}, h('span', {}, label), control, hint && h('small', {}, hint));

export const confirmDialog = (title, message, confirm) =>
  openDialog({ title, body: [h('p', {}, message)], confirm, danger: true });

export const askName = (title, value, confirm) => openDialog({
  title,
  confirm,
  body: [field(t('common.name'), h('input', { name: 'name', value, required: true, spellcheck: false }))],
  submit: (form) => form.elements.name.value,
});
