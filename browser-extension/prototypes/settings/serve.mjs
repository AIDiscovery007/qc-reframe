// Throwaway, local-only settings prototype on coss UI. Synthetic data only; never calls the bridge or a CLI.
import { createServer } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url));
const page = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>设置 · Reframe Prototype</title></head><body><div id="root"></div><script type="module" src="/prototypes/settings/main.tsx"></script></body></html>';
const server = await createServer({ configFile: false, root, plugins: [tailwindcss(), { name: 'settings-prototype', configureServer(s) { s.middlewares.use(async (req, res, next) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/' || path === '/settings.html') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(await s.transformIndexHtml('/settings.html', page)); return; }
  next();
}); } }], server: { host: '127.0.0.1', port: 43221, strictPort: true } });
await server.listen();
console.log('Settings prototype: http://127.0.0.1:43221/');
