const fs = require('node:fs');
const path = require('node:path');
const posix = path.posix;
const { promisify } = require('node:util');

const call = (sftp, method, ...args) => promisify(sftp[method]).apply(sftp, args);

/** Remote names are untrusted: they must not escape the chosen folder or hit Windows device names. */
function safeLocalName(name) {
  let safe = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(safe)) safe = `_${safe}`;
  return safe || '_';
}

function freeLocalPath(dir, name) {
  const { name: stem, ext } = path.parse(name);
  let candidate = path.join(dir, name);
  for (let n = 1; fs.existsSync(candidate); n++) candidate = path.join(dir, `${stem} (${n})${ext}`);
  return candidate;
}

async function planUpload(local, remote, files = [], dirs = []) {
  const stat = await fs.promises.stat(local);
  if (stat.isDirectory()) {
    dirs.push(remote);
    for (const entry of await fs.promises.readdir(local, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      await planUpload(path.join(local, entry.name), posix.join(remote, entry.name), files, dirs);
    }
  } else {
    files.push({ from: local, to: remote, size: stat.size });
  }
  return { files, dirs };
}

async function planDownload(sftp, remote, local, files = [], dirs = []) {
  const stat = await call(sftp, 'stat', remote);
  if (!stat.isDirectory()) {
    files.push({ from: remote, to: local, size: stat.size });
    return { files, dirs };
  }
  dirs.push(local);
  const used = new Set();
  for (const { filename, attrs } of await call(sftp, 'readdir', remote)) {
    if (filename === '.' || filename === '..') continue;
    // Links inside a folder are skipped: they can loop. Sockets and devices cannot be copied.
    if (!attrs.isFile() && !attrs.isDirectory()) continue;
    let name = safeLocalName(filename);
    while (used.has(name.toLowerCase())) name = `_${name}`; // Windows ignores case, Linux does not.
    used.add(name.toLowerCase());
    await planDownload(sftp, posix.join(remote, filename), path.join(local, name), files, dirs);
  }
  return { files, dirs };
}

async function upload(sftp, local, remote, onProgress, signal) {
  const { files, dirs } = await planUpload(local, remote);
  for (const dir of dirs) {
    try {
      await call(sftp, 'mkdir', dir);
    } catch (err) {
      const existing = await call(sftp, 'stat', dir).catch(() => null);
      if (!existing?.isDirectory()) throw err;
    }
  }
  await copyAll(files, onProgress, signal, (f, step) => call(sftp, 'fastPut', f.from, f.to, { step }));
}

async function download(sftp, remote, local, onProgress, signal) {
  const { files, dirs } = await planDownload(sftp, remote, local);
  for (const dir of dirs) await fs.promises.mkdir(dir, { recursive: true });
  await copyAll(files, onProgress, signal, async (f, step) => {
    // Never leave a half-written file under the real name.
    const part = `${f.to}.part`;
    try {
      await call(sftp, 'fastGet', f.from, part, { step });
      await fs.promises.rename(part, f.to);
    } catch (err) {
      await fs.promises.rm(part, { force: true }).catch(() => {});
      throw err;
    }
  });
}

async function copyAll(files, onProgress, signal, copy) {
  const total = files.reduce((sum, f) => sum + f.size, 0);
  let before = 0;
  onProgress(0, total);
  for (const file of files) {
    signal.throwIfAborted();
    await copy(file, (done) => onProgress(before + done, total));
    before += file.size;
    onProgress(before, total);
  }
}

async function removeRemote(sftp, target) {
  const stat = await call(sftp, 'lstat', target);
  if (!stat.isDirectory()) return call(sftp, 'unlink', target);
  for (const { filename } of await call(sftp, 'readdir', target)) {
    if (filename === '.' || filename === '..') continue;
    await removeRemote(sftp, posix.join(target, filename));
  }
  return call(sftp, 'rmdir', target);
}

module.exports = { call, upload, download, removeRemote, safeLocalName, freeLocalPath };
