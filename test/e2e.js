// Drives the real app against the test server. Screenshots go to test/output.
// Pass a path to test a packaged build: node test/e2e.js release/win-unpacked/StepShell.exe
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');
const { utils } = require('ssh2');
const { startServer } = require('./server');

const out = path.join(__dirname, 'output');
fs.mkdirSync(out, { recursive: true });

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sshterm-e2e-'));
  const root = path.join(dir, 'remote');
  fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config.yml'), 'port: 80\n');
  fs.writeFileSync(path.join(root, 'รายงาน.txt'), 'สวัสดี');
  const pair = utils.generateKeyPairSync('ed25519', { passphrase: 'secret', cipher: 'aes256-ctr' });
  fs.writeFileSync(path.join(dir, 'id'), pair.private);
  let folderReply = '10 /logs\n';
  let server = await startServer({ root, password: 'pw-e2e', publicKey: pair.public, onExec: () => folderReply });

  const packaged = process.argv[2];
  fs.mkdirSync(path.join(dir, 'data'));
  fs.writeFileSync(path.join(dir, 'data', 'data.json'), JSON.stringify({ hosts: [], language: 'th' }));
  const launch = () => _electron.launch({
    executablePath: packaged ? path.resolve(packaged) : require('electron'),
    args: packaged ? [] : [path.join(__dirname, '..')],
    env: { ...process.env, STEPSHELL_DATA: path.join(dir, 'data') },
  });
  let app = await launch();
  const problems = [];
  const watch = async () => {
    const p = await app.firstWindow();
    p.setDefaultTimeout(6000);
    p.on('pageerror', (e) => problems.push(e.message));
    p.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    return p;
  };
  let page = await watch();
  const shot = (name) => page.screenshot({ path: path.join(out, `${name}.png`) });
  const dialog = () => page.locator('dialog[open]');
  const press = (name) => dialog().getByRole('button', { name, exact: true }).click();
  const type = async (text) => { await page.keyboard.type(text); await page.keyboard.press('Enter'); };
  const sees = (text, nth = 0) => page.locator('.tab-content:not([hidden]) .xterm-rows').nth(nth).filter({ hasText: text }).waitFor();
  const step = (name) => console.log('ok', name);

  try {
    await page.getByRole('heading', { name: 'เพิ่ม server เครื่องแรก' }).waitFor();
    await shot('1-empty');
    await page.locator('.empty').getByRole('button', { name: 'เพิ่ม host' }).click();
    await press('บันทึก');
    await dialog().getByText('กรุณาใส่ที่อยู่ของ server').waitFor();
    const fill = (name, value) => dialog().locator(`[name=${name}]`).fill(value);
    await fill('address', '127.0.0.1');
    await fill('port', String(server.port));
    await fill('username', 'deploy');
    await fill('password', 'pw-e2e');
    await fill('label', 'web-01');
    await fill('group', 'Production');
    await dialog().locator('[value=red]').check();
    await shot('2-host-dialog');
    await press('บันทึก');
    step('add host');

    await page.locator('.item', { hasText: 'web-01' }).locator('.item-main').click();
    await dialog().getByText('SHA256:').waitFor();
    await shot('3-host-key');
    await press('เชื่อถือและเชื่อมต่อ');
    await sees('deploy@test');
    await type('echo hello สวัสดีครับ');
    await sees('hello สวัสดีครับ');
    step('password login and typing');

    await page.getByRole('button', { name: 'เพิ่ม host' }).click();
    await fill('address', 'localhost');
    await fill('port', String(server.port));
    await fill('username', 'dev');
    await dialog().locator('[name=auth]').selectOption('key');
    await fill('keyPath', path.join(dir, 'id'));
    await fill('label', 'staging');
    await dialog().locator('[value=green]').check();
    await press('บันทึก');
    await page.locator('.item', { hasText: 'staging' }).hover();
    await page.getByRole('button', { name: 'เปิด staging ข้างจอปัจจุบัน' }).click();
    await dialog().locator('[name=secret]').fill('secret');
    await dialog().locator('[name=remember]').check();
    await press('เชื่อมต่อ');
    await press('เชื่อถือและเชื่อมต่อ');
    await sees('dev@test', 1);
    step('encrypted key login in a split');

    await page.keyboard.press('Control+Shift+E');
    await sees('dev@test', 2);
    assert.equal(server.state.logins, 2, 'same-host split shares the connection');
    await type('size');
    const size = await page.locator('.xterm-rows').nth(2).filter({ hasText: /\d+x\d+/ }).textContent();
    const [, cols, rows] = size.match(/(\d+)x(\d+)/).map(Number);
    assert.ok(cols > 30 && cols < 80 && rows > 8 && rows < 24, `pane size ${cols}x${rows}`);
    step('split and size');

    await page.getByRole('tab', { name: 'Snippets' }).click();
    await page.getByRole('button', { name: 'เพิ่ม snippet' }).click();
    await fill('title', 'ทักทาย');
    await fill('command', 'echo from-snippet');
    await dialog().locator('[name=run]').check();
    await press('บันทึก');
    await page.locator('.item', { hasText: 'ทักทาย' }).locator('.item-main').click();
    await page.locator('.xterm-rows').nth(2).filter({ hasText: /from-snippet.*from-snippet/ }).waitFor();
    step('snippet');

    await page.getByRole('tab', { name: 'งาน' }).click();
    await page.getByRole('button', { name: 'เพิ่มงาน' }).click();
    await fill('title', 'อัปเดตเว็บ');
    await fill('description', 'ทำทุกวันศุกร์หลัง 18:00 ถ้ามีปัญหาให้โทรหาทีม infra');
    const stepField = (n, name) => dialog().locator(`.steps-edit li:nth-child(${n}) [data-step=${name}]`);
    await stepField(1, 'title').fill('ตรวจ server');
    await stepField(1, 'note').fill('ต้องเห็นคำว่า step-one ถ้าไม่เห็นให้หยุด');
    await stepField(1, 'command').fill('echo step-one');
    await dialog().getByLabel('เพิ่มขั้นตอนจาก snippet').selectOption({ label: 'ทักทาย' });
    await press('เพิ่มขั้นตอน');
    await stepField(3, 'title').fill('แจ้งทีมว่าเสร็จแล้ว');
    await stepField(3, 'title').locator('..').getByRole('button', { name: 'เลื่อนขึ้น' }).click();
    assert.equal(await stepField(3, 'title').inputValue(), 'ทักทาย');
    await stepField(3, 'title').locator('..').getByRole('button', { name: 'เลื่อนขึ้น' }).click();
    await page.keyboard.press('Escape');
    await dialog().getByText('ยังไม่ได้บันทึก').waitFor();
    await shot('7-task-edit');
    await press('บันทึก');
    await page.locator('.item', { hasText: 'อัปเดตเว็บ' }).locator('.item-main').click();
    await page.locator('.step').nth(0).getByRole('button', { name: 'รัน' }).click();
    await page.locator('.xterm-rows').nth(2).filter({ hasText: /step-one.*step-one/ }).waitFor();
    await page.locator('.step').nth(0).getByRole('checkbox').check();
    await page.getByText('เสร็จ 1 จาก 3 ขั้น').waitFor();
    await shot('8-task-run');
    step('task');

    for (const format of ['html', 'md', 'json']) {
      const target = path.join(dir, `share.${format}`);
      await app.evaluate(({ dialog: d }, to) => { d.showSaveDialog = async () => ({ filePath: to }); d.showOpenDialog = async () => ({ filePaths: [to] }); }, target);
      await page.getByRole('button', { name: 'Export งานนี้' }).click();
      assert.equal(await dialog().locator('[type=checkbox]:checked').count(), 1);
      await dialog().locator(`[value=${format}]`).check();
      if (format === 'html') await shot('9-export');
      await press('เลือกที่บันทึก');
      await dialog().waitFor({ state: 'detached' });
      fs.copyFileSync(target, path.join(out, `share.${format}`));
    }
    await page.locator('.item', { hasText: 'อัปเดตเว็บ' }).hover();
    await page.getByRole('button', { name: 'แก้ไข อัปเดตเว็บ' }).click();
    await press('ลบ');
    await press('ลบงาน');
    await page.locator('#task').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Import' }).click();
    await dialog().getByText('อัปเดตเว็บ').click();
    await dialog().getByText('echo step-one').waitFor();
    await press('Import');
    await page.locator('.item', { hasText: 'อัปเดตเว็บ' }).waitFor();
    step('export and import');

    await page.keyboard.press('Control+Shift+F');
    const file = (name) => page.locator('.file', { hasText: name });
    await file('config.yml').waitFor();
    const up = path.join(dir, 'upload.bin');
    fs.writeFileSync(up, Buffer.alloc(2_000_000, 7));
    await app.evaluate(({ dialog: d }, [from, to]) => {
      d.showOpenDialog = async () => ({ filePaths: [from] });
      d.showSaveDialog = async () => ({ filePath: to });
    }, [up, path.join(dir, 'saved.txt')]);
    await page.getByRole('button', { name: 'อัปโหลดไฟล์' }).click();
    await file('upload.bin').waitFor();
    assert.equal(fs.statSync(path.join(root, 'upload.bin')).size, 2_000_000);
    await file('รายงาน.txt').dblclick();
    await page.locator('.job[data-state=done]', { hasText: 'saved.txt' }).waitFor();
    assert.equal(fs.readFileSync(path.join(dir, 'saved.txt'), 'utf8'), 'สวัสดี');
    await page.getByRole('button', { name: 'สร้างโฟลเดอร์' }).click();
    await fill('name', 'backup');
    await press('สร้าง');
    await file('backup').waitFor();
    await file('config.yml').click();
    await page.getByRole('button', { name: 'เปลี่ยนชื่อ' }).click();
    await fill('name', 'app.yml');
    await press('เปลี่ยนชื่อ');
    await file('app.yml').waitFor();
    await file('upload.bin').click();
    await page.locator('.file-actions').getByRole('button', { name: 'ลบ' }).click();
    await press('ลบ');
    await file('upload.bin').waitFor({ state: 'detached' });
    assert.ok(!fs.existsSync(path.join(root, 'upload.bin')));
    await page.getByRole('tab', { name: 'Hosts' }).click();
    await page.waitForTimeout(300);
    await shot('4-main');
    step('files');

    const drag = async (target, ...files) => {
      const cdp = await page.context().newCDPSession(page);
      const box = await target.boundingBox();
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2, data: { items: [], files, dragOperationsMask: 1 } };
      await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', ...at });
      await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', ...at });
      return async () => { await cdp.send('Input.dispatchDragEvent', { type: 'drop', ...at }); await cdp.detach(); };
    };
    const web = page.locator('.pane').nth(0);
    const one = path.join(dir, 'ลาก.txt');
    fs.writeFileSync(one, 'dropped');
    const folder = path.join(dir, 'site');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'index.html'), 'hi');
    await page.keyboard.press('Control+Shift+F');
    let drop = await drag(web, one, folder);
    await web.getByText('ปล่อยเพื่ออัปโหลดไป web-01').waitFor();
    await shot('14-drag');
    await drop();
    assert.equal(await dialog().locator('[name=folder]').inputValue(), '/logs');
    await shot('15-drop');
    await press('อัปโหลด');
    await page.locator('.job[data-state=done]', { hasText: 'site' }).waitFor();
    await file('ลาก.txt').waitFor();
    assert.equal(fs.readFileSync(path.join(root, 'logs/ลาก.txt'), 'utf8'), 'dropped');
    assert.equal(fs.readFileSync(path.join(root, 'logs/site/index.html'), 'utf8'), 'hi');
    assert.equal(await page.locator('.path').inputValue(), '/logs');
    folderReply = '';
    drop = await drag(web, one);
    await drop();
    await dialog().getByText('หาโฟลเดอร์ของ terminal ไม่ได้').waitFor();
    await fill('folder', '/nowhere');
    await press('อัปโหลด');
    await dialog().locator('.problem:not([hidden])').waitFor();
    await fill('folder', '/logs');
    await press('อัปโหลด');
    await dialog().getByText('จะถูกเขียนทับ').waitFor();
    await press('ยกเลิก');
    drop = await drag(page.locator('#files'), path.join(dir, 'id'));
    await drop();
    await file('id').waitFor();
    step('drag files onto a terminal and onto the file panel');

    await page.getByRole('tab', { name: 'งาน' }).click();
    await page.locator('.item', { hasText: 'อัปเดตเว็บ' }).locator('.item-main').click();
    await page.waitForFunction(() => !document.querySelector('.job'));
    const files = page.locator('#files');
    const task = page.locator('#task');
    assert.ok(await files.isVisible() && await task.isVisible(), 'both panels open');
    const before = await files.boundingBox();
    const pull = async (line, dx, dy) => {
      const b = await line.boundingBox();
      const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 4 });
      await page.mouse.up();
    };
    await pull(page.locator('.dock-edge'), -60, 0);
    await pull(page.locator('#dock > .divider.column'), 0, -80);
    const after = await files.boundingBox();
    assert.ok(Math.abs(after.width - before.width - 60) < 5 && Math.abs(before.height - after.height - 80) < 5, JSON.stringify([before, after]));
    await page.waitForTimeout(300);
    await shot('16-both-panels');
    await page.getByRole('button', { name: 'วางสองแผงซ้ายขวา' }).click();
    await pull(page.locator('#dock > .divider.row:not(.dock-edge)'), -40, 0);
    const [left, right] = [await files.boundingBox(), await task.boundingBox()];
    assert.ok(left.y === right.y && left.x + left.width < right.x + 1 && right.width - left.width > 60, JSON.stringify([left, right]));
    await page.waitForTimeout(300);
    const cut = await page.evaluate(() => [...document.querySelectorAll('.pane-bar')].filter((bar) => bar.scrollWidth > bar.clientWidth).length);
    assert.equal(cut, 0, 'pane buttons fit');
    await shot('17-side-by-side');
    await page.getByRole('button', { name: 'วางสองแผงบนล่าง' }).click();
    await page.keyboard.press('Control+Shift+F');
    assert.ok(!(await files.isVisible()) && await task.isVisible());
    const [dockBox, alone] = [await page.locator('#dock').boundingBox(), await task.boundingBox()];
    assert.ok(Math.abs(dockBox.height - alone.height) < 2, `a lone panel fills the dock: ${alone.height} of ${dockBox.height}`);
    await page.getByRole('button', { name: 'แผงงาน (Ctrl+Shift+G)' }).click();
    assert.ok(!(await page.locator('#dock').isVisible()));
    await page.keyboard.press('Control+Shift+G');
    await page.keyboard.press('Control+Shift+F');
    assert.ok(await files.isVisible() && await task.isVisible());
    await page.keyboard.press('Control+Shift+G');
    await page.getByRole('tab', { name: 'Hosts' }).click();
    step('files and task side by side');

    const thai = /[\u0e00-\u0e7f]/;
    const pickLanguage = async (button, code, save) => {
      await page.getByRole('button', { name: button }).click();
      await dialog().locator('select').selectOption(code);
      await press(save);
      await dialog().waitFor({ state: 'detached' });
    };
    // Everything on screen except the user's own words and what the terminals already printed.
    const thaiLeft = () => page.evaluate((source) => {
      const re = new RegExp(source);
      const found = [];
      for (const el of document.querySelectorAll('body *')) {
        if (!el.checkVisibility() || el.closest('#toasts, .xterm, .file, .item-main strong, .item-main code, .job-name, .pane-name, .task-body p, .task-body strong')) continue;
        const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data);
        for (const text of [...own, el.title, el.ariaLabel, el.placeholder]) if (text && re.test(text) && !/อัปเดตเว็บ|ทักทาย|infra/.test(text)) found.push(text);
      }
      return found;
    }, thai.source);
    const logins = server.state.logins;
    await pickLanguage('เปลี่ยนภาษา', 'en', 'บันทึก');
    assert.deepEqual(await thaiLeft(), []);
    await page.locator('.xterm').nth(0).click();
    await type('echo after-switch');
    await page.locator('.xterm-rows').nth(0).filter({ hasText: /after-switch.*after-switch/ }).waitFor();
    assert.equal(server.state.logins, logins);
    await shot('11-english');
    await page.getByRole('button', { name: 'Add host' }).click();
    assert.deepEqual(await thaiLeft(), []);
    await press('Save');
    await dialog().getByText('Enter the server address').waitFor();
    await shot('12-english-host');
    await press('Cancel');
    await page.getByRole('tab', { name: 'Tasks' }).click();
    await page.locator('.item', { hasText: 'อัปเดตเว็บ' }).locator('.item-main').click();
    await pickLanguage('Change language', 'th', 'Save');
    await pickLanguage('เปลี่ยนภาษา', 'en', 'บันทึก');
    await page.getByText('0 of 3 steps done').waitFor();
    assert.deepEqual(await thaiLeft(), []);
    await shot('13-english-task');
    await page.getByRole('button', { name: 'Add task' }).click();
    assert.deepEqual(await thaiLeft(), []);
    await press('Cancel');
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    assert.deepEqual(await thaiLeft(), []);
    await press('Cancel');
    await page.getByRole('tab', { name: 'Hosts' }).click();
    await pickLanguage('Change language', 'th', 'Save');
    step('switch language while connected');

    await page.locator('.xterm').nth(0).click();
    await type('flood 60000');
    await page.locator('.xterm-rows').nth(0).filter({ hasText: 'END' }).waitFor({ timeout: 15000 });
    step('5 MB of output');

    server.dropAll();
    await page.locator('.xterm-rows').nth(0).filter({ hasText: 'กด Enter เพื่อเชื่อมต่อใหม่' }).waitFor();
    await shot('5-dropped');
    await page.keyboard.press('Enter');
    await page.locator('.pane').nth(0).locator('.status-dot[data-status=ready]').waitFor();
    step('drop and reconnect');

    await page.keyboard.press('Control+Shift+W');
    assert.equal(await page.locator('.pane').count(), 2);
    await page.locator('.item', { hasText: 'web-01' }).locator('.item-main').click();
    await sees('deploy@test');
    await page.keyboard.press('Control+Tab');
    assert.equal(await page.locator('.tab.active').textContent(), 'staging +1');
    step('close pane, tabs');

    const saved = fs.readFileSync(path.join(dir, 'data', 'data.json'), 'utf8');
    assert.ok(!saved.includes('pw-e2e') && !saved.includes('"secret"'), 'no plain secrets on disk');
    await app.close();
    const { port } = server;
    await server.stop();
    server = await startServer({ root, password: 'pw-e2e', port }); // New host key.
    app = await launch();
    page = await watch();
    assert.notEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('dock')).split), 0.5, 'panel sizes are remembered');
    await page.locator('.item', { hasText: 'web-01' }).locator('.item-main').click();
    await dialog().getByRole('heading', { name: 'กุญแจของ server เปลี่ยนไป' }).waitFor();
    await shot('6-changed-key');
    await press('เชื่อถือกุญแจใหม่');
    await sees('deploy@test');
    step('restart keeps data and the saved password; changed key is flagged');

    assert.deepEqual(problems, []);
    console.log('PASS');
  } catch (err) {
    await shot('failure').catch(() => {});
    console.log('FAIL', err.message, problems);
    process.exitCode = 1;
  } finally {
    await app.close().catch(() => {});
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
})();
