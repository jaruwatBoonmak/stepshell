/**
 * SSH does not say which folder a shell is in. On Linux the server can tell us: every shell of one
 * connection is a child of the same sshd process, so a small extra command, which has that same
 * ancestor, can read the working folder of its siblings. Read-only, and prints one line per shell:
 * "<start time> <folder>". Other systems print nothing and the caller falls back.
 */
const SCRIPT = `p=$$
while [ "$p" -gt 1 ]; do
read -r s < /proc/$p/stat || exit 0
s=\${s##*) }; set -- $s; p=$2
read -r c < /proc/$p/comm || exit 0
case "$c" in sshd*|dropbear*) break;; esac
done
[ "$p" -gt 1 ] || exit 0
for d in /proc/[0-9]*; do
read -r s < $d/stat || continue
s=\${s##*) }; set -- $s
[ "$2" = "$p" ] && [ "$5" != 0 ] && echo "\${20} $(readlink $d/cwd)"
done`;

// The account's own shell may not be sh. The script has no single quotes, so this is safe everywhere.
const COMMAND = `sh -c '${SCRIPT}' 2>/dev/null`;

/** Shells start in the order their panes were opened. Any doubt gives null rather than a wrong folder. */
function pickFolder(output, index, count) {
  const shells = output.split('\n').map((line) => line.match(/^(\d+) (\/.*)$/)).filter(Boolean)
    .sort((a, b) => a[1] - b[1]);
  return shells.length === count ? shells[index][2] : null;
}

module.exports = { SCRIPT, COMMAND, pickFolder };
