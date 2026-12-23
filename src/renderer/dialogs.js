import { t } from '../i18n.js';
import { h, field, openDialog, confirmDialog, attempt } from './ui.js';

const colors = () => ({ slate: t('color.slate'), green: t('color.green'), blue: t('color.blue'), violet: t('color.violet'), amber: t('color.amber'), red: t('color.red') });

export function hostDialog(host, groups, onChange) {
  const edit = host ?? { port: 22, auth: 'password', color: 'slate' };
  const secret = (name, saved) => h('input', {
    type: 'password', name, autocomplete: 'off', placeholder: saved ? t('host.secretSaved') : t('host.secretBlank'),
  });
  const forget = (name, saved) => saved && h('label.check', {}, h('input', { type: 'checkbox', name: `forget-${name}` }), t('host.forget'));
  const keyPath = h('input', { name: 'keyPath', value: edit.keyPath ?? '', spellcheck: false });
  const sections = {
    password: h('div.stack', {}, field(t('host.password'), secret('password', edit.hasPassword)), forget('password', edit.hasPassword)),
    key: h('div.stack', {},
      field(t('host.keyFile'), h('div.joined', {}, keyPath, h('button', {
        type: 'button',
        onclick: async () => {
          const file = await attempt(() => window.api.chooseKey());
          if (file) keyPath.value = file;
        },
      }, t('host.browse')))),
      field(t('host.passphrase'), secret('passphrase', edit.hasPassphrase)),
      forget('passphrase', edit.hasPassphrase)),
    agent: h('p.note', {}, t('host.agentHint')),
  };
  const showSection = (auth) => {
    for (const [name, el] of Object.entries(sections)) el.hidden = name !== auth;
  };
  const auth = h('select', { name: 'auth', onchange: () => showSection(auth.value) },
    h('option', { value: 'password' }, t('host.password')),
    h('option', { value: 'key' }, 'Private key'),
    h('option', { value: 'agent' }, 'SSH agent'));
  auth.value = edit.auth;
  showSection(edit.auth);

  return openDialog({
    title: host ? t('host.edit') : t('host.add'),
    confirm: t('common.save'),
    body: [
      h('div.row', {},
        field(t('host.address'), h('input', { name: 'address', value: edit.address ?? '', placeholder: t('host.addressExample'), spellcheck: false, autofocus: true })),
        field(t('host.port'), h('input.port', { name: 'port', value: edit.port, inputMode: 'numeric' }))),
      field(t('host.username'), h('input', { name: 'username', value: edit.username ?? '', spellcheck: false, autocomplete: 'off' })),
      field(t('host.auth'), auth),
      ...Object.values(sections),
      h('hr'),
      h('div.row', {},
        field(t('host.label'), h('input', { name: 'label', value: edit.label ?? '', placeholder: t('host.labelHint') })),
        field(t('host.group'), h('input', { name: 'group', value: edit.group ?? '', list: 'groups' })),
        h('datalist', { id: 'groups' }, groups.map((g) => h('option', { value: g })))),
      h('fieldset.colors', {}, h('legend', {}, t('host.color')),
        Object.entries(colors()).map(([value, name]) => h('label', { title: name, 'data-color': value },
          h('input', { type: 'radio', name: 'color', value, checked: value === edit.color, ariaLabel: name })))),
    ],
    extra: host && ((done) => h('button.quiet-danger', {
      type: 'button',
      onclick: async () => {
        done(null);
        if (await confirmDialog(t('host.delete'), t('host.deleteText', { name: host.label }), t('host.delete'))) {
          await attempt(async () => onChange((await window.api.deleteHost(host.id)).data));
        }
      },
    }, t('common.delete'))),
    submit: async (form) => {
      const f = form.elements;
      const value = (name) => (f[`forget-${name}`]?.checked ? '' : f[name].value || undefined);
      const { data } = await window.api.saveHost({
        id: host?.id,
        address: f.address.value, port: f.port.value, username: f.username.value, auth: auth.value,
        keyPath: keyPath.value, label: f.label.value, group: f.group.value, color: f.color.value,
        password: value('password'), passphrase: value('passphrase'),
      });
      onChange(data);
      return true;
    },
  });
}

