// Makes the pictures in docs/ with invented data: npm run screenshots
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { startServer } = require('./server');

const docs = path.join(__dirname, '../docs');
const commands = {
  'df -h /': 'Filesystem      Size  Used Avail Use% Mounted on\n/dev/sda1        80G   31G   46G  41% /',
  'git log -1 --oneline': '4f2c9ab Fix invoice totals',
  'uptime': ' 18:04:11 up 42 days,  3:17,  1 user,  load average: 0.08, 0.03, 0.01',
};
const task = {
  name: 'Deploy the website',
  description: 'Every Friday after 18:00. If anything looks wrong, stop and call the infra team.',
  steps: [
    { title: 'Check free space', note: 'Avail should be more than 5G.', command: 'df -h /' },
    { title: 'Get the new version', note: 'You should see "Fast-forward".', command: 'cd /srv/web && git pull' },
    { title: 'Restart the service', note: 'The site is down for about 5 seconds.', command: 'sudo systemctl restart web' },
    { title: 'Tell the team it is live' },
  ],
};

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stepshell-docs-'));
  const root = path.join(dir, 'remote');
  for (const name of ['assets', 'config', 'logs']) fs.mkdirSync(path.join(root, name), { recursive: true });
  for (const [name, size] of [['app.js', 48213], ['index.html', 2140], ['package.json', 911], ['README.md', 3302]]) fs.writeFileSync(path.join(root, name), Buffer.alloc(size));
  const server = await startServer({ root, password: 'demo', commands, hostname: 'web-01' });
  fs.mkdirSync(path.join(dir, 'data'));
  fs.writeFileSync(path.join(dir, 'data', 'data.json'), JSON.stringify({ hosts: [], language: 'en' }));
  const app = await _electron.launch({ executablePath: require('electron'), args: [path.join(__dirname, '..')], env: { ...process.env, STEPSHELL_DATA: path.join(dir, 'data') } });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(6000);
    const { port } = server;
    // Shown without ports; only web-01 is ever opened.
    await page.evaluate(async ({ port: p, task: t }) => {
      const host = (label, group, color, address, realPort = 22) => window.api.saveHost({ label, group, color, address, port: realPort, username: 'deploy', auth: 'password', password: 'demo' });
      await host('web-01', 'Production', 'red', '127.0.0.1', p);
      await host('db-01', 'Production', 'red', 'db-01.example.com');
      await host('staging', 'Test', 'green', 'staging.example.com');
      await host('backup', 'Test', 'blue', 'backup.example.com');
      await window.api.saveTask(t);
      localStorage.setItem('dock', JSON.stringify({ width: 400, split: 0.42 }));
    }, { port, task });
    await page.reload();
    await page.locator('.item', { hasText: 'web-01' }).locator('.item-main').click();
    await page.locator('dialog .primary').click();
    await page.locator('.xterm-rows').filter({ hasText: 'deploy@web-01' }).waitFor();
    for (const command of Object.keys(commands)) {
      await page.keyboard.type(command);
      await page.keyboard.press('Enter');
    }
    await page.keyboard.press('Control+Shift+F');
    await page.getByRole('tab', { name: 'Tasks' }).click();
    await page.locator('.item-main').click();
    await page.locator('.step').nth(0).getByRole('checkbox').check();
    await page.getByRole('tab', { name: 'Hosts' }).click();
    await page.evaluate((p) => {
      for (const el of document.querySelectorAll('.item small, .pane-address')) el.textContent = el.textContent.replace(`127.0.0.1:${p}`, 'web-01.example.com').replace('127.0.0.1', 'web-01.example.com');
      document.activeElement.blur();
    }, port);
    await page.mouse.move(700, 500);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(docs, 'main.png') });

    const guide = path.join(dir, 'guide.html');
    require('../src/i18n').setLanguage('en');
    fs.writeFileSync(guide, require('../src/main/share').WRITERS.html({ tasks: [{ ...task, steps: task.steps.map((s) => ({ note: '', command: '', ...s })) }], snippets: [] }));
    const png = await app.evaluate(async ({ BrowserWindow }, file) => {
      const w = new BrowserWindow({ width: 820, height: 720, useContentSize: true, show: false, webPreferences: { offscreen: true } });
      await w.loadFile(file);
      await new Promise((r) => { setTimeout(r, 400); });
      return (await w.webContents.capturePage()).toPNG().toString('base64');
    }, guide);
    fs.writeFileSync(path.join(docs, 'guide.png'), Buffer.from(png, 'base64'));
    console.log('PASS');
  } finally {
    await app.close();
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
})().catch((err) => { console.log('FAIL', err.message); process.exitCode = 1; });
