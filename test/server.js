// A small SSH server for tests: password, keyboard-interactive and key login, a toy shell, real SFTP on a folder.
const fs = require('node:fs');
const path = require('node:path');
const { Server, utils } = require('ssh2');

const { STATUS_CODE: S, OPEN_MODE } = utils.sftp;

function attrs(st, isLink = false) {
  const kind = isLink ? 0o120000 : st.isDirectory() ? 0o040000 : 0o100000;
  return {
    mode: kind | (st.isDirectory() ? 0o755 : 0o644), uid: 0, gid: 0, size: st.size,
    atime: Math.floor(st.atimeMs / 1000), mtime: Math.floor(st.mtimeMs / 1000),
  };
}

function serveSftp(sftp, root, readDelay) {
  const handles = new Map();
  let next = 0;
  const local = (p) => path.join(root, path.posix.resolve('/', p));
  const guard = (fn) => (id, ...args) => {
    try {
      fn(id, ...args);
    } catch (err) {
      sftp.status(id, err.code === 'ENOENT' ? S.NO_SUCH_FILE : S.FAILURE, err.message);
    }
  };
  const on = (name, fn) => sftp.on(name, guard(fn));
  const open = (value) => {
    const h = Buffer.alloc(4);
    h.writeUInt32BE(next);
    handles.set(next++, value);
    return h;
  };
  const get = (h) => handles.get(h.readUInt32BE(0));
  const ok = (id) => sftp.status(id, S.OK);

  on('REALPATH', (id, p) => sftp.name(id, [{ filename: path.posix.resolve('/', p), longname: '', attrs: {} }]));
  on('STAT', (id, p) => sftp.attrs(id, attrs(fs.statSync(local(p)))));
  on('LSTAT', (id, p) => {
    const st = fs.lstatSync(local(p));
    sftp.attrs(id, attrs(st, st.isSymbolicLink()));
  });
  on('OPENDIR', (id, p) => sftp.handle(id, open({ dir: local(p), names: fs.readdirSync(local(p)) })));
  on('READDIR', (id, h) => {
    const d = get(h);
    if (!d.names.length) return sftp.status(id, S.EOF);
    sftp.name(id, d.names.splice(0).map((filename) => {
      const st = fs.lstatSync(path.join(d.dir, filename));
      return { filename, longname: filename, attrs: attrs(st, st.isSymbolicLink()) };
    }));
  });
  on('OPEN', (id, p, flags) => sftp.handle(id, open({ fd: fs.openSync(local(p), flags & OPEN_MODE.WRITE ? 'w+' : 'r') })));
  on('FSTAT', (id, h) => sftp.attrs(id, attrs(fs.fstatSync(get(h).fd))));
  on('READ', (id, h, offset, length) => {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(get(h).fd, buf, 0, length, offset);
    const reply = () => sftp.outgoing.state === 'open' && (n ? sftp.data(id, buf.subarray(0, n)) : sftp.status(id, S.EOF));
    if (readDelay) setTimeout(reply, readDelay);
    else reply();
  });
  on('WRITE', (id, h, offset, data) => {
    fs.writeSync(get(h).fd, data, 0, data.length, offset);
    ok(id);
  });
  on('CLOSE', (id, h) => {
    const entry = get(h);
    if (entry.fd !== undefined) fs.closeSync(entry.fd);
    handles.delete(h.readUInt32BE(0));
    ok(id);
  });
  on('MKDIR', (id, p) => { fs.mkdirSync(local(p)); ok(id); });
  on('RMDIR', (id, p) => { fs.rmdirSync(local(p)); ok(id); });
  on('REMOVE', (id, p) => { fs.unlinkSync(local(p)); ok(id); });
  on('RENAME', (id, a, b) => { fs.renameSync(local(a), local(b)); ok(id); });
  sftp.on('close', () => {
    for (const { fd } of handles.values()) if (fd !== undefined) fs.closeSync(fd);
  });
}

