const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { LOCALES, t } = require('../i18n');

const EMPTY = { version: 1, language: 'auto', hosts: [], snippets: [], tasks: [], knownHosts: {} };
const SECRETS = ['password', 'passphrase'];
const AUTH_TYPES = ['password', 'key', 'agent'];
const COLORS = ['slate', 'green', 'blue', 'violet', 'amber', 'red'];

const text = (value) => String(value ?? '').trim();
/** Multi-line text without control characters, which a shared command could use to drive the terminal. */
const lines = (value) => String(value ?? '')
  .replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').replace(/\s+$/, '');

/**
 * Hosts, snippets, tasks and trusted host keys in one JSON file.
 * `cipher` is { available(), encrypt(string) -> base64, decrypt(base64) -> string };
 * secrets are only ever written through it.
 */
class Store {
  constructor(file, cipher) {
    this.file = file;
    this.cipher = cipher;
    this.damagedCopy = null;
    this.data = this.#load();
  }

  #load() {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return structuredClone(EMPTY);
      throw err;
    }
    try {
      const data = JSON.parse(raw);
      if (!Array.isArray(data.hosts)) throw new Error('no hosts array');
      // Files from before languages existed belong to people using the app in Thai.
      return { ...structuredClone(EMPTY), language: 'th', ...data };
    } catch {
      // Keep the unreadable file so nothing is lost when we next save.
      this.damagedCopy = `${this.file}.damaged-${Date.now()}`;
      fs.renameSync(this.file, this.damagedCopy);
      return structuredClone(EMPTY);
    }
  }

  #save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  get language() {
    return this.data.language;
  }

  setLanguage(choice) {
    this.data.language = choice === 'auto' || Object.hasOwn(LOCALES, choice) ? choice : 'auto';
    this.#save();
  }

  /** What the window may see: secrets are replaced by has* flags. */
  view() {
    return {
      hosts: this.data.hosts.map(({ secrets, ...host }) => ({
        ...host,
        hasPassword: Boolean(secrets?.password),
        hasPassphrase: Boolean(secrets?.passphrase),
      })),
      snippets: this.data.snippets,
      tasks: this.data.tasks,
    };
  }

  host(id) {
    const host = this.data.hosts.find((h) => h.id === id);
    if (!host) throw new Error(t('host.missing'));
    return host;
  }

  /** A secret left undefined keeps its saved value; an empty string removes it. */
  saveHost(input) {
    const address = text(input.address);
    const username = text(input.username);
    const port = Number(input.port || 22);
    if (!address) throw new Error(t('host.needAddress'));
    if (/\s/.test(address)) throw new Error(t('host.addressSpaces'));
    if (!username) throw new Error(t('host.needUser'));
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(t('host.badPort'));
    const auth = AUTH_TYPES.includes(input.auth) ? input.auth : 'password';
    const keyPath = auth === 'key' ? text(input.keyPath) : '';
    if (auth === 'key' && !keyPath) throw new Error(t('host.needKey'));

    const old = input.id ? this.host(input.id) : null;
    const secrets = { ...old?.secrets };
    for (const name of SECRETS) {
      if (input[name] === undefined) continue;
      if (input[name] === '') delete secrets[name];
      else secrets[name] = this.#encrypt(input[name]);
    }
    if (auth !== 'password') delete secrets.password;
    if (auth !== 'key') delete secrets.passphrase;

    const host = {
      id: old?.id ?? randomUUID(),
      label: text(input.label) || address,
      group: text(input.group),
      color: COLORS.includes(input.color) ? input.color : 'slate',
      address, port, username, auth, keyPath, secrets,
    };
    this.#upsert(this.data.hosts, host);
    return host.id;
  }

  deleteHost(id) {
    this.data.hosts = this.data.hosts.filter((h) => h.id !== id);
    this.#save();
  }

  setSecret(id, name, value) {
    const host = this.host(id);
    host.secrets = { ...host.secrets, [name]: this.#encrypt(value) };
    this.#save();
  }

  secret(host, name) {
    const saved = host.secrets?.[name];
    if (!saved) return undefined;
    try {
      return this.cipher.decrypt(saved);
    } catch {
      return undefined; // Saved under another Windows account: ask again.
    }
  }

  #encrypt(value) {
    if (!this.cipher.available()) throw new Error(t('store.noEncryption'));
    return this.cipher.encrypt(value);
  }

  #snippet(input) {
    const name = text(input.name);
    const command = lines(input.command);
    if (!name) throw new Error(t('snippet.needName'));
    if (!command) throw new Error(t('snippet.needCommand'));
    return { id: input.id || randomUUID(), name, command, run: Boolean(input.run) };
  }

  #task(input) {
    const name = text(input.name);
    const steps = (input.steps ?? [])
      .map((s) => ({ title: text(s.title), note: lines(s.note), command: lines(s.command) }))
      .filter((s) => s.title || s.note || s.command);
    if (!name) throw new Error(t('task.needName'));
    if (!steps.length) throw new Error(t('task.needStep'));
    return { id: input.id || randomUUID(), name, description: lines(input.description), steps };
  }

  saveTask(input) {
    const task = this.#task(input);
    this.#upsert(this.data.tasks, task);
    return task.id;
  }

  deleteTask(id) {
    this.data.tasks = this.data.tasks.filter((t) => t.id !== id);
    this.#save();
  }

  /** Adds shared items as new ones. Nothing is overwritten; exact copies are skipped. */
  importShare({ tasks, snippets }) {
    // Someone else's snippet must not run on one click until its new owner says so.
    const incoming = {
      tasks: tasks.map((t) => this.#task({ ...t, id: undefined })),
      snippets: snippets.map((s) => this.#snippet({ ...s, id: undefined, run: false })),
    };
    const same = { tasks: (t) => JSON.stringify([t.name, t.description, t.steps]), snippets: (s) => JSON.stringify([s.name, s.command]) };
    const result = { added: 0, skipped: 0 };
    for (const kind of ['tasks', 'snippets']) {
      const have = new Set(this.data[kind].map(same[kind]));
      for (const item of incoming[kind]) {
        const key = same[kind](item);
        if (have.has(key)) {
          result.skipped++;
          continue;
        }
        have.add(key);
        this.data[kind].push(item);
        result.added++;
      }
    }
    this.#save();
    return result;
  }

  saveSnippet(input) {
    const snippet = this.#snippet(input);
    this.#upsert(this.data.snippets, snippet);
    return snippet.id;
  }

  deleteSnippet(id) {
    this.data.snippets = this.data.snippets.filter((s) => s.id !== id);
    this.#save();
  }

  knownKey(address, port) {
    return this.data.knownHosts[`[${address.toLowerCase()}]:${port}`];
  }

  trustKey(address, port, key) {
    this.data.knownHosts[`[${address.toLowerCase()}]:${port}`] = key;
    this.#save();
  }

  #upsert(list, item) {
    const i = list.findIndex((x) => x.id === item.id);
    if (i < 0) list.push(item);
    else list[i] = item;
    this.#save();
  }
}

module.exports = { Store };
