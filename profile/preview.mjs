// Shows README.md at GitHub's README width, with a button to switch between dark and light.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const port = process.env.PORT ?? 4173;

// A real page follows the system theme; here the button picks the images instead.
const inTheme = (md, theme) => theme === 'light'
  ? md.replace(/<source[^>]*>/g, '')
  : md.replace(/<source[^>]*srcset="([^"]+)"[^>]*>(\s*)<img src="[^"]+"/g, '$2<img src="$1"');

createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  try {
    if (/^\/profile\/cards\/[\w-]+\.svg$/.test(path)) {
      const svg = await readFile(new URL('.' + path, root));
      return res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' }).end(svg);
    }
    if (path !== '/') return res.writeHead(404).end();
    const md = await readFile(new URL('README.md', root), 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
<meta charset="utf-8"><title>Profile preview</title>
<style>
  body { margin: 0; font: 16px/1.5 system-ui, sans-serif }
  section { min-height: 100vh; box-sizing: border-box; padding: 72px 0 24px }
  body.show-dark .light, body:not(.show-dark) .dark { display: none }
  button { position: fixed; top: 16px; right: 16px; z-index: 1; padding: 8px 16px; font: inherit; cursor: pointer;
    border: 1px solid #E1141A; border-radius: 8px; background: #FBF3EC; color: #1E0B0C }
  .show-dark button { background: #140A0B; color: #FBF3EC }
  button:focus-visible { outline: 3px solid #F08A80; outline-offset: 2px }
  main { width: min(846px, 100% - 32px); margin: auto }
  img { max-width: 100%; vertical-align: middle } p { margin: 0 0 16px }
  .light { background: #fff; color: #1f2328 } .dark { background: #0d1117; color: #f0f6fc }
</style>
<body class="show-dark">
<button type="button">Switch to light</button>
${['dark', 'light'].map((t) => `<section class="${t}"><main>${inTheme(md, t)}</main></section>`).join('')}
<script>
  const button = document.querySelector('button');
  const show = (dark) => {
    document.body.classList.toggle('show-dark', dark);
    button.textContent = dark ? 'Switch to light' : 'Switch to dark';
    localStorage.setItem('theme', dark ? 'dark' : 'light');
  };
  button.onclick = () => show(!document.body.classList.contains('show-dark'));
  show(localStorage.getItem('theme') !== 'light');
</script>`);
  } catch (err) {
    res.writeHead(500).end(String(err));
  }
}).listen(port, '127.0.0.1', () => console.log(`Preview: http://localhost:${port}`));