export function snippetDialog(snippet, onChange) {
  return openDialog({
    title: snippet ? t('snippet.edit') : t('snippet.add'),
    confirm: t('common.save'),
    body: [
      field(t('common.name'), h('input', { name: 'title', value: snippet?.name ?? '', placeholder: t('snippet.nameExample') })),
      field(t('snippet.command'), h('textarea', { name: 'command', value: snippet?.command ?? '', rows: 5, spellcheck: false, placeholder: 'df -h' })),
      h('label.check', {}, h('input', { type: 'checkbox', name: 'run', checked: snippet?.run ?? false }), t('snippet.runNow')),
    ],
    extra: snippet && ((done) => h('button.quiet-danger', {
      type: 'button',
      onclick: async () => {
        done(null);
        if (await confirmDialog(t('snippet.delete'), t('snippet.deleteText', { name: snippet.name }), t('snippet.delete'))) {
          await attempt(async () => onChange((await window.api.deleteSnippet(snippet.id)).data));
        }
      },
    }, t('common.delete'))),
    submit: async (form) => {
      const f = form.elements;
      const { data } = await window.api.saveSnippet({ id: snippet?.id, name: f.title.value, command: f.command.value, run: f.run.checked });
      onChange(data);
      return true;
    },
  });
}

// --- Questions the connection needs answered ---

const secretQuestion = (title, label, detail) => ({
  title,
  confirm: t('ask.connect'),
  body: [
    h('p', {}, detail),
    field(label, h('input', { type: 'password', name: 'secret', autocomplete: 'off', autofocus: true })),
    h('label.check', {}, h('input', { type: 'checkbox', name: 'remember' }), t('ask.remember')),
  ],
  submit: (form) => ({ value: form.elements.secret.value, remember: form.elements.remember.checked }),
});

const QUESTIONS = {
  password: (d) => secretQuestion(t('ask.password'), t('host.password'), t('ask.userAt', { user: d.username, host: d.host })),
  passphrase: (d) => secretQuestion(t('ask.passphrase'), 'Passphrase', t('ask.unlock', { path: d.keyPath })),
  questions: (d) => ({
    title: t('ask.more', { host: d.host }),
    confirm: t('ask.send'),
    body: [
      d.instructions && h('p', {}, d.instructions),
      ...d.prompts.map((p, i) => field(p.text, h('input', { type: p.echo ? 'text' : 'password', name: `answer-${i}`, autocomplete: 'off' }))),
    ],
    submit: (form) => d.prompts.map((p, i) => form.elements[`answer-${i}`].value),
  }),
  hostkey: (d) => (d.previous ? {
    title: t('hostkey.changed'),
    confirm: t('hostkey.trustNew'),
    danger: true,
    body: [
      h('p', {}, t('hostkey.changedText', { address: d.address })),
      h('dl', {}, h('dt', {}, t('hostkey.old')), h('dd', {}, d.previous), h('dt', {}, t('hostkey.new')), h('dd', {}, d.fingerprint)),
    ],
  } : {
    title: t('hostkey.first'),
    confirm: t('hostkey.trust'),
    body: [
      h('p', {}, t('hostkey.firstText', { address: d.address })),
      h('dl', {}, h('dt', {}, d.type), h('dd', {}, d.fingerprint)),
    ],
  }),
};

export function listenForQuestions() {
  const open = new Map();
  window.api.on('question', async ({ id, kind, details }) => {
    const abort = new AbortController();
    open.set(id, abort);
    const answer = await openDialog({ ...QUESTIONS[kind](details), signal: abort.signal });
    open.delete(id);
    window.api.answer(id, answer);
  });
  window.api.on('question-gone', (id) => open.get(id)?.abort());
}
