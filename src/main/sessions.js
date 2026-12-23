const fs = require('node:fs');
const path = require('node:path');
const posix = path.posix;
const { createHash, randomUUID } = require('node:crypto');
const { Client, utils } = require('ssh2');
const { call, upload, download, removeRemote } = require('./transfer');
const { COMMAND, pickFolder } = require('./cwd');
const { t } = require('../i18n');

const CONNECT_TIMEOUT = 20_000;
const PAUSE_AT = 1024 * 1024; // Output the window has not drawn yet.
const RESUME_AT = 256 * 1024;
const WINDOWS_AGENT = '\\\\.\\pipe\\openssh-ssh-agent';

class Cancelled extends Error {
  constructor() {
    super(t('connect.cancelled'));
  }
}

function explain(err) {
  const known = {
    ENOTFOUND: t('connect.notFound'),
    EAI_AGAIN: t('connect.lookupFailed'),
    ECONNREFUSED: t('connect.refused'),
    ETIMEDOUT: t('connect.timeout'),
    EHOSTUNREACH: t('connect.unreachable'),
    ECONNRESET: t('connect.reset'),
  }[err.code];
  if (known) return known;
  if (err.level === 'client-authentication') return t('connect.authFailed');
  if (err.level === 'client-timeout') return t('connect.lost');
  if (err.level === 'agent') return t('connect.agentFailed');
  return err.message;
}

/**
 * ssh2 throws when a closed SFTP channel is used. fastGet and fastPut keep going from their own
 * callbacks after a cancel or a dropped connection, where a throw would take down the whole app.
 */
function reportWhenDead(sftp) {
  for (const name of ['read', 'write', 'close']) {
    const original = sftp[name];
    sftp[name] = function guarded(...args) {
      try {
        return original.apply(this, args);
      } catch (err) {
        const done = args.at(-1);
        if (typeof done === 'function') process.nextTick(done, err);
      }
    };
  }
  return sftp;
}

/**
 * Owns SSH connections. A pane is one shell; split panes share a connection.
 *
 * emit(event, ...args): ready(paneId) | data(paneId, bytes) | closed(paneId, reason)
 *                       transfer({ id, name, direction, done, total, state, error })
 * ask(kind, details, signal): resolves to the user's answer, or null when dismissed.
 */
class Sessions {
  constructor({ store, emit, ask, agent = WINDOWS_AGENT }) {
    Object.assign(this, { store, emit, ask, agent });
    this.panes = new Map();
    this.connecting = new Map();
    this.transfers = new Map();
  }

  async open({ paneId, hostId, cols, rows, shareWith }) {
    if (this.panes.has(paneId) || this.connecting.has(paneId)) throw new Error(t('connect.alreadyOpen'));
    const abort = new AbortController();
    this.connecting.set(paneId, abort);
    let conn;
    try {
      const shared = this.panes.get(shareWith)?.conn;
      conn = shared?.alive && shared.hostId === hostId ? shared : await this.#connect(hostId, abort.signal);
      conn.users++;
      let channel;
      try {
        channel = await call(conn.client, 'shell', { term: 'xterm-256color', cols, rows });
        if (abort.signal.aborted) {
          channel.close();
          throw new Cancelled();
        }
      } catch (err) {
        this.#release(conn);
        throw err;
      }
      this.#attach(paneId, conn, channel);
    } catch (err) {
      throw abort.signal.aborted ? new Cancelled() : new Error(explain(err));
    } finally {
      this.connecting.delete(paneId);
    }
  }

  #attach(paneId, conn, channel) {
    const pane = { conn, channel, waiting: 0 };
    this.panes.set(paneId, pane);
    this.emit('ready', paneId);
    const onData = (bytes) => {
      pane.waiting += bytes.length;
      if (pane.waiting > PAUSE_AT) channel.pause();
      this.emit('data', paneId, bytes);
    };
    channel.on('data', onData);
    channel.stderr.on('data', onData);
    channel.on('error', () => {});
    channel.on('close', () => this.#detach(paneId, pane, conn.lostReason ?? t('connect.ended')));
    conn.client.once('close', () => this.#detach(paneId, pane, conn.lostReason ?? t('connect.closed')));
  }

  #detach(paneId, pane, reason) {
    if (this.panes.get(paneId) !== pane) return;
    this.panes.delete(paneId);
    this.#release(pane.conn);
    this.emit('closed', paneId, reason);
  }

