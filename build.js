const esbuild = require('esbuild');
const fs = require('node:fs');

fs.mkdirSync('dist', { recursive: true });
esbuild.buildSync({
  entryPoints: ['src/renderer/app.js', 'src/renderer/style.css'],
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'chrome140',
  outdir: 'dist',
});
fs.copyFileSync('src/renderer/index.html', 'dist/index.html');

// The installed app must carry the licences of what is bundled into it.
const bundled = ['@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-web-links'];
fs.writeFileSync('dist/THIRD-PARTY-LICENSES.txt', bundled
  .map((name) => `${name}\n\n${fs.readFileSync(`node_modules/${name}/LICENSE`, 'utf8')}`).join('\n\n----\n\n'));
