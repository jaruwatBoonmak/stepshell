import { t } from '../i18n.js';
import { h, openDialog, attempt, toast } from './ui.js';

const formats = () => [
  ['html', t('share.htmlName'), t('share.htmlHint')],
  ['md', 'Markdown (.md)', t('share.mdHint')],
  ['json', 'StepShell (.json)', t('share.jsonHint')],
];

// Common ways a password or token ends up inside a command. A hint only: it cannot catch everything.
const SECRET = /(pass(word|wd)?|pwd|secret|token|api[-_]?key)["']?\s*[=:]\s*["']?[^\s"'$<{]|--(password|token|secret)\s+[^\s$<{-]|\bmysql\w*\b.*\s-p[^\s$]|:\/\/[^\s/:@]+:[^\s/@$]+@|authorization:\s*(bearer|basic)\s+[^\s$<{]|BEGIN [A-Z ]*PRIVATE KEY|\bsshpass\s+-p/i;
const commandsOf = (item) => (item.steps ? item.steps.flatMap((s) => [s.command, s.note]) : [item.command]);
const looksSecret = (item) => commandsOf(item).some((c) => SECRET.test(c));

function group(title, name, items, isChecked) {
  if (!items.length) return null;
  return h('fieldset.pick', {}, h('legend', {}, title), items.map((item) => h('label.check', {},
    h('input', { type: 'checkbox', name, value: item.id, checked: isChecked(item) }),
    h('span', {}, item.name),
    looksSecret(item) && h('small.warn', {}, t('share.mayHaveSecret')))));
}

export function exportDialog(data, isChecked) {
  if (!data.tasks.length && !data.snippets.length) {
    toast(t('share.nothing'), true);
    return null;
  }
  return openDialog({
    title: 'Export',
    confirm: t('share.chooseWhere'),
    body: [
      group(t('side.tasks'), 'task', data.tasks, isChecked),
      group('Snippets', 'snippet', data.snippets, isChecked),
      h('fieldset.pick', {}, h('legend', {}, t('share.format')), formats().map(([value, name, detail], i) => h('label.check', {},
        h('input', { type: 'radio', name: 'format', value, checked: i === 0 }), h('span', {}, name, h('small', {}, detail))))),
      h('p', {}, t('share.warning')),
    ],
    submit: async (form) => {
      const ids = (name) => [...form.querySelectorAll(`[name=${name}]:checked`)].map((el) => el.value);
      const choice = { taskIds: ids('task'), snippetIds: ids('snippet'), format: form.elements.format.value };
      if (!choice.taskIds.length && !choice.snippetIds.length) throw new Error(t('share.pickOne'));
      const file = await window.api.exportShare(choice);
      if (!file) throw new Error(t('share.notSaved'));
      toast(t('share.savedAt', { path: file }));
      return true;
    },
  });
}

export async function importDialog(onChange) {
  const items = await attempt(() => window.api.readShare());
  if (!items) return;
  const preview = (item) => h('details', {}, h('summary', {}, item.name),
    h('pre', {}, item.steps ? item.steps.map((s, i) => `${i + 1}. ${s.title}\n${s.command}`).join('\n\n') : item.command));
  await openDialog({
    title: 'Import',
    confirm: 'Import',
    body: [
      h('p', {}, t('share.importHint')),
      items.tasks.length > 0 && h('div.preview', {}, h('h3', {}, t('share.taskCount', { count: items.tasks.length })), items.tasks.map(preview)),
      items.snippets.length > 0 && h('div.preview', {}, h('h3', {}, t('share.snippetCount', { count: items.snippets.length })), items.snippets.map(preview)),
    ],
    submit: async () => {
      const { result, data } = await window.api.importShare(items);
      onChange(data);
      toast([t('share.imported', { count: result.added }), result.skipped && t('share.skipped', { count: result.skipped })].filter(Boolean).join(' · '));
      return true;
    },
  });
}
