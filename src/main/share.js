const { t, getLanguage } = require('../i18n');

const FORMAT = 'stepshell-share';
const OLD_FORMAT = 'sshterminal-share'; // Files exported before the app was renamed.
const formatName = (format) => ({ json: 'StepShell', html: t('share.html'), md: 'Markdown' }[format]);

const pick = ({ name, command, run }) => ({ name, command, run });
const pickTask = ({ name, description, steps }) => ({
  name, description, steps: steps.map(({ title, note, command }) => ({ title, note, command })),
});

function toJson({ tasks, snippets }) {
  return `${JSON.stringify({ format: FORMAT, version: 1, tasks: tasks.map(pickTask), snippets: snippets.map(pick) }, null, 2)}\n`;
}

/** Reads a shared file. Contents are checked again by the store when saved. */
function parseShare(text) {
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    data = null;
  }
  if (data?.format !== FORMAT && data?.format !== OLD_FORMAT) throw new Error(t('share.wrongFile'));
  if (data.version !== 1) throw new Error(t('share.tooNew'));
  const list = (value) => (Array.isArray(value) ? value.filter((x) => x && typeof x === 'object') : []);
  return {
    tasks: list(data.tasks).map((t) => ({ ...t, steps: list(t.steps) })).map(pickTask),
    snippets: list(data.snippets).map(pick),
  };
}

// --- Markdown ---

const mdText = (s) => s.replace(/[\\`*_[\]<>#|]/g, '\\$&');
function mdCode(command, indent = '') {
  const longest = Math.max(2, ...(command.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  return [`${fence}sh`, ...command.split('\n'), fence].map((line) => indent + line).join('\n');
}
const mdLines = (s, indent = '') => s.split('\n').map((line) => (line ? indent + mdText(line) : '')).join('  \n');

function toMarkdown({ tasks, snippets }) {
  const parts = [];
  for (const task of tasks) {
    parts.push(`# ${mdText(task.name)}`);
    if (task.description) parts.push(mdLines(task.description));
    task.steps.forEach((step, i) => {
      const number = `${i + 1}. `;
      const indent = ' '.repeat(number.length);
      parts.push(`${number}**${mdText(step.title || t('task.runCommand'))}**`);
      if (step.note) parts.push(mdLines(step.note, indent));
      if (step.command) parts.push(mdCode(step.command, indent));
    });
  }
  if (snippets.length) parts.push(`# ${t('share.snippetsHeading')}`);
  for (const s of snippets) parts.push(`## ${mdText(s.name)}`, mdCode(s.command));
  return `${parts.join('\n\n')}\n`;
}

// --- One self-contained page: opens in any browser, can be printed ---

const esc = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const htmlCode = (command) => `<div class="code"><pre>${esc(command)}</pre><button type="button">${esc(t('common.copy'))}</button></div>`;

function toHtml({ tasks, snippets }) {
  const title = [...tasks, ...snippets].length === 1 ? [...tasks, ...snippets][0].name : t('share.guide');
  const taskHtml = tasks.map((task) => `<section><h1>${esc(task.name)}</h1>
${task.description ? `<p class="text">${esc(task.description)}</p>` : ''}
<ol>${task.steps.map((step) => `<li><label><input type="checkbox"><strong>${esc(step.title || t('task.runCommand'))}</strong></label>
${step.note ? `<p class="text">${esc(step.note)}</p>` : ''}${step.command ? htmlCode(step.command) : ''}</li>`).join('\n')}</ol></section>`);
  const snippetHtml = snippets.length
    ? [`<section><h1>${esc(t('share.snippetsHeading'))}</h1>${snippets.map((s) => `<h2>${esc(s.name)}</h2>${htmlCode(s.command)}`).join('\n')}</section>`] : [];
  return `<!DOCTYPE html>
<html lang="${getLanguage()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${esc(title)}</title>
<style>
body{font:16px/1.65 "Segoe UI","Leelawadee UI",Thonburi,sans-serif;color:#1c232b;background:#fff;max-width:760px;margin:0 auto;padding:32px 20px}
section+section{margin-top:56px}h1{font-size:28px;line-height:1.3;margin:0 0 8px}h2{font-size:17px;margin:24px 0 6px}
.text{white-space:pre-wrap;overflow-wrap:anywhere;margin:4px 0 8px;color:#4a5663}
ol{padding-left:32px;margin:24px 0 0}li{margin:0 0 24px;padding-left:4px}li::marker{font-weight:600;color:#2766a8}
label{cursor:pointer}label input{width:16px;height:16px;margin:0 8px 0 0;vertical-align:-2px}label:has(:checked) strong{color:#6a7683;text-decoration:line-through}
.code{display:flex;align-items:flex-start;gap:8px;background:#f0f3f6;border-radius:6px;padding:10px 12px;margin-top:8px}
pre{flex:1;min-width:0;margin:0;font:14px/1.6 "Cascadia Mono",Consolas,Menlo,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
button{font:13px inherit;font-family:inherit;padding:3px 10px;background:#fff;border:1px solid #b9c3cd;border-radius:5px;cursor:pointer}
@media print{button{display:none}body{padding:0}.code,h1,h2{break-inside:avoid;break-after:avoid}.code{border:1px solid #b9c3cd}}
</style></head><body>
${[...taskHtml, ...snippetHtml].join('\n')}
<script>
document.addEventListener('click', async (e) => {
  if (e.target.tagName !== 'BUTTON') return;
  const pre = e.target.previousElementSibling;
  try { await navigator.clipboard.writeText(pre.textContent); }
  catch { getSelection().selectAllChildren(pre); document.execCommand('copy'); }
  e.target.textContent = ${JSON.stringify(t('share.copied'))};
  setTimeout(() => { e.target.textContent = ${JSON.stringify(t('common.copy'))}; }, 1500);
});
</script></body></html>
`;
}

const WRITERS = { json: toJson, html: toHtml, md: toMarkdown };

module.exports = { formatName, WRITERS, parseShare };