  #release(conn) {
    if (--conn.users === 0) {
      conn.alive = false;
      conn.client.end();
    }
  }

  async #connect(hostId, signal) {
    const host = this.store.host(hostId);
    const remember = [];
    const config = {
      host: host.address,
      port: host.port,
      username: host.username,
      keepaliveInterval: 15_000,
      keepaliveCountMax: 4,
      readyTimeout: 0, // Timed below, so the clock can stop while the user reads a prompt.
    };
    await this.#credentials(host, config, remember, signal);
    if (signal.aborted) throw new Cancelled();

    const client = new Client();
    client.setMaxListeners(0);
    const conn = { client, hostId, users: 0, alive: false, sftp: null, lostReason: null };
    let settled = false;
    const failed = new AbortController();
    const promptSignal = AbortSignal.any([signal, failed.signal]);

    await new Promise((resolve, reject) => {
      let timer;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        failed.abort();
        client.destroy();
        reject(err);
      };
      const startClock = () => {
        clearTimeout(timer);
        if (!settled) timer = setTimeout(() => fail(Object.assign(new Error(), { code: 'ETIMEDOUT' })), CONNECT_TIMEOUT);
      };
      const askUser = async (kind, details) => {
        clearTimeout(timer);
        const answer = await this.ask(kind, details, promptSignal);
        startClock();
        return answer;
      };

      signal.addEventListener('abort', () => fail(new Cancelled()), { once: true });
      client.on('error', (err) => {
        if (settled) conn.lostReason = explain(err);
        else fail(err);
      });
      client.on('close', () => {
        conn.alive = false;
        fail(Object.assign(new Error(), { code: 'ECONNRESET' }));
      });
      client.on('ready', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        conn.alive = true;
        resolve();
      });
      client.on('keyboard-interactive', (name, instructions, lang, prompts, finish) => {
        if (prompts.length === 0) return finish([]);
        if (prompts.length === 1 && config.password !== undefined && !conn.usedPassword && /password/i.test(prompts[0].prompt)) {
          conn.usedPassword = true;
          return finish([config.password]);
        }
        askUser('questions', {
          host: host.label,
          instructions,
          prompts: prompts.map((p) => ({ text: p.prompt, echo: Boolean(p.echo) })),
        }).then((answers) => (answers ? finish(answers) : fail(new Cancelled())), fail);
      });

      // Must return undefined: ssh2 treats any returned value, even a promise, as the verdict.
      config.hostVerifier = (key, verdict) => {
        this.#verifyHost(host, key, askUser).then((trusted) => {
          if (trusted) verdict(true);
          else fail(new Cancelled());
        }, fail);
      };
      startClock();
      try {
        client.connect(config);
      } catch (err) {
        fail(err);
      }
    });

    for (const [name, value] of remember) {
      try {
        this.store.setSecret(hostId, name, value);
      } catch { /* The connection works; not remembering is no reason to drop it. */ }
    }
    return conn;
  }

  async #credentials(host, config, remember, signal) {
    const askSecret = async (name, kind) => {
      const answer = await this.ask(kind, { host: host.label, username: host.username, keyPath: host.keyPath }, signal);
      if (!answer) throw new Cancelled();
      if (answer.remember) remember.push([name, answer.value]);
      return answer.value;
    };

    if (host.auth === 'agent') {
      config.agent = this.agent;
    } else if (host.auth === 'key') {
      let key;
      try {
        key = await fs.promises.readFile(host.keyPath);
      } catch {
        throw new Error(t('key.unreadable', { path: host.keyPath }));
      }
      let passphrase = this.store.secret(host, 'passphrase');
      let parsed = utils.parseKey(key, passphrase);
      if (parsed instanceof Error && !passphrase && /encrypted|passphrase/i.test(parsed.message)) {
        passphrase = await askSecret('passphrase', 'passphrase');
        parsed = utils.parseKey(key, passphrase);
      }
      if (parsed instanceof Error) {
        throw new Error(passphrase ? t('key.wrongPassphrase') : t('key.unsupported'));
      }
      config.privateKey = key;
      config.passphrase = passphrase;
    } else {
      config.password = this.store.secret(host, 'password') ?? await askSecret('password', 'password');
    }
    config.tryKeyboard = true; // Second factors, and servers that only offer this method.
  }

  async #verifyHost(host, key, askUser) {
    const fingerprint = `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
    const parsed = utils.parseKey(key);
    const type = parsed instanceof Error ? 'unknown' : parsed.type;
    const known = this.store.knownKey(host.address, host.port);
    if (known?.fingerprint === fingerprint) return true;
    const trusted = await askUser('hostkey', {
      host: host.label,
      address: `${host.address}:${host.port}`,
      type,
      fingerprint,
      previous: known?.fingerprint ?? null,
    });
    if (trusted !== true) return false;
    this.store.trustKey(host.address, host.port, { type, fingerprint });
    return true;
  }

  write(paneId, data) {
    this.panes.get(paneId)?.channel.write(data);
  }

  resize(paneId, cols, rows) {
    this.panes.get(paneId)?.channel.setWindow(rows, cols, 0, 0);
  }

  /** The window has drawn this many bytes. */
  drawn(paneId, bytes) {
    const pane = this.panes.get(paneId);
    if (!pane) return;
    pane.waiting -= bytes;
    if (pane.waiting < RESUME_AT && pane.channel.isPaused()) pane.channel.resume();
  }

  close(paneId) {
    this.connecting.get(paneId)?.abort();
    const pane = this.panes.get(paneId);
    if (!pane) return;
    pane.channel.close();
    this.#detach(paneId, pane, t('connect.closedPane'));
  }

  closeAll() {
    for (const id of [...this.connecting.keys(), ...this.panes.keys()]) this.close(id);
    for (const cancel of this.transfers.values()) cancel();
  }

  // --- Files ---

  #conn(paneId) {
    const conn = this.panes.get(paneId)?.conn;
    if (!conn?.alive) throw new Error(t('connect.notConnected'));
    return conn;
  }

  async #sftp(paneId) {
    const conn = this.#conn(paneId);
    if (!conn.sftp) {
      conn.sftp = call(conn.client, 'sftp').then((sftp) => {
        sftp.on('error', () => {});
        sftp.on('close', () => { conn.sftp = null; });
        return sftp;
      });
      conn.sftp.catch(() => { conn.sftp = null; });
    }
    return conn.sftp;
  }

  /** The folder the pane's shell is in, or null when the server cannot tell. */
  async folder(paneId) {
    const conn = this.#conn(paneId);
    const siblings = [...this.panes].filter(([, pane]) => pane.conn === conn).map(([id]) => id);
    const output = await new Promise((resolve) => {
      let text = '';
      let channel;
      const finish = () => { clearTimeout(timer); resolve(text); };
      const timer = setTimeout(() => { channel?.close(); text = ''; finish(); }, 3000);
      call(conn.client, 'exec', COMMAND).then((ch) => {
        channel = ch;
        ch.on('error', () => {});
        ch.on('data', (bytes) => { if (text.length < 100_000) text += bytes.toString('latin1'); });
        ch.stderr.resume();
        ch.on('close', finish);
      }, finish);
    });
    return pickFolder(Buffer.from(output, 'latin1').toString('utf8'), siblings.indexOf(paneId), siblings.length);
  }

  async list(paneId, dir) {
    const sftp = await this.#sftp(paneId);
    const real = await call(sftp, 'realpath', dir || '.');
    const items = (await call(sftp, 'readdir', real)).filter((e) => e.filename !== '.' && e.filename !== '..');
    const entries = await Promise.all(items.map(async ({ filename, attrs }) => {
      const link = attrs.isSymbolicLink();
      const target = link ? await call(sftp, 'stat', posix.join(real, filename)).catch(() => null) : attrs;
      return {
        name: filename,
        path: posix.join(real, filename),
        dir: Boolean(target?.isDirectory()),
        link,
        size: target?.size ?? 0,
        modified: (target ?? attrs).mtime * 1000,
      };
    }));
    entries.sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, undefined, { numeric: true }));
    return { path: real, parent: posix.dirname(real), entries };
  }

  async mkdir(paneId, dir, name) {
    await call(await this.#sftp(paneId), 'mkdir', posix.join(dir, this.#remoteName(name)));
  }

  async rename(paneId, from, name) {
    const sftp = await this.#sftp(paneId);
    const to = posix.join(posix.dirname(from), this.#remoteName(name));
    if (to === from) return;
    if (await call(sftp, 'lstat', to).catch(() => null)) throw new Error(t('files.nameTaken'));
    await call(sftp, 'rename', from, to);
  }

  async remove(paneId, target) {
    await removeRemote(await this.#sftp(paneId), target);
  }

  #remoteName(name) {
    const clean = String(name ?? '').trim();
    if (!clean || clean === '.' || clean === '..' || clean.includes('/')) throw new Error(t('files.badName'));
    return clean;
  }

  upload(paneId, local, remoteDir) {
    const name = path.basename(local);
    return this.#transfer(paneId, 'upload', name, (sftp, ...rest) => upload(sftp, local, posix.join(remoteDir, name), ...rest));
  }

  download(paneId, remote, local) {
    return this.#transfer(paneId, 'download', path.basename(local), (sftp, ...rest) => download(sftp, remote, local, ...rest));
  }

  /** Each transfer gets its own channel, so browsing stays quick and cancelling is just closing it. */
  async #transfer(paneId, direction, name, run) {
    const conn = this.#conn(paneId);
    const info = { id: randomUUID(), direction, name, done: 0, total: 0, state: 'active' };
    const abort = new AbortController();
    let sftp;
    let lastSent = 0;
    const send = () => this.emit('transfer', { ...info });
    conn.users++; // Keeps the connection open if its panes close first.
    this.transfers.set(info.id, () => {
      abort.abort();
      sftp?.end();
    });
    send();
    try {
      sftp = reportWhenDead(await call(conn.client, 'sftp'));
      sftp.on('error', () => {});
      abort.signal.throwIfAborted();
      await run(sftp, (done, total) => {
        Object.assign(info, { done, total });
        if (Date.now() - lastSent > 100) {
          lastSent = Date.now();
          send();
        }
      }, abort.signal);
      info.state = 'done';
    } catch (err) {
      info.state = abort.signal.aborted ? 'cancelled' : 'failed';
      info.error = abort.signal.aborted ? undefined : explain(err);
    } finally {
      this.transfers.delete(info.id);
      sftp?.end();
      this.#release(conn);
      send();
    }
    return info.state;
  }

  cancelTransfer(id) {
    this.transfers.get(id)?.();
  }
}

module.exports = { Sessions };
