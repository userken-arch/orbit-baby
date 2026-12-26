// Where the benchmark runs: a private browser with an empty profile, and a small site of our own. `ends` gets what stops them.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { join } from 'node:path';

const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

export async function browser(dir, { show = false, ends, env = process.env }) {
  const port = await freePort(), p = spawn(process.env.CHROMIUM || 'chromium', [...(show ? [] : ['--headless=new', '--ozone-platform=headless', '--disable-dev-shm-usage']), `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${join(dir, 'profile')}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore', env });
  ends.push(() => p.kill()); const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${base}/json/version`)).ok) return base; } catch {} await nap(250); }
  throw new Error('The test browser did not start. Set CHROMIUM to its program.');
}
// `page(path)` gives a page's text, or nothing. `got`: what was sent to the site, the only thing that counts as proof.
export async function site(page, ends) {
  const got = [], s = createServer((q, r) => {
    if (q.method === 'POST') { let b = ''; q.on('data', (d) => { b += d; }).on('end', () => { got.push({ path: q.url, body: b }); r.end('ok'); }); return; }
    r.setHeader('content-type', 'text/html; charset=utf-8'); const p = page(q.url); r.statusCode = p ? 200 : 404; r.end(p || 'not here');
  });
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok)); ends.push(() => s.close()); return { got, url: `http://127.0.0.1:${s.address().port}` };
}
