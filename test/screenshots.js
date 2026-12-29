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
const taskOutput = {
  'df -h /': commands['df -h /'],
  'cd /srv/web && git pull': 'Updating 4f2c9ab..8d01e3c\nFast-forward\n app.js | 12 ++++++++----\n 1 file changed, 8 insertions(+), 4 deletions(-)',
  'sudo systemctl restart web && systemctl is-active web': 'active',
};
const task = {
  name: 'Deploy the website',
  description: 'Every Friday after 18:00. If anything looks wrong, stop and call the infra team.',
  steps: [
    { title: 'Check free space', note: 'Avail should be more than 5G.', command: 'df -h /' },
    { title: 'Get the new version', note: 'You should see "Fast-forward".', command: 'cd /srv/web && git pull' },
    { title: 'Restart the service', note: 'The site is down for about 5 seconds.', command: 'sudo systemctl restart web && systemctl is-active web' },
    { title: 'Tell the team it is live' },
  ],
};

/** Follows a task with a drawn mouse pointer, and saves it as an animation. */
async function recordTask(app, page, file) {
  const frames = [];
  const shoot = async (delay) => {
    const png = (await page.screenshot()).toString('base64');
    const last = frames.at(-1);
    if (last?.png === png) last.delay += delay;
    else frames.push({ png, delay });
  };
  await page.evaluate(() => {
    const el = document.createElement('div');
    el.id = 'pointer';
    el.style.cssText = 'position:fixed;z-index:9999;pointer-events:none;left:0;top:0';
    el.innerHTML = '<svg width="22" height="28" viewBox="0 0 22 28"><path d="M2 2v20l5-5 4 9 4-2-4-8h7z" fill="#fff" stroke="#000" stroke-width="1.5"/></svg>';
    document.body.append(el);
  });
  let at = { x: 420, y: 420 };
  const place = () => page.evaluate((p) => { document.getElementById('pointer').style.transform = `translate(${p.x}px,${p.y}px)`; }, at);
  const click = async (target) => {
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    const from = at;
    const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    for (let i = 1; i <= 6; i += 1) {
      const k = 1 - (1 - i / 6) ** 2;
      at = { x: Math.round(from.x + (to.x - from.x) * k), y: Math.round(from.y + (to.y - from.y) * k) };
      await place();
      await shoot(70);
    }
    await shoot(250);
    await target.click();
    await page.waitForTimeout(350);
  };
  await place();
  await shoot(1500);
  const steps = page.locator('.step');
  for (let i = 0; i < task.steps.length; i += 1) {
    if (task.steps[i].command) {
      await click(steps.nth(i).getByRole('button', { name: 'Run', exact: true }));
      await shoot(1100);
    }
    await click(steps.nth(i).getByRole('checkbox'));
    await shoot(450);
  }
  await shoot(2500);

  // Only changed pixels are stored; the rest is see-through.
  const { GIFEncoder, quantize, applyPalette } = require('gifenc');
  const pixels = [];
  let size;
  for (const { png } of frames) {
    const image = await app.evaluate(({ nativeImage }, data) => {
      const i = nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
      return { size: i.getSize(), bgra: i.toBitmap().toString('base64') };
    }, png);
    size = image.size;
    const data = new Uint8Array(Buffer.from(image.bgra, 'base64'));
    for (let i = 0; i < data.length; i += 4) [data[i], data[i + 2]] = [data[i + 2], data[i]];
    pixels.push(data);
  }
  const sample = new Uint8Array(pixels[0].length * 2);
  sample.set(pixels[0]);
  sample.set(pixels.at(-1), pixels[0].length);
  const palette = quantize(sample, 255);
  const gif = GIFEncoder();
  let before;
  pixels.forEach((data, n) => {
    const index = applyPalette(data, palette);
    const shown = index.slice();
    if (before) for (let i = 0; i < index.length; i += 1) if (index[i] === before[i]) index[i] = 255;
    gif.writeFrame(index, size.width, size.height, {
      palette: n ? undefined : [...palette, ...Array(256 - palette.length).fill([0, 0, 0])],
      delay: frames[n].delay, transparent: n > 0, transparentIndex: 255, dispose: 1,
    });
    before = shown;
  });
  gif.finish();
  fs.writeFileSync(file, gif.bytes());
  const seconds = frames.reduce((sum, f) => sum + f.delay, 0) / 1000;
  console.log(`${path.basename(file)}: ${size.width}x${size.height}, ${frames.length} frames, ${seconds.toFixed(1)}s, ${Math.round(gif.bytes().length / 1024)} KB`);
  fs.writeFileSync(path.join(__dirname, 'output/task-last.png'), Buffer.from(frames.at(-1).png, 'base64'));
  fs.writeFileSync(path.join(__dirname, 'output/task-mid.png'), Buffer.from(frames[Math.floor(frames.length / 2)].png, 'base64'));
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stepshell-docs-'));
  const root = path.join(dir, 'remote');
  for (const name of ['assets', 'config', 'logs']) fs.mkdirSync(path.join(root, name), { recursive: true });
  for (const [name, size] of [['app.js', 48213], ['index.html', 2140], ['package.json', 911], ['README.md', 3302]]) fs.writeFileSync(path.join(root, name), Buffer.alloc(size));
  const server = await startServer({ root, password: 'demo', commands: { ...commands, ...taskOutput }, hostname: 'web-01' });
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
    const hideTestAddress = () => page.evaluate((p) => {
      for (const el of document.querySelectorAll('.item small, .pane-address')) el.textContent = el.textContent.replace(`127.0.0.1:${p}`, 'web-01.example.com').replace('127.0.0.1', 'web-01.example.com');
      document.activeElement.blur();
    }, port);
    await hideTestAddress();
    await page.mouse.move(700, 500);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(docs, 'main.png') });

    await page.keyboard.press('Control+Shift+F');
    await page.keyboard.press('Control+Shift+W');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1080, 700));
    await page.locator('.item', { hasText: 'web-01' }).locator('.item-main').click();
    await page.locator('.xterm-rows').filter({ hasText: 'deploy@web-01' }).waitFor();
    await page.getByRole('button', { name: 'Start over' }).click();
    await hideTestAddress();
    await page.waitForTimeout(500);
    fs.mkdirSync(path.join(__dirname, 'output'), { recursive: true });
    await recordTask(app, page, path.join(docs, 'task.gif'));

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