function serveShell(stream, username, size, commands, hostname) {
  const prompt = () => stream.write(`\x1b[32m${username}@${hostname}\x1b[0m:\x1b[34m~\x1b[0m$ `);
  let line = '';
  const run = (cmd) => {
    const [name, ...args] = cmd.trim().split(/\s+/);
    if (name === 'exit') {
      stream.exit(0);
      stream.end();
      return false;
    }
    if (commands[cmd]) stream.write(`${commands[cmd].replace(/\n/g, '\r\n')}\r\n`);
    else if (name === 'echo') stream.write(`${args.join(' ')}\r\n`);
    else if (name === 'size') stream.write(`${size.cols}x${size.rows}\r\n`);
    else if (name === 'flood') stream.write(`${'x'.repeat(79)}\n`.repeat(Number(args[0])).replace(/\n/g, '\r\n') + 'END\r\n');
    else if (name) stream.write(`${name}: command not found\r\n`);
    return true;
  };
  stream.write('Welcome to the test server\r\n');
  prompt();
  stream.on('data', (bytes) => {
    for (const ch of bytes.toString('utf8')) {
      if (ch === '\r') {
        stream.write('\r\n');
        const cmd = line;
        line = '';
        if (!run(cmd)) return;
        prompt();
      } else if (ch === '\x7f') {
        if (line) stream.write('\b \b');
        line = line.slice(0, -1);
      } else {
        line += ch;
        stream.write(ch);
      }
    }
  });
}

/** Options: root, password, publicKey (OpenSSH text), otp, port, hostKey, readDelay. */
function startServer(options) {
  const { root, password, publicKey, otp, port = 0, readDelay = 0, onExec, commands = {}, hostname = 'test' } = options;
  const hostKey = options.hostKey ?? utils.generateKeyPairSync('ed25519').private;
  const allowed = publicKey && utils.parseKey(publicKey);
  const state = { clients: new Set(), logins: 0 };
  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    state.clients.add(client);
    client.on('error', () => {});
    client.on('close', () => state.clients.delete(client));
    let username;
    client.on('authentication', (ctx) => {
      username = ctx.username;
      if (otp) {
        if (ctx.method !== 'keyboard-interactive') return ctx.reject(['keyboard-interactive']);
        return ctx.prompt([{ prompt: 'Password: ', echo: false }], ([pw]) => {
          ctx.prompt([{ prompt: 'Verification code: ', echo: true }], ([code]) => {
            if (pw === password && code === otp) ctx.accept();
            else ctx.reject();
          });
        });
      }
      if (password && ctx.method === 'password' && ctx.password === password) return ctx.accept();
      if (allowed && ctx.method === 'publickey' && ctx.key.data.equals(allowed.getPublicSSH())
        && (!ctx.signature || allowed.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true)) return ctx.accept();
      ctx.reject(['password', 'publickey']);
    });
    client.on('ready', () => {
      state.logins++;
      client.on('session', (accept) => {
        const session = accept();
        const size = { cols: 80, rows: 24 };
        session.on('pty', (ok, no, info) => { Object.assign(size, { cols: info.cols, rows: info.rows }); ok?.(); });
        session.on('window-change', (ok, no, info) => { Object.assign(size, { cols: info.cols, rows: info.rows }); ok?.(); });
        session.on('shell', (ok) => serveShell(ok(), username, size, commands, hostname));
        session.on('exec', (ok, no, info) => {
          if (!onExec) return no();
          const stream = ok();
          stream.write(onExec(info.command));
          stream.exit(0);
          stream.end();
        });
        session.on('sftp', (ok) => serveSftp(ok(), root, readDelay));
      });
    });
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve({
      port: server.address().port,
      hostKey,
      state,
      dropAll: () => { for (const c of state.clients) c._sock.destroy(); },
      stop: () => { for (const c of state.clients) c._sock.destroy(); return new Promise((r) => server.close(r)); },
    }));
  });
}

module.exports = { startServer };
