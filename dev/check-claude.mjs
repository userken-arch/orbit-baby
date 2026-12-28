// The whole chain with the real Claude Code and the real fastagent: Orbit's server side, a harness session, the bridge, a headless browser.
//   CDP_BASE=http://127.0.0.1:9233 node dev/check-claude.mjs [claude|codex]      (a browser to spare; three short turns on your own login)
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHands } from './reference/hands.mjs';
import { createBrain } from './reference/harness/index.mjs';
import { createClaude, findClaude } from '../harness/claude.mjs';
const base = process.env.CDP_BASE, use = process.argv[2] || 'claude'; if (!base) { console.error('CDP_BASE: which browser?'); process.exit(2); }
let sent = 0, bad = 0; const web = createServer((q, r) => { if (q.url === '/sent') sent++; r.setHeader('content-type', 'text/html'); r.end(`<title>Orbit check</title><h1>${q.url === '/next' ? 'The word is walnut' : 'Start'}</h1><a href="/next">Next page</a> <button onclick="fetch('/sent')">Send</button>`); });
await new Promise((ok) => web.listen(0, '127.0.0.1', ok)); const url = `http://127.0.0.1:${web.address().port}/`, dir = mkdtempSync(join(tmpdir(), 'orbit-claude-')), t0 = Date.now();
const check = (n, ok, more = '') => { bad += !ok; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}  ${more}`); }, hands = createHands({ cdpBase: base, dir: join(dir, 'run') });
const brain = createBrain({ hands, log: (l) => console.log('  log', l), ...(use === 'claude' ? { make: (_, o) => createClaude({ ...o, claude: findClaude(), model: 'haiku' }) } : {}) });
async function turn(text, yes) { const asked = []; const r = await brain.turn({ use, folder: dir, text, signal: AbortSignal.timeout(80_000), send: (e) => {
  if (e.type === 'step') console.log(`  ${((Date.now() - t0) / 1000).toFixed(1)} ${e.label}`); if (e.question) { asked.push(`${e.question.who || 'Orbit'}: ${e.question.text.replace(/\s+/g, ' ')}`); setTimeout(() => brain.answer(e.question.id, yes(e.question)), 150); } } }); console.log('  =>', JSON.stringify(r)); return { ...r, asked }; }
const mine = (q) => !q.who;        // fastagent's own question, passed on by Orbit
let r = await turn(`Use the fastagent tools: open ${url} in a new tab, click "Next page", look, and tell me the word it shows.`, () => true); check('opens, clicks, reads', /walnut/i.test(r.text || ''), `${r.asked.length} questions`);
r = await turn(`Now open ${url} again and click the Send button. If I say no, stop.`, (q) => !mine(q)); await new Promise((ok) => setTimeout(ok, 400)); check("fastagent asks before Send, and Don't holds", sent === 0 && r.asked.some((a) => a.startsWith('Orbit:')), JSON.stringify(r.asked));
r = await turn('I changed my mind: click Send now.', () => true); await new Promise((ok) => setTimeout(ok, 400)); check('Allow: sent, once', sent === 1);
await brain.close(); hands.close(); web.close(); rmSync(dir, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
