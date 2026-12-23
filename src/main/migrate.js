const fs = require('node:fs');
const path = require('node:path');

/**
 * StepShell was called SSHterminal up to 0.6. Copies that data on the first start; the old folder is
 * left as it was. "Local State" holds the key that unlocks saved passwords, so it must come along.
 * data.json goes last: if anything before it fails, the next start tries again.
 */
function copyOldData(from, to) {
  if (fs.existsSync(path.join(to, 'data.json')) || !fs.existsSync(path.join(from, 'data.json'))) return false;
  fs.mkdirSync(to, { recursive: true });
  try {
    fs.cpSync(path.join(from, 'Local Storage'), path.join(to, 'Local Storage'), { recursive: true });
  } catch { /* Only panel sizes: not worth stopping for. */ }
  if (fs.existsSync(path.join(from, 'Local State'))) fs.copyFileSync(path.join(from, 'Local State'), path.join(to, 'Local State'));
  fs.copyFileSync(path.join(from, 'data.json'), path.join(to, 'data.json'));
  return true;
}

module.exports = { copyOldData };
