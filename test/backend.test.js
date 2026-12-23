const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { utils } = require('ssh2');
const { Store } = require('../src/main/store');
const { Sessions } = require('../src/main/sessions');
const { safeLocalName, freeLocalPath } = require('../src/main/transfer');
const { spawnSync } = require('node:child_process');
const { SCRIPT, pickFolder } = require('../src/main/cwd');
const { copyOldData } = require('../src/main/migrate');
const { WRITERS, parseShare } = require('../src/main/share');
const { setLanguage } = require('../src/i18n');
const { startServer } = require('./server');

setLanguage('th');

const cipher = {
  available: () => true,
  encrypt: (s) => Buffer.from(s).reverse().toString('base64'),
  decrypt: (s) => Buffer.from(s, 'base64').reverse().toString(),
};

async function until(check, what = 'condition') {
  for (let i = 0; i < 300; i++) {
    const value = check();
    if (value) return value;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function setup(t, serverOptions = {}, answers = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sshterm-'));
  const root = path.join(dir, 'remote');
  fs.mkdirSync(root);
  const server = await startServer({ root, password: 'pw', ...serverOptions });
  const store = new Store(path.join(dir, 'data.json'), cipher);
  const log = { asked: [], out: {}, ready: [], closed: {}, transfers: [] };
  const replies = { hostkey: true, ...answers };
  const sessions = new Sessions({
    store,
    ask: async (kind, details) => {
      log.asked.push([kind, details]);
      const reply = replies[kind];
      return typeof reply === 'function' ? reply(details) : reply ?? null;
    },
    emit: (event, ...a) => {
      if (event === 'ready') log.ready.push(a[0]);
      if (event === 'data') {
        log.out[a[0]] = (log.out[a[0]] ?? '') + a[1].toString();
        if (!log.holdDrawn) setImmediate(() => sessions.drawn(a[0], a[1].length));
      }
      if (event === 'closed') log.closed[a[0]] = a[1];
      if (event === 'transfer') log.transfers.push(a[0]);
    },
  });
  t.after(async () => {
    sessions.closeAll();
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const addHost = (extra) => store.saveHost({ label: 'T', address: '127.0.0.1', port: server.port, username: 'me', auth: 'password', password: 'pw', ...extra });
  const open = (paneId, hostId, extra) => sessions.open({ paneId, hostId, cols: 90, rows: 30, ...extra });
  return { dir, root, server, store, sessions, log, replies, addHost, open };
}

test('store: secrets are encrypted on disk and hidden from the window', async (t) => {
  const { store, addHost, dir } = await setup(t);
  const id = addHost({ password: 'hunter22' });
  const raw = fs.readFileSync(path.join(dir, 'data.json'), 'utf8');
  assert.ok(!raw.includes('hunter22'));
  const [seen] = store.view().hosts;
  assert.equal(seen.hasPassword, true);
  assert.equal(seen.secrets, undefined);
  addHost({ id, label: 'renamed', password: undefined });
  assert.equal(store.secret(store.host(id), 'password'), 'hunter22');
  addHost({ id, password: '' });
  assert.equal(store.view().hosts[0].hasPassword, false);
});

test('store: a damaged file is kept aside', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sshterm-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = path.join(dir, 'data.json');
  fs.writeFileSync(file, '{oops');
  const store = new Store(file, cipher);
  assert.equal(fs.readFileSync(store.damagedCopy, 'utf8'), '{oops');
  assert.deepEqual(store.view(), { hosts: [], snippets: [], tasks: [] });
});

test('shell: connects, types, resizes, shares a connection between panes', async (t) => {
  const { addHost, open, sessions, log, server } = await setup(t);
  const id = addHost();
  await open('a', id);
  assert.equal(log.asked[0][0], 'hostkey');
  assert.equal(log.asked[0][1].type, 'ssh-ed25519');
  sessions.write('a', 'echo สวัสดี\r');
  await until(() => log.out.a?.includes('\nสวัสดี\r'), 'echo');
  sessions.resize('a', 100, 40);
  sessions.write('a', 'size\r');
  await until(() => log.out.a?.includes('100x40'), 'size');

  await open('b', id, { shareWith: 'a' });
  assert.equal(server.state.logins, 1);
  sessions.close('a');
  sessions.write('b', 'echo still\r');
  await until(() => log.out.b?.includes('\nstill'), 'pane b alive');
  sessions.write('b', 'exit\r');
  await until(() => log.closed.b, 'closed');
  await until(() => server.state.clients.size === 0, 'connection released');
  await open('c', id);
  assert.equal(log.asked.length, 1, 'known host is not asked again');
});

test('host key: refusing sends no password; a changed key is flagged', async (t) => {
  const { addHost, open, store, server, log, replies } = await setup(t, {}, { hostkey: false });
  const id = addHost();
  await assert.rejects(open('a', id), /ยกเลิก/);
  assert.equal(server.state.logins, 0);
  assert.equal(store.knownKey('127.0.0.1', server.port), undefined);
  store.trustKey('127.0.0.1', server.port, { type: 'ssh-ed25519', fingerprint: 'SHA256:old' });
  await assert.rejects(open('a', id), /ยกเลิก/);
  assert.equal(log.asked.at(-1)[1].previous, 'SHA256:old');
  assert.equal(server.state.logins, 0);
  replies.hostkey = true;
  await open('a', id);
});

test('password: asked when missing, remembered only after it works', async (t) => {
  const { addHost, open, store, replies, sessions } = await setup(t, {}, { password: { value: 'wrong', remember: true } });
  const id = addHost({ password: '' });
  await assert.rejects(open('a', id), /เข้าสู่ระบบไม่สำเร็จ/);
  assert.equal(store.view().hosts[0].hasPassword, false);
  replies.password = { value: 'pw', remember: true };
  await open('a', id);
  assert.equal(store.view().hosts[0].hasPassword, true);
  sessions.close('a');
});

test('two-factor login', async (t) => {
  const { addHost, open, log } = await setup(t, { otp: '123456' }, { questions: ['123456'] });
  await open('a', addHost());
  assert.equal(log.asked.at(-1)[1].prompts[0].text, 'Verification code: ');
});

for (const type of ['ed25519', 'rsa']) {
  test(`encrypted ${type} key: wrong then right passphrase`, async (t) => {
    const pair = utils.generateKeyPairSync(type, { bits: 2048, passphrase: 'secret', cipher: 'aes256-ctr' });
    const { addHost, open, dir, replies } = await setup(t, { publicKey: pair.public }, { passphrase: { value: 'nope' } });
    const keyPath = path.join(dir, 'id');
    fs.writeFileSync(keyPath, pair.private);
    const id = addHost({ auth: 'key', keyPath });
    await assert.rejects(open('a', id), /passphrase/);
    replies.passphrase = { value: 'secret' };
    await open('a', id);
  });
}

test('failures: refused port, closing while connecting, dropped connection', async (t) => {
  const { addHost, open, sessions, server, log } = await setup(t, {}, { hostkey: () => new Promise(() => {}) });
  await assert.rejects(open('x', addHost({ port: 1 })), /ปฏิเสธ|ไม่ตอบ/);
  const id = addHost();
  const pending = open('a', id);
  await until(() => log.asked.length, 'host key question');
  sessions.close('a');
  await assert.rejects(pending, /ยกเลิก/);
  sessions.ask = async () => true;
  await open('a', id);
  server.dropAll();
  await until(() => log.closed.a, 'drop noticed');
  await open('a', id); // reconnect under the same pane id
});

test('flood: output is paused until drawn, then arrives complete', async (t) => {
  const { addHost, open, sessions, log } = await setup(t);
  await open('a', addHost());
  log.holdDrawn = true;
  sessions.write('a', 'flood 100000\r'); // 8 MB
  await sleep(700);
  const held = log.out.a.length;
  assert.ok(held < 5e6, `paused at ${held}`);
  log.holdDrawn = false;
  sessions.drawn('a', held);
  await until(() => log.out.a?.includes('END'), 'rest of the output');
  assert.equal(log.out.a.match(/x{79}\r\n/g).length, 100000);
});

test('files: browse, make, rename, copy folders both ways, delete', async (t) => {
  const { addHost, open, sessions, dir, root, log } = await setup(t);
  await open('a', addHost());
  const src = path.join(dir, 'งาน');
  fs.mkdirSync(path.join(src, 'sub'), { recursive: true });
  const big = Buffer.alloc(3_000_000, 'abcdefg');
  fs.writeFileSync(path.join(src, 'big.bin'), big);
  fs.writeFileSync(path.join(src, 'sub', 'empty'), '');
  assert.equal(await sessions.upload('a', src, '/'), 'done');
  assert.ok(fs.readFileSync(path.join(root, 'งาน/big.bin')).equals(big));
  assert.ok(fs.existsSync(path.join(root, 'งาน/sub/empty')));
  assert.equal(log.transfers.at(-1).done, 3_000_000);

  await sessions.mkdir('a', '/', 'new');
  await assert.rejects(sessions.mkdir('a', '/', '../up'), /ใช้ไม่ได้/);
  await assert.rejects(sessions.rename('a', '/new', 'งาน'), /มีชื่อนี้/);
  await sessions.rename('a', '/new', 'newer');
  const listing = await sessions.list('a', '');
  assert.deepEqual(listing.entries.map((e) => [e.name, e.dir]), [['newer', true], ['งาน', true]]);

  const back = path.join(dir, 'back');
  assert.equal(await sessions.download('a', '/งาน', back), 'done');
  assert.ok(fs.readFileSync(path.join(back, 'big.bin')).equals(big));
  assert.ok(!fs.existsSync(path.join(back, 'big.bin.part')));
  await sessions.remove('a', '/งาน');
  assert.ok(!fs.existsSync(path.join(root, 'งาน')));
  assert.equal(await sessions.download('a', '/missing', path.join(dir, 'm')), 'failed');
});

test('files: cancel, and a transfer outliving its pane', async (t) => {
  const { addHost, open, sessions, dir, root, log, server } = await setup(t, { readDelay: 30 });
  await open('a', addHost());
  fs.writeFileSync(path.join(root, 'big'), Buffer.alloc(20_000_000));
  const target = path.join(dir, 'big');
  const first = sessions.download('a', '/big', target);
  await until(() => log.transfers.some((x) => x.done > 0), 'progress');
  sessions.cancelTransfer(log.transfers[0].id);
  assert.equal(await first, 'cancelled');
  assert.ok(!fs.existsSync(target) && !fs.existsSync(`${target}.part`));

  const second = sessions.download('a', '/big', target);
  sessions.close('a');
  assert.equal(await second, 'done');
  assert.equal(fs.statSync(target).size, 20_000_000);
  await until(() => server.state.clients.size === 0, 'connection released');
});

test('files: cancelling or losing the server at any moment is contained', async (t) => {
  const { addHost, open, sessions, dir, root, server, log } = await setup(t);
  const id = addHost();
  fs.writeFileSync(path.join(root, 'big'), Buffer.alloc(30_000_000));
  const local = path.join(dir, 'local');
  fs.writeFileSync(local, Buffer.alloc(30_000_000));
  for (let i = 0; i < 12; i++) {
    const pane = `p${i}`;
    await open(pane, id);
    log.transfers.length = 0;
    const job = i % 2 ? sessions.upload(pane, local, '/') : sessions.download(pane, '/big', path.join(dir, `d${i}`));
    await until(() => log.transfers.some((x) => x.done > 0), 'progress');
    if (i % 4 < 2) sessions.cancelTransfer(log.transfers[0].id);
    else server.dropAll();
    assert.equal(await job, i % 4 < 2 ? 'cancelled' : 'failed');
    sessions.close(pane);
  }
  await sleep(100);
});

test('share: round trip adds items, skips copies, never keeps run-on-click', async (t) => {
  const { store } = await setup(t);
  store.saveSnippet({ name: 'disk', command: 'df -h', run: true });
  store.saveTask({ name: 'Deploy', description: 'ทุกวันศุกร์', steps: [{ title: 'ดึงโค้ด', note: 'ต้องเห็น up to date', command: 'git pull\r\nls' }, { title: 'แจ้งทีม' }, {}] });
  const file = WRITERS.json(store.view());
  assert.ok(!file.includes(store.view().tasks[0].id), 'no internal ids');
  assert.deepEqual(store.importShare(parseShare(file)), { added: 0, skipped: 2 });
  const { store: other } = await setup(t);
  assert.deepEqual(other.importShare(parseShare(file)), { added: 2, skipped: 0 });
  const { tasks, snippets } = other.view();
  assert.equal(snippets[0].run, false);
  assert.deepEqual(tasks[0].steps, [{ title: 'ดึงโค้ด', note: 'ต้องเห็น up to date', command: 'git pull\nls' }, { title: 'แจ้งทีม', note: '', command: '' }]);
});

test('share: hostile or wrong files', async (t) => {
  const { store } = await setup(t);
  assert.throws(() => parseShare('hello'), /ไม่ได้ export/);
  assert.throws(() => parseShare('null'), /ไม่ได้ export/);
  assert.throws(() => parseShare('{"format":"stepshell-share","version":2}'), /รุ่นใหม่กว่า/);
  const wrap = (x) => parseShare(JSON.stringify({ format: 'sshterminal-share', version: 1, ...x }));
  assert.throws(() => store.importShare(wrap({ snippets: [{ name: 'ok', command: 'ls' }, { name: '' }] })));
  assert.equal(store.view().snippets.length, 0, 'all or nothing');
  store.importShare(wrap({ snippets: [{ name: 'x', command: 'ls\x1b[201~\x03rm' }], tasks: [{ name: 'n', steps: [null, { command: 5 }] }] }));
  assert.equal(store.view().snippets[0].command, 'ls[201~rm');
  assert.equal(store.view().tasks[0].steps[0].command, '5');
});

test('share: page and Markdown keep commands intact and inert', () => {
  const items = { tasks: [{ name: '<b>T</b>', description: '', steps: [{ title: 'a_b', note: '<img src=x>', command: 'echo "</pre><script>" && `date`\n```x' }] }], snippets: [] };
  const html = WRITERS.html(items);
  assert.equal(html.match(/<script>/g).length, 1);
  assert.ok(!html.includes('<img') && !html.includes('<b>T'));
  const md = WRITERS.md(items);
  assert.ok(md.includes('1. **a\\_b**') && md.includes('   ````sh\n   echo "</pre><script>" && `date`'));
});

test('folder: each pane of a shared connection gets its own; doubt gives null', async (t) => {
  let reply = '200 /srv/งาน\n90 /home/me\n';
  const { addHost, open, sessions } = await setup(t, { onExec: () => reply });
  const id = addHost();
  await open('a', id);
  await open('b', id, { shareWith: 'a' });
  assert.equal(await sessions.folder('a'), '/home/me');
  assert.equal(await sessions.folder('b'), '/srv/งาน');
  reply = '90 /home/me\n';
  assert.equal(await sessions.folder('b'), null);
  reply = 'This account is restricted\n';
  assert.equal(await sessions.folder('a'), null);
  const { addHost: add2, open: open2, sessions: s2 } = await setup(t); // Refuses extra commands.
  await open2('a', add2());
  assert.equal(await s2.folder('a'), null);
});

test('folder: the script finds only terminal shells of its own connection', (t) => {
  assert.ok(!SCRIPT.includes("'"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sshterm-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const proc = (pid, comm, parent, tty, start, cwd) => {
    fs.mkdirSync(path.join(dir, String(pid)));
    const rest = ['S', parent, pid, pid, tty, ...Array(14).fill(0), start, 999];
    fs.writeFileSync(path.join(dir, String(pid), 'stat'), `${pid} (${comm}) ${rest.join(' ')}\n`);
    fs.writeFileSync(path.join(dir, String(pid), 'comm'), `${comm}\n`);
    fs.writeFileSync(path.join(dir, String(pid), 'cwd'), cwd);
  };
  proc(50, 'sshd-session', 10, 0, 100, '/');
  proc(60, 'bash', 50, 34816, 200, '/var/www/my site');
  proc(61, 'zsh (x) y', 50, 34817, 300, '/etc');
  proc(62, 'sftp-server', 50, 0, 310, '/');
  proc(63, 'vim', 60, 34816, 320, '/tmp');
  proc(70, 'bash', 50, 0, 400, '/home/me');
  proc(71, 'sh', 70, 0, 401, '/home/me');
  proc(80, 'bash', 51, 34818, 150, '/other/connection');
  const script = SCRIPT.replaceAll('/proc', '.').replace('p=$$', 'p=71');
  const { stdout, error } = spawnSync('sh', ['-c', `readlink() { cat "$1"; }\n${script}`], { cwd: dir, encoding: 'utf8' });
  if (error?.code === 'ENOENT') return t.skip('no sh on this computer');
  assert.equal(pickFolder(stdout, 0, 2), '/var/www/my site');
  assert.equal(pickFolder(stdout, 1, 2), '/etc');
});

test('data from before the rename is copied once and left in place', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sshterm-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const [from, to] = [path.join(dir, 'old'), path.join(dir, 'new')];
  assert.equal(copyOldData(from, to), false);
  fs.mkdirSync(from);
  fs.writeFileSync(path.join(from, 'data.json'), 'old data');
  fs.writeFileSync(path.join(from, 'Local State'), 'key');
  assert.equal(copyOldData(from, to), true);
  assert.equal(fs.readFileSync(path.join(to, 'Local State'), 'utf8'), 'key');
  fs.writeFileSync(path.join(to, 'data.json'), 'newer');
  assert.equal(copyOldData(from, to), false);
  assert.equal(fs.readFileSync(path.join(to, 'data.json'), 'utf8'), 'newer');
  assert.equal(fs.readFileSync(path.join(from, 'data.json'), 'utf8'), 'old data');
});

test('local names are safe on Windows', (t) => {
  assert.equal(safeLocalName('..\\..\\evil.exe'), '.._.._evil.exe');
  assert.equal(safeLocalName('..'), '_');
  assert.equal(safeLocalName('a:b?.txt'), 'a_b_.txt');
  assert.equal(safeLocalName('NUL.txt'), '_NUL.txt');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sshterm-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dir, 'a.txt'), '');
  assert.equal(freeLocalPath(dir, 'a.txt'), path.join(dir, 'a (1).txt'));
});
